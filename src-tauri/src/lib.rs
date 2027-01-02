#[cfg(target_os = "android")]
mod android_bridge;
mod app_update;
mod cleanup;
mod daemon_config;
mod diagnostics;
mod docker;
mod github_sync;
mod host_file;
mod http_client;
mod i18n;
mod registries;
mod secret_store;
mod settings;
mod ssh_secrets;
mod tls_certs;

/// 日志用的字节数人类可读格式（如 2.5 GB）
pub(crate) fn format_bytes(n: u64) -> String {
    const UNITS: [&str; 5] = ["B", "KB", "MB", "GB", "TB"];
    let mut v = n as f64;
    let mut i = 0;
    while v >= 1024.0 && i < UNITS.len() - 1 {
        v /= 1024.0;
        i += 1;
    }
    if i == 0 {
        format!("{n} B")
    } else {
        format!("{v:.1} {}", UNITS[i])
    }
}

#[cfg(desktop)]
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
#[cfg(desktop)]
use tauri::Emitter;
use tauri::Manager;
use tokio::sync::broadcast;

use docker::dto::DockerEventDto;
use docker::state::{ExecSessions, Streams};

/// 当前运行平台（std::env::consts::OS："linux" / "windows" / "macos" / "android"），
/// 前端据此适配入口与提示文案
#[tauri::command]
fn platform() -> String {
    std::env::consts::OS.to_string()
}

/// 关闭询问弹窗的回传：决定本次关闭行为；remember 时把选择持久化，
/// 之后同类关闭不再询问。exit 走 app.exit 触发 RunEvent::Exit → 回收 SSH 隧道。
/// 仅桌面存在（Android 无窗口关闭语义，命令保留但直接报错，前端不调用）
#[cfg(desktop)]
#[tauri::command]
fn apply_close_action(app: tauri::AppHandle, action: String, remember: bool) -> Result<(), String> {
    if !["minimize", "exit"].contains(&action.as_str()) {
        return Err(i18n::tr("err.unknownCloseAction", &[("action", &action)]));
    }
    if remember {
        let mut s = settings::load(&app);
        s.close_action = action.clone();
        settings::save(&app, &s)?;
    }
    log::info!(
        "{}",
        i18n::tr(
            "log.closeWindow",
            &[
                ("action", &action),
                (
                    "remember",
                    if remember {
                        i18n::t("log.closeWindowRemembered")
                    } else {
                        ""
                    }
                ),
            ]
        )
    );
    match action.as_str() {
        "minimize" => {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.hide();
            }
        }
        "exit" => app.exit(0),
        _ => {}
    }
    Ok(())
}

/// Android 端 apply_close_action 占位：前端平台判断下不会调用，注册进 invoke
/// 列表以共享同一 handler 生成（Tauri 命令列表需在所有平台编译一致）
#[cfg(not(desktop))]
#[tauri::command]
fn apply_close_action(
    _app: tauri::AppHandle,
    action: String,
    _remember: bool,
) -> Result<(), String> {
    Err(i18n::tr("err.unknownCloseAction", &[("action", &action)]))
}

/// Windows 原生窗口圆角（DWMWA_WINDOW_CORNER_PREFERENCE，Win11 的 8px Fluent 标准，
/// 自带抗锯齿与系统阴影；Windows 10 无此 API，静默失败显示直角）。
/// hwnd 的指针宽度跨 windows crate 版本可能不同（isize / *mut c_void），经 c_void 中转
#[cfg(windows)]
fn apply_window_corner(window: &tauri::WebviewWindow, round: bool) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_DONOTROUND, DWMWCP_ROUND,
        DWM_WINDOW_CORNER_PREFERENCE,
    };
    let Ok(hwnd) = window.hwnd() else {
        return;
    };
    let pref = if round {
        DWMWCP_ROUND
    } else {
        DWMWCP_DONOTROUND
    };
    unsafe {
        let _ = DwmSetWindowAttribute(
            // HWND 的字段类型随 windows crate 版本曾为 isize / *mut c_void，
            // 现版本即 *mut c_void，直接透传（clippy: unnecessary_cast）
            HWND(hwnd.0),
            DWMWA_WINDOW_CORNER_PREFERENCE,
            &pref as *const DWM_WINDOW_CORNER_PREFERENCE as *const std::ffi::c_void,
            std::mem::size_of::<DWM_WINDOW_CORNER_PREFERENCE>() as u32,
        );
    }
}

