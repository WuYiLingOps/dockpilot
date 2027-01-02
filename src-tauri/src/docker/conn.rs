use std::path::Path;
use std::sync::RwLock;

use bollard::{Docker, API_DEFAULT_VERSION};
use serde::Serialize;

use crate::docker::ssh_client;
use crate::docker::ssh_client::TransientSecrets;
use crate::settings::{self, ConnectionProfile};

/// 命令层统一错误类型：字符串直接返回给前端展示
pub type CmdResult<T> = Result<T, String>;

/// 日常命令的 bollard 超时（秒）
const TIMEOUT: u64 = 120;
/// 测试/切换连接时的连通性验证超时（秒），避免不可达地址长时间阻塞 UI
const PROBE_TIMEOUT: u64 = 8;

/// 当前活跃连接：profile 为原始配置；ssh 类型经本地隧道连接，隧道本地端点记录在
/// tunnel_endpoint（unix 为 socket 路径，windows 为 127.0.0.1:port，
/// compose CLI 等子进程复用同一条隧道）
#[derive(Debug, Clone)]
pub struct ActiveConn {
    pub profile: ConnectionProfile,
    pub tunnel_endpoint: Option<String>,
    /// 隧道表键 / 本地 socket 标识覆盖（None = 用 profile.id）。
    /// 测试连接传 `__test__<id>`：强制新建会话不复用活跃隧道，同时保留
    /// profile.id 原值供已存密钥查找（密码/口令存储键按 profile.id 派生）
    pub tunnel_id: Option<String>,
}

impl ActiveConn {
    pub fn new(profile: ConnectionProfile) -> Self {
        Self {
            profile,
            tunnel_endpoint: None,
            tunnel_id: None,
        }
    }

    /// 隧道标识：默认 profile.id，测试连接用独立临时键
    fn tunnel_id(&self) -> &str {
        self.tunnel_id.as_deref().unwrap_or(&self.profile.id)
    }

    pub fn effective_socket(&self) -> String {
        match self.profile.kind.as_str() {
            "local" => {
                if self.profile.socket_path.is_empty() {
                    "/var/run/docker.sock".to_string()
                } else {
                    self.profile.socket_path.clone()
                }
            }
            "ssh" => self.tunnel_endpoint.clone().unwrap_or_default(),
            _ => String::new(),
        }
    }
}

/// 连接状态：current 为当前配置（gen 代数随每次切换递增），docker 为同代连接缓存。
/// 代数用于丢弃切换期间仍在惰性建连的过期结果，避免旧连接覆盖新连接。
#[derive(Default)]
struct ConnState {
    current: Option<(u64, ActiveConn)>,
    docker: Option<(u64, Docker)>,
}

static STATE: RwLock<ConnState> = RwLock::new(ConnState {
    current: None,
    docker: None,
});

/// RwLock 毒锁恢复：持有方 panic 后仍可继续访问，避免单次崩溃放大为连接层全局不可用（对齐 tunnel.rs 的做法）
fn state_read() -> std::sync::RwLockReadGuard<'static, ConnState> {
    STATE.read().unwrap_or_else(|e| e.into_inner())
}

fn state_write() -> std::sync::RwLockWriteGuard<'static, ConnState> {
    STATE.write().unwrap_or_else(|e| e.into_inner())
}

/// 启动时初始化活跃连接（setup 中调用，此后由 switch_connection 维护）
pub fn init_active(profile: ConnectionProfile) {
    let mut w = state_write();
    w.current = Some((0, ActiveConn::new(profile)));
    w.docker = None;
}

/// 当前活跃连接的快照（未初始化时回落默认本地连接）
pub fn active() -> ActiveConn {
    let g = state_read();
    g.current
        .as_ref()
        .map(|(_, c)| c.clone())
        .unwrap_or_else(|| ActiveConn::new(ConnectionProfile::default_local()))
}