/// 显示并聚焦主窗口（托盘点击 / 托盘菜单 / 二次启动唤起共用，仅桌面）
#[cfg(desktop)]
fn show_main(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// 进程级 rustls crypto provider：依赖图同时启用 ring（bollard ssl）与 aws-lc-rs
/// （reqwest 0.13 rustls），rustls 无法从 features 自动二选一；不显式安装时
/// bollard TLS 建连的 ClientConfig::builder() 会 panic（release 下 panic=abort 闪退）。
/// reqwest 构建客户端时也优先使用进程默认，两侧统一走 ring
pub fn install_crypto_provider() {
    // 已被安装时返回 Err，属于并发竞争下的正常结果，接受即可
    let _ = rustls::crypto::ring::default_provider().install_default();
}

/// Android 入口：Tauri 的移动端启动依赖该宏生成的 JNI 导出符号，
/// 必须挂在 run() 上（历史上挂在 install_crypto_provider 上导致 Android 不进入 Tauri）
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // 崩溃报告最先就位：此后任何 panic（含早期初始化）都有据可查
    // （release panic=abort 下 hook 仍在 abort 前执行，last_panic.json 是唯一归因来源）
    diagnostics::install_panic_hook();

    // 必须在任何 TLS 建连（bollard TLS / reqwest）之前完成
    install_crypto_provider();

    // WebKitGTK 在部分 NVIDIA 驱动上 DMABUF 渲染会黑屏/花屏，检测到 NVIDIA 时自动兜底
    // （Windows 走 WebView2，无此问题）
    #[cfg(target_os = "linux")]
    if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none()
        && std::path::Path::new("/proc/driver/nvidia").exists()
    {
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }

    // 运行日志：每会话一个文件（Rotate 归档旧会话）+ 大小轮转 + KeepSome 自动清理。
    // fern 闸门全开（Debug），实际级别由 diagnostics::log_level_allows 动态控制
    // （默认 debug 构建 Debug / release 构建 Info，设置页"调试日志"即时切换）
    let log_plugin = tauri_plugin_log::Builder::new()
        .targets({
            let mut targets = vec![
                tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::LogDir {
                    file_name: Some("dockpilot".into()),
                }),
                // devtools console 可见（诊断排查用）
                tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Webview),
            ];
            if cfg!(debug_assertions) {
                targets.push(tauri_plugin_log::Target::new(
                    tauri_plugin_log::TargetKind::Stdout,
                ));
            }
            targets
        })
        .timezone_strategy(tauri_plugin_log::TimezoneStrategy::UseLocal)
        .max_file_size(5 * 1024 * 1024)
        .rotation_strategy(tauri_plugin_log::RotationStrategy::KeepSome(14))
        .file_open_strategy(tauri_plugin_log::FileOpenStrategy::Rotate)
        .level(log::LevelFilter::Debug)
        // 第三方库的 Debug 是请求/响应全文转储或密钥库内部操作流水
        // （bollard 轮询下每 2 分钟数 MB），任何级别设置（含调试日志开启时）都封顶 Info
        .level_for("bollard", log::LevelFilter::Info)
        .level_for("hyper", log::LevelFilter::Info)
        .level_for("reqwest", log::LevelFilter::Info)
        .level_for("rustls", log::LevelFilter::Info)
        .level_for("keyring", log::LevelFilter::Warn)
        .level_for("rustls_platform_verifier", log::LevelFilter::Warn)
        .filter(|meta| diagnostics::log_level_allows(meta.level()))
        .build();

    let builder = tauri::Builder::default()
        // 日志插件最先注册：之后的初始化过程都可被记录
        .plugin(log_plugin)
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init());
    // 返回键退出（Android capabilities 的 process:allow-exit；桌面无此入口）
    #[cfg(target_os = "android")]
    let builder = builder.plugin(tauri_plugin_process::init());
    // 单实例：托盘常驻后二次启动只唤起已有窗口，官方要求注册在其他插件之后亦可，
    // 但需在 setup 前（Android 无托盘常驻场景，且该 crate 在 Android 上无实现）
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
        show_main(app);
    }));
    // Android 本机桥接（Keystore 包装/SAF 树/前台服务/分享）：setup 中装载 Kotlin 类
    #[cfg(target_os = "android")]
    let builder = builder.plugin(android_bridge::register("dockpilot-bridge"));
    let builder = builder
        .setup(|app| {
            // 日志目录与上次退出检测：panic 报告 / 退出标记 / 查看器命令都依赖该路径
            diagnostics::init_log_dir(app.handle());
            diagnostics::check_last_exit();

            // Android 凭据加密主密钥：加载（或首建）进进程缓存，必须早于任何凭据读写
            #[cfg(target_os = "android")]
            secret_store::init_master_key(app.handle())?;

            // Android 容器异常告警通知渠道（MonitorService 建监控渠道，
            // 应用侧建告警渠道；渠道属性变更需重装应用，幂等创建无害）
            #[cfg(target_os = "android")]
            {
                use tauri_plugin_notification::NotificationExt;
                let channel =
                    tauri_plugin_notification::Channel::builder("dockpilot_alerts", "容器异常告警")
                        .description("容器异常退出 / OOM / 健康检查失败提醒")
                        .build();
                if let Err(e) = app.notification().create_channel(channel) {
                    log::warn!("创建通知渠道失败: {e}");
                }
            }

            // Linux 下窗口图标需要手动设置：X11 会话的标题栏/任务栏读取窗口图标，
            // Wayland 会话则由 app-id 与 .desktop 文件匹配（deb 安装后生效）
            #[cfg(desktop)]
            if let Some(window) = app.get_webview_window("main") {
                if let Some(icon) = app.default_window_icon() {
                    let _ = window.set_icon(icon.clone());
                }
            }

            // Windows 用原生 DWM 圆角（Win11 自带抗锯齿与系统阴影），
            // 窗口不透明（tauri.windows.conf.json），不用 Linux 的 CSS 裁剪方案
            #[cfg(windows)]
            {
                if let Some(window) = app.get_webview_window("main") {
                    apply_window_corner(&window, true);
                    let corner_window = window.clone();
                    window.on_window_event(move |event| {
                        // 最大化/全屏恢复直角（与 Linux 端 main.tsx 的行为一致）
                        if matches!(event, tauri::WindowEvent::Resized(_)) {
                            let square = corner_window.is_maximized().unwrap_or(false)
                                || corner_window.is_fullscreen().unwrap_or(false);
                            apply_window_corner(&corner_window, !square);
                        }
                    });
                }
            }

            // 加载设置（含旧配置迁移），初始化活跃连接；连接在首次命令时惰性建立。
            // 托盘菜单文案随界面语言，需在托盘构建前加载设置并初始化进程级语言
            let s = settings::load(app.handle());
            // Android / Windows 仅远程连接：剔除迁移链路带入的 local 连接与指向它的 active_id
            #[cfg(any(target_os = "android", target_os = "windows"))]
            let s = {
                let mut s = s;
                s.connections.retain(|c| c.kind != "local");
                if s.active_connection_id.is_empty()
                    || !s.connections.iter().any(|c| c.id == s.active_connection_id)
                {
                    s.active_connection_id = s
                        .connections
                        .first()
                        .map(|c| c.id.clone())
                        .unwrap_or_default();
                    let _ = settings::save(app.handle(), &s);
                }
                s
            };
            i18n::set_global(i18n::Lang::from_setting(&s.language));

            // 系统托盘：后台常驻入口（仅桌面）。Linux 上左键单击事件不可靠
            // （appindicator 限制），菜单里的「显示 DockPilot」是恢复窗口的兜底途径。
            // 菜单文案随界面语言，语言变化时经 i18n::rebuild_tray_menu 按 id 整体重建
            #[cfg(desktop)]
            if let Some(icon) = app.default_window_icon() {
                let tray_menu = i18n::build_tray_menu(app.handle())?;
                TrayIconBuilder::with_id("tray")
                    .icon(icon.clone())
                    .tooltip("DockPilot")
                    .menu(&tray_menu)
                    .show_menu_on_left_click(false)
                    .on_menu_event(|app, event| match event.id.as_ref() {
                        "show" => show_main(app),
                        // 走 app.exit 而非关窗口：触发 RunEvent::Exit → 回收 SSH 隧道
                        "quit" => app.exit(0),
                        _ => {}
                    })
                    .on_tray_icon_event(|tray, event| {
                        if let TrayIconEvent::Click {
                            button: MouseButton::Left,
                            button_state: MouseButtonState::Up,
                            ..
                        } = event
                        {
                            show_main(tray.app_handle());
                        }
                    })
                    .build(app)?;
            }

            // （设置已在托盘前加载）初始化调试日志级别与启动横幅
            diagnostics::apply_debug_logging(s.debug_logging);
            log::info!(
                "{}",
                i18n::tr(
                    "log.appStarted",
                    &[
                        ("version", env!("CARGO_PKG_VERSION")),
                        ("os", std::env::consts::OS),
                        ("arch", std::env::consts::ARCH),
                        ("level", if s.debug_logging { "Debug" } else { "Info" },),
                    ],
                )
            );

            // 日志定时清理：启动清一次过期归档，之后每 6 小时按最新保留设置复查
            let cleanup_handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    let days = crate::settings::load(&cleanup_handle).log_retention_days;
                    match diagnostics::cleanup_old_logs(days) {
                        Ok(r) if r.removed > 0 => {
                            log::info!(
                                "{}",
                                i18n::tr(
                                    "log.scheduledLogCleanup",
                                    &[
                                        ("n", &r.removed.to_string()),
                                        ("size", &format_bytes(r.bytes)),
                                    ],
                                )
                            );
                        }
                        Ok(_) => {}
                        Err(e) => log::warn!(
                            "{}",
                            i18n::tr("log.scheduledLogCleanupFailed", &[("err", &e.to_string())])
                        ),
                    }
                    tokio::time::sleep(std::time::Duration::from_secs(6 * 3600)).await;
                }
            });
            if let Some(profile) = settings::find_connection(&s, &s.active_connection_id) {
                log::info!(
                    "{}",
                    i18n::tr(
                        "log.connInit",
                        &[("name", &profile.name), ("kind", &profile.kind)],
                    )
                );
                docker::conn::init_active(profile.clone());
            } else if cfg!(desktop) && !cfg!(target_os = "windows") {
                // Unix 桌面：无活跃连接回落本地连接；Android / Windows 仅远程连接，
                // 无远程连接时保持未初始化（首个命令前由前端引导添加连接）
                log::info!("{}", i18n::t("log.connInitFallback"));
                docker::conn::init_active(settings::ConnectionProfile::default_local());
            } else {
                log::info!("{}", i18n::t("log.connInitNoRemote"));
            }

            let (tx, _) = broadcast::channel::<DockerEventDto>(256);
            app.manage(tx.clone());
            app.manage(Streams::default());
            app.manage(ExecSessions::default());

            // SSH 引擎无 AppHandle 调用链，启动时缓存配置目录（密钥与主机指纹读取用）
            docker::ssh_client::init_config_dir(app.handle());
            // 清理更新目录残留（安装包被 Windows 安装器占用，只能等重启后的新进程删除）；
            // Android 无应用自更新（升级走 GitHub Releases / 应用商店渠道），无需清理
            #[cfg(desktop)]
            app_update::cleanup_updates_dir(app.handle());
            // 老配置的"每连接内嵌私钥"幂等迁移为钥匙串引用（secret_store 判定，无则零成本）
            let migrated = ssh_secrets::migrate_embedded_to_keychain(app.handle());
            if migrated > 0 {
                log::info!(
                    "{}",
                    i18n::tr("log.sshKeychainMigrated", &[("n", &migrated.to_string())])
                );
            }
            docker::events::start_global_listener(app.handle(), tx);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            platform,
            apply_close_action,
            docker::system::docker_info,
            docker::system::host_stats,
            docker::system::containers_stats,
            docker::system::system_df,
            docker::system::inspect_docker,
            docker::containers::list_containers,
            docker::containers::container_action,
            docker::containers::create_container,
            docker::containers::container_health,
            docker::containers::container_top,
            docker::containers::update_container_config,
            docker::containers::container_spec,
            docker::containers::parse_docker_run,
            docker::files::container_list_files,
            docker::files::container_download_file,
            docker::files::container_upload_file,
            docker::files::container_delete_file,
            docker::networks::list_networks,
            docker::networks::create_network,
            docker::networks::remove_network,
            docker::networks::connect_network,
            docker::networks::disconnect_network,
            docker::volumes::list_volumes,
            docker::volumes::create_volume,
            docker::volumes::remove_volume,
            docker::compose::list_compose_projects,
            docker::compose::compose_cli_info,
            docker::compose::compose_action,
            docker::compose::read_compose_file,
            docker::compose::write_compose_file,
            docker::compose::add_tracked_compose_project,
            docker::compose::remove_tracked_compose_project,
            docker::compose::scan_compose_dirs,
            docker::images::list_images,
            docker::images::remove_image,
            docker::images::pull_image,
            docker::images::export_images,
            docker::images::import_image,
            docker::images::tag_image,
            docker::images::untag_image,
            docker::push::push_image,
            docker::ssh_known_hosts::accept_host_key,
            registries::list_registries,
            registries::save_registry,
            registries::remove_registry,
            registries::test_registry,
            docker::logs::stream_logs,
            docker::logs::export_container_logs,
            docker::stats::stream_stats,
            docker::events::subscribe_events,
            docker::exec::exec_create,
            docker::exec::exec_attach,
            docker::exec::exec_input,
            docker::exec::exec_resize,
            docker::state::cancel_stream,
            docker::conn::switch_connection,
            docker::conn::test_connection,
            settings::get_settings,
            settings::set_settings,
            i18n::set_ui_language,
            app_update::check_update,
            app_update::download_app_update,
            app_update::open_downloaded_update,
            app_update::install_app_update,
            ssh_secrets::set_ssh_secret,
            ssh_secrets::save_ssh_key_entry,
            ssh_secrets::delete_ssh_key_entry,
            ssh_secrets::save_ssh_identity,
            ssh_secrets::delete_ssh_identity,
            ssh_secrets::export_ssh_secrets,
            ssh_secrets::import_ssh_secrets,
            ssh_secrets::read_private_key_file,
            tls_certs::import_tls_cert,
            daemon_config::read_daemon_config,
            daemon_config::validate_daemon_json,
            daemon_config::write_daemon_json,
            daemon_config::restart_docker,
            daemon_config::generate_daemon_command,
            daemon_config::test_mirror,
            github_sync::github_device_flow_start,
            github_sync::github_device_flow_poll,
            github_sync::github_gist_raw_content,
            github_sync::sync_save_github_token,
            github_sync::sync_load_github_token,
            github_sync::sync_delete_github_token,
            github_sync::sync_save_sync_password,
            github_sync::sync_load_sync_password,
            github_sync::sync_delete_sync_password,
            cleanup::disk_usage,
            cleanup::cleanup,
            diagnostics::get_last_crash,
            diagnostics::get_log_dir,
            diagnostics::list_log_files,
            diagnostics::read_app_log,
            diagnostics::set_debug_logging,
            diagnostics::export_diagnostics,
            diagnostics::copy_log_file,
            diagnostics::cleanup_app_logs,
        ]);
    // 关闭拦截（仅桌面）：自绘 X / Alt+F4 / 任务栏关闭都经过 CloseRequested。
    // minimize 仅隐藏窗口后台运行；ask 交给前端弹窗询问（apply_close_action 回传）；
    // exit 放行默认关闭。Android 无窗口关闭语义（返回键由前端 onBackButtonPress 承接）
    #[cfg(desktop)]
    #[cfg(desktop)]
    let builder = builder.on_window_event(|window, event| {
        if let tauri::WindowEvent::CloseRequested { api, .. } = event {
            match settings::load(window.app_handle()).close_action.as_str() {
                "minimize" => {
                    api.prevent_close();
                    let _ = window.hide();
                }
                "ask" => {
                    api.prevent_close();
                    let _ = window.emit("close-requested", ());
                }
                _ => {}
            }
        }
    });
    let app = builder
        .build(tauri::generate_context!())
        .expect("error while running tauri application");
    app.run(|_app, event| {
        match event {
            // 退出时回收 SSH 会话与本地监听，避免遗留孤儿连接；
            // 并留下"正常退出"标记（缺失即上次异常退出的判定依据）
            tauri::RunEvent::Exit => {
                diagnostics::write_shutdown_marker();
                tauri::async_runtime::block_on(docker::ssh_client::stop_all());
                log::info!("{}", i18n::t("log.appExited"));
            }
            // Android 生命周期：Suspended 是 WindowEvent 的 mobile 变体
            // （经 RunEvent::WindowEvent 到达）；Resumed 是 RunEvent 直接变体
            #[cfg(target_os = "android")]
            tauri::RunEvent::WindowEvent {
                event: tauri::WindowEvent::Suspended,
                ..
            } => {
                log::info!("{}", i18n::t("log.appSuspended"));
                // 进入后台：暂停监听任务由系统自行调度（bollard 轮询在后台被
                // Android 冻结），此处仅记日志；P1-7 在此补充资源回收
            }
            #[cfg(target_os = "android")]
            tauri::RunEvent::Resumed => {
                log::info!("{}", i18n::t("log.appResumed"));
                // 前台恢复：重建连接并通知前端失效缓存（P1-7 在此接入重连细节）
                crate::docker::events::notify_resumed(_app);
            }
            _ => {}
        }
    });
}