/// 获取当前 Docker 连接（惰性建连并缓存；切换后自动指向新连接）
pub async fn docker() -> CmdResult<Docker> {
    {
        let g = state_read();
        if let Some((gen, _)) = &g.current {
            if let Some((gen_d, d)) = &g.docker {
                if gen_d == gen {
                    return Ok(d.clone());
                }
            }
        }
    }
    let (gen, conn) = {
        let g = state_read();
        match &g.current {
            Some((gen, c)) => (*gen, c.clone()),
            None => (0, ActiveConn::new(ConnectionProfile::default_local())),
        }
    };
    let (d, tunnel_endpoint) = build_conn(&conn, TIMEOUT).await?;
    // 仅当活跃连接未在建连期间被切换时才缓存
    let mut w = state_write();
    if let Some((cur_gen, c)) = w.current.as_mut() {
        if *cur_gen == gen {
            c.tunnel_endpoint = tunnel_endpoint;
            w.docker = Some((gen, d.clone()));
        }
    }
    Ok(d)
}

/// 连接错误统一包装
fn build_err(e: bollard::errors::Error) -> String {
    crate::i18n::tr("err.dockerConnectFailed", &[("err", &e.to_string())])
}

/// 按连接类型构建 bollard 连接；ssh 先建立/复用本地 SSH 隧道再连接。
/// 返回 (连接, 隧道本地端点)。
pub async fn build_conn(conn: &ActiveConn, timeout: u64) -> CmdResult<(Docker, Option<String>)> {
    build_conn_with(conn, timeout, &TransientSecrets::default()).await
}

/// 同 build_conn，但允许 ssh 连接携带瞬态密码/口令（测试未保存的连接时使用）
pub async fn build_conn_with(
    conn: &ActiveConn,
    timeout: u64,
    secrets: &TransientSecrets,
) -> CmdResult<(Docker, Option<String>)> {
    let p = &conn.profile;
    match p.kind.as_str() {
        // 本地连接依赖 unix socket：Windows 无 /var/run/docker.sock，Android 无本机
        // Docker（仅远程连接），二者统一给出"请配置远程连接"的本地化错误
        "local" => {
            #[cfg(target_os = "android")]
            {
                Err(crate::i18n::t("err.androidNoLocalDocker").into())
            }
            #[cfg(windows)]
            {
                Err(crate::i18n::t("err.windowsNoLocalDocker").into())
            }
            #[cfg(all(unix, not(target_os = "android")))]
            {
                let path = conn.effective_socket();
                let d = Docker::connect_with_socket(&path, timeout, API_DEFAULT_VERSION).map_err(
                    |e| {
                        crate::i18n::tr(
                            "err.dockerConnectSocketFailed",
                            &[("path", &path), ("err", &e.to_string())],
                        )
                    },
                )?;
                Ok((d, None))
            }
        }
        "tcp" => {
            let d = Docker::connect_with_http(
                &format!("tcp://{}", p.host),
                timeout,
                API_DEFAULT_VERSION,
            )
            .map_err(build_err)?;
            Ok((d, None))
        }
        "tls" => {
            let dir = Path::new(&p.cert_path);
            if p.cert_path.is_empty() {
                return Err(crate::i18n::t("err.tlsCertDirRequired").into());
            }
            let (key, cert, ca) = (
                dir.join("key.pem"),
                dir.join("cert.pem"),
                dir.join("ca.pem"),
            );
            for f in [&key, &cert, &ca] {
                if !f.exists() {
                    return Err(crate::i18n::tr(
                        "err.tlsCertMissing",
                        &[("path", &f.display().to_string())],
                    ));
                }
            }
            let d = Docker::connect_with_ssl(
                &format!("tcp://{}", p.host),
                &key,
                &cert,
                &ca,
                timeout,
                API_DEFAULT_VERSION,
            )
            .map_err(build_err)?;
            Ok((d, None))
        }
        "ssh" => {
            // 本地端点：unix 为 socket 文件路径，windows/Android 为 127.0.0.1:port
            // （Android 无抽象 unix socket，隧道走本地 TCP 环回）
            let endpoint = ssh_client::ensure_with_id(p, secrets, conn.tunnel_id())
                .await
                .map_err(|e| e.to_string())?;
            #[cfg(unix)]
            {
                #[cfg(not(target_os = "android"))]
                {
                    let d = Docker::connect_with_socket(&endpoint, timeout, API_DEFAULT_VERSION)
                        .map_err(|e| {
                            crate::i18n::tr("err.dockerViaSshFailed", &[("err", &e.to_string())])
                        })?;
                    Ok((d, Some(endpoint)))
                }
                // Android（cfg(unix) 成立但走 TCP 环回隧道）
                #[cfg(target_os = "android")]
                {
                    let d = Docker::connect_with_http(
                        &format!("tcp://{endpoint}"),
                        timeout,
                        API_DEFAULT_VERSION,
                    )
                    .map_err(|e| {
                        crate::i18n::tr("err.dockerViaSshFailed", &[("err", &e.to_string())])
                    })?;
                    Ok((d, Some(endpoint)))
                }
            }
            #[cfg(windows)]
            {
                let d = Docker::connect_with_http(
                    &format!("tcp://{endpoint}"),
                    timeout,
                    API_DEFAULT_VERSION,
                )
                .map_err(|e| {
                    crate::i18n::tr("err.dockerViaSshFailed", &[("err", &e.to_string())])
                })?;
                Ok((d, Some(endpoint)))
            }
        }
        other => Err(crate::i18n::tr("err.unknownConnKind", &[("kind", other)])),
    }
}

/// 连通性验证：实际发起 version 请求（各传输的建连都是惰性的，必须发请求才能暴露不可达）
async fn probe(conn: &ActiveConn) -> Result<(u128, String), String> {
    probe_with(conn, &TransientSecrets::default()).await
}

async fn probe_with(
    conn: &ActiveConn,
    secrets: &TransientSecrets,
) -> Result<(u128, String), String> {
    let start = std::time::Instant::now();
    let (d, _) = build_conn_with(conn, PROBE_TIMEOUT, secrets).await?;
    let v = d
        .version()
        .await
        .map_err(|e| crate::i18n::tr("err.connUnreachable", &[("err", &e.to_string())]))?;
    Ok((start.elapsed().as_millis(), v.version.unwrap_or_default()))
}

/// 测试连接结果
#[derive(Debug, Serialize)]
pub struct ConnectionTestResult {
    pub ok: bool,
    pub latency_ms: Option<u64>,
    pub version: String,
    pub error: String,
}

/// 测试任意连接配置（不落盘、不影响当前连接）。
/// ssh 瞬态密码/口令仅内存使用（支持测试尚未保存的连接），空值回落已存密钥。
#[tauri::command]
pub async fn test_connection(
    profile: ConnectionProfile,
    ssh_password: Option<String>,
    key_passphrase: Option<String>,
) -> ConnectionTestResult {
    log::info!(
        "{}",
        crate::i18n::tr(
            "log.connTestStart",
            &[("name", &profile.name), ("kind", &profile.kind)],
        )
    );
    let secrets = TransientSecrets {
        password: ssh_password.filter(|s| !s.is_empty()),
        passphrase: key_passphrase.filter(|s| !s.is_empty()),
    };
    // 测试强制新建 SSH 会话（临时 tunnel_id 不命中隧道复用表），确保所填/所存
    // 凭证真实参与认证——复用活跃隧道会让错误密码也"测试成功"；活跃连接本身
    // 不受影响（其隧道独立存活，测试隧道用后即毁）。
    // 注意：只改 tunnel_id，不动 profile.id——已存密码/口令的存储键按
    // profile.id 派生（ssh/{id} / sshkey/{id}），改 id 会让列表重测查不到已存密钥
    let mut conn = ActiveConn::new(profile);
    let test_tunnel = if conn.profile.kind == "ssh" {
        let tid = format!("__test__{}", conn.profile.id);
        conn.tunnel_id = Some(tid.clone());
        Some(tid)
    } else {
        None
    };
    match probe_with(&conn, &secrets).await {
        Ok((ms, version)) => {
            // 测试用的 ssh 隧道即时回收（临时键永不与活跃隧道冲突）
            if let Some(tid) = &test_tunnel {
                ssh_client::stop(tid).await;
            }
            log::info!(
                "{}",
                crate::i18n::tr(
                    "log.connTestOk",
                    &[("ms", &ms.to_string()), ("version", &version),],
                )
            );
            ConnectionTestResult {
                ok: true,
                latency_ms: Some(u64::try_from(ms).unwrap_or(u64::MAX)),
                version,
                error: String::new(),
            }
        }
        Err(e) => {
            if let Some(tid) = &test_tunnel {
                ssh_client::stop(tid).await;
            }
            log::warn!("{}", crate::i18n::tr("log.connTestFailed", &[("err", &e)]));
            ConnectionTestResult {
                ok: false,
                latency_ms: None,
                version: String::new(),
                error: e,
            }
        }
    }
}

/// 切换连接：验证可达 → 清理旧连接资源 → 替换连接与缓存 → 重启事件监听 → 持久化
#[tauri::command]
pub async fn switch_connection(app: tauri::AppHandle, id: String) -> CmdResult<ConnectionProfile> {
    use tauri::Manager;

    let s = settings::load(&app);
    let profile = settings::find_connection(&s, &id)
        .cloned()
        .ok_or_else(|| crate::i18n::tr("err.connNotFound", &[("id", &id)]))?;

    let conn = ActiveConn::new(profile.clone());
    if let Err(e) = probe(&conn).await {
        if profile.kind == "ssh" && active().profile.id != profile.id {
            ssh_client::stop(&profile.id).await;
        }
        let msg = crate::i18n::tr(
            "err.connSwitchFailed",
            &[("name", &profile.name), ("err", &e)],
        );
        log::warn!("{msg}");
        return Err(msg);
    }

    // 验证通过后按日常超时重建正式连接（探测连接的超时偏短，不适合留给命令层）
    let (d, tunnel_endpoint) = build_conn(&conn, TIMEOUT).await?;

    // 清理旧连接的资源：所有长驻流、终端会话、其他 ssh 隧道
    app.state::<super::state::Streams>().cancel_all();
    app.state::<super::state::ExecSessions>().clear().await;
    ssh_client::stop_others(&profile.id).await;

    let mut w = state_write();
    let gen = w.current.as_ref().map(|(g, _)| g + 1).unwrap_or(1);
    w.current = Some((
        gen,
        ActiveConn {
            profile: profile.clone(),
            tunnel_endpoint,
            tunnel_id: None,
        },
    ));
    w.docker = Some((gen, d));
    drop(w);
    log::info!(
        "{}",
        crate::i18n::tr(
            "log.connSwitched",
            &[("name", &profile.name), ("kind", &profile.kind)],
        )
    );

    // 重启全局事件监听（旧任务持有旧连接句柄）
    super::events::start_global_listener(
        &app,
        app.state::<tokio::sync::broadcast::Sender<crate::docker::dto::DockerEventDto>>()
            .inner()
            .clone(),
    );

    // 持久化 active_id（整包读改写，保留其他设置）
    let mut s = settings::load(&app);
    s.active_connection_id = profile.id.clone();
    settings::save(&app, &s)?;

    // Android 前台服务：常驻通知显示当前连接名。start 为幂等（服务已运行时仅刷新
    // 通知文案）；启动时机满足 Android 12+ 后台启动限制——此刻应用必在前台
    // （用户正在操作 UI）。独立任务执行：避免 std RwLock guard 与 await 交叉
    // 触发 Send 推断问题（guard 已 drop，但 NLL 在新增 await 后不再收敛）
    #[cfg(target_os = "android")]
    {
        let app2 = app.clone();
        let name2 = profile.name.clone();
        tauri::async_runtime::spawn(async move {
            if let Err(e) = crate::android_bridge::start_monitoring_service(&app2, &name2).await {
                log::warn!("启动/更新前台服务通知失败: {e}");
            }
        });
    }

    Ok(profile)
}

/// compose 等 docker CLI 子进程所需的环境变量：与 bollard 连接指向同一 daemon。
/// ssh 复用本地隧道（认证与密钥配置与 bollard 保持一致）。
pub fn cli_env(conn: &ActiveConn) -> Vec<(String, String)> {
    let p = &conn.profile;
    match p.kind.as_str() {
        "local" => vec![(
            "DOCKER_HOST".into(),
            format!("unix://{}", conn.effective_socket()),
        )],
        "tcp" => vec![("DOCKER_HOST".into(), format!("tcp://{}", p.host))],
        "tls" => vec![
            ("DOCKER_HOST".into(), format!("tcp://{}", p.host)),
            ("DOCKER_CERT_PATH".into(), p.cert_path.clone()),
            ("DOCKER_TLS_VERIFY".into(), "1".into()),
        ],
        "ssh" => match &conn.tunnel_endpoint {
            // 隧道端点形态随平台不同：unix 为 socket 路径，windows 为本地 TCP 端口。
            // 此分支仅服务集成测试与本机 docker CLI 直连隧道的场景；
            // compose 等远程 CLI 操作经 ssh_client exec 在远程执行，不走本机 CLI
            #[cfg(unix)]
            Some(sock) => vec![("DOCKER_HOST".into(), format!("unix://{sock}"))],
            #[cfg(windows)]
            Some(endpoint) => vec![("DOCKER_HOST".into(), format!("tcp://{endpoint}"))],
            // 隧道未建立时无可用 DOCKER_HOST（原 ssh:// 回退依赖 docker CLI 原生
            // ssh 传输，与 russh 引擎的认证/指纹语义不一致，已移除）
            None => vec![],
        },
        _ => vec![],
    }
}

/// 卷/网络名称约束：[a-zA-Z0-9][a-zA-Z0-9_.-]*，与 docker CLI 一致；
/// 提前校验以给出中文可读错误，其余非法值由 daemon 兜底拒绝
pub fn validate_resource_name(name: &str, label: &str) -> Result<(), String> {
    let mut chars = name.chars();
    let valid = match chars.next() {
        Some(c) => {
            c.is_ascii_alphanumeric()
                && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-'))
        }
        None => false,
    };
    if valid {
        Ok(())
    } else {
        Err(crate::i18n::tr(
            "err.resourceNameInvalid",
            &[("label", label)],
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cli_env_per_kind() {
        let local = ActiveConn::new(ConnectionProfile::default_local());
        assert_eq!(
            cli_env(&local),
            vec![("DOCKER_HOST".into(), "unix:///var/run/docker.sock".into())]
        );

        let custom = ActiveConn::new(ConnectionProfile {
            kind: "local".into(),
            socket_path: "/tmp/my.sock".into(),
            ..Default::default()
        });
        assert_eq!(
            cli_env(&custom),
            vec![("DOCKER_HOST".into(), "unix:///tmp/my.sock".into())]
        );

        let tcp = ActiveConn::new(ConnectionProfile {
            kind: "tcp".into(),
            host: "10.0.0.5:2375".into(),
            ..Default::default()
        });
        assert_eq!(
            cli_env(&tcp),
            vec![("DOCKER_HOST".into(), "tcp://10.0.0.5:2375".into())]
        );

        let tls = ActiveConn::new(ConnectionProfile {
            kind: "tls".into(),
            host: "10.0.0.5:2376".into(),
            cert_path: "/certs".into(),
            ..Default::default()
        });
        assert_eq!(
            cli_env(&tls),
            vec![
                ("DOCKER_HOST".into(), "tcp://10.0.0.5:2376".into()),
                ("DOCKER_CERT_PATH".into(), "/certs".into()),
                ("DOCKER_TLS_VERIFY".into(), "1".into()),
            ]
        );

        // ssh 隧道端点形态随平台不同（unix 为 socket 路径、windows 为本地 TCP 端口），仅 unix 断言
        #[cfg(unix)]
        {
            let mut ssh = ActiveConn::new(ConnectionProfile {
                kind: "ssh".into(),
                host: "root@10.0.0.5".into(),
                ..Default::default()
            });
            ssh.tunnel_endpoint = Some("/tmp/tunnel.sock".into());
            assert_eq!(
                cli_env(&ssh),
                vec![("DOCKER_HOST".into(), "unix:///tmp/tunnel.sock".into())]
            );
        }
    }

    #[test]
    fn active_falls_back_to_default_local() {
        // 未初始化时应回落默认本地连接，而不是 panic
        let conn = active();
        assert_eq!(conn.profile.kind, "local");
        assert_eq!(conn.effective_socket(), "/var/run/docker.sock");
    }

    #[test]
    fn tls_connect_sync_phase_does_not_panic() {
        // 依赖图同时启用 ring 与 aws-lc-rs 时，rustls 无法从 features 自动选择 provider，
        // 未安装进程默认时建连同步段的 ClientConfig::builder() 会 panic（release 下闪退）。
        // 安装后整个同步段（含 builder）应正常返回 Ok，后续错误只出现在真正发起请求时
        crate::install_crypto_provider();

        let dir = std::env::temp_dir().join(format!("dockpilot-tls-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        // 证书文件留空即可：ca.pem 解析为空集后即到达 builder()（原 panic 点）
        for f in ["key.pem", "cert.pem", "ca.pem"] {
            std::fs::write(dir.join(f), b"").unwrap();
        }

        let r = Docker::connect_with_ssl(
            "tcp://127.0.0.1:2376",
            &dir.join("key.pem"),
            &dir.join("cert.pem"),
            &dir.join("ca.pem"),
            1,
            API_DEFAULT_VERSION,
        );
        r.expect("connect_with_ssl 同步建连不应 panic 或失败");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
