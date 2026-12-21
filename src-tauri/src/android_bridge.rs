//! Android 本机桥接插件（P1-1）：Rust 侧注册与命令封装。
//!
//! Kotlin 实现位于 `gen/android/app/src/main/java/com/dockpilot/app/bridge/`
//! （`BridgePlugin.kt` 四类能力 + `MonitorService.kt` 前台服务），经
//! `register_android_plugin` 装载。本模块仅在 Android 编译，提供两类出口：
//! 1. `register`：Tauri 插件（setup 中完成 Kotlin 类装载并缓存句柄）；
//! 2. 包装函数：secret_store（P1-2 Keystore 包装）、host_file（P1-3 SAF 树）、
//!    前台服务控制（P1-6）直接调用，绕过前端 IPC（Rust 内部能力不走 JS）。

#![cfg(target_os = "android")]

use serde::{Deserialize, Serialize};
use tauri::{
    plugin::{mobile::PluginInvokeError, PluginApi, PluginHandle},
    AppHandle, Manager, Runtime,
};

/// Kotlin 插件包名（@TauriPlugin 类所在包）
const PLUGIN_IDENTIFIER: &str = "com.dockpilot.app.bridge";

/// 命令层统一结果类型（与 docker::conn::CmdResult 同构，独立定义避免跨模块依赖）
type CmdResultT<T> = Result<T, String>;

/// 已注册插件的句柄（register 的 setup 中安装；PluginHandle 是轻量可 Clone 句柄）
pub struct Bridge<R: Runtime>(PluginHandle<R>);

impl<R: Runtime> Clone for Bridge<R> {
    fn clone(&self) -> Self {
        Bridge(self.0.clone())
    }
}

type ManagedBridge = Bridge<tauri::Wry>;

/// 从状态取桥接句柄（register 未完成时返回统一错误）
fn bridge(app: &tauri::AppHandle) -> Result<ManagedBridge, String> {
    let s = app
        .try_state::<ManagedBridge>()
        .ok_or_else(|| crate::i18n::t("err.bridgeNotReady").to_string())?;
    Ok(s.inner().clone())
}

/// Tauri 插件注册：装载 Kotlin 类并缓存句柄 + 暴露前端命令。
/// lib.rs 的 Builder 链上调用
pub fn register(name: &'static str) -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri::plugin::Builder::new(name)
        .invoke_handler(tauri::generate_handler![
            ping,
            start_monitoring_service_cmd,
            update_monitoring_service_cmd,
            stop_monitoring_service_cmd,
            persist_tree_uri_cmd,
            copy_tree_to_cache_cmd,
            copy_cache_dir_to_tree_cmd,
            delete_tree_cmd,
            share_file_cmd,
            share_text_cmd,
        ])
        .setup(|app, api| {
            let bridge = init(app, api)?;
            app.manage(bridge);
            Ok(())
        })
        .build()
}

/// 完成插件装载（setup 内调用），返回可管理的句柄包装
fn init<R: Runtime, C: serde::de::DeserializeOwned>(
    _app: &AppHandle<R>,
    api: PluginApi<R, C>,
) -> Result<Bridge<R>, PluginInvokeError> {
    let handle = api.register_android_plugin(PLUGIN_IDENTIFIER, "BridgePlugin")?;
    log::info!("Android 桥接插件已装载（{PLUGIN_IDENTIFIER}）");
    Ok(Bridge(handle))
}

// ---------------------------------------------------------------------------
// 前端命令层：JS wrapper（src/lib/android.ts）经 plugin:dockpilot-bridge|* 调用。
// 命令只做参数转发（payload 为 camelCase 的 JSObject），业务语义与内部包装函数一致
// ---------------------------------------------------------------------------

/// 桥接可用性探测（前端 isBridgeAvailable 用）
#[tauri::command]
fn ping() -> CmdResultT<()> {
    Ok(())
}

#[tauri::command]
async fn start_monitoring_service_cmd(
    app: tauri::AppHandle,
    payload: ServicePayload,
) -> CmdResultT<()> {
    start_monitoring_service(&app, &payload.connection_name).await
}

#[tauri::command]
async fn update_monitoring_service_cmd(
    app: tauri::AppHandle,
    payload: ServicePayload,
) -> CmdResultT<()> {
    update_monitoring_service(&app, &payload.connection_name).await
}

#[tauri::command]
async fn stop_monitoring_service_cmd(app: tauri::AppHandle) -> CmdResultT<()> {
    stop_monitoring_service(&app).await
}

#[tauri::command]
async fn persist_tree_uri_cmd(app: tauri::AppHandle, payload: TreeUriPayload) -> CmdResultT<()> {
    persist_tree_uri(&app, &payload.tree_uri).await
}

#[tauri::command]
async fn copy_tree_to_cache_cmd(app: tauri::AppHandle, payload: TreePayload) -> CmdResultT<String> {
    copy_tree_to_cache(&app, &payload.tree_uri, &payload.cache_rel_path).await
}

#[tauri::command]
async fn copy_cache_dir_to_tree_cmd(app: tauri::AppHandle, payload: TreePayload) -> CmdResultT<()> {
    copy_cache_dir_to_tree(&app, &payload.tree_uri, &payload.cache_rel_path).await
}

#[tauri::command]
async fn delete_tree_cmd(app: tauri::AppHandle, payload: DeleteTreePayload) -> CmdResultT<()> {
    delete_tree(&app, &payload.tree_uri, &payload.relative_path).await
}

#[tauri::command]
async fn share_file_cmd(app: tauri::AppHandle, payload: ShareFilePayload) -> CmdResultT<()> {
    share_file(&app, &payload.path, &payload.mime, &payload.title).await
}

#[tauri::command]
async fn share_text_cmd(app: tauri::AppHandle, payload: ShareTextPayload) -> CmdResultT<()> {
    share_text(&app, &payload.text, &payload.title).await
}

// ---------------------------------------------------------------------------
// Keystore 主密钥包装（P1-2 secret_store 调用）
// ---------------------------------------------------------------------------

#[derive(Serialize)]
struct WrapKeyPayload {
    key: String,
}

#[derive(Deserialize)]
struct WrapKeyResult {
    wrapped: String,
}

#[derive(Serialize)]
struct UnwrapKeyPayload {
    wrapped: String,
}

#[derive(Deserialize)]
struct UnwrapKeyResult {
    key: String,
}

/// 用 AndroidKeyStore 持有的 AES-256-GCM 密钥包装主密钥（输入/输出均 base64）
pub async fn wrap_master_key(app: &tauri::AppHandle, key_b64: &str) -> Result<String, String> {
    let b = bridge(app)?;
    let r: WrapKeyResult =
        b.0.run_mobile_plugin_async(
            "wrapMasterKey",
            WrapKeyPayload {
                key: key_b64.to_string(),
            },
        )
        .await
        .map_err(|e| format!("wrapMasterKey: {e}"))?;
    Ok(r.wrapped)
}

/// 解包主密钥（密文来自 secrets.key）
pub async fn unwrap_master_key(
    app: &tauri::AppHandle,
    wrapped_b64: &str,
) -> Result<String, String> {
    let b = bridge(app)?;
    let r: UnwrapKeyResult =
        b.0.run_mobile_plugin_async(
            "unwrapMasterKey",
            UnwrapKeyPayload {
                wrapped: wrapped_b64.to_string(),
            },
        )
        .await
        .map_err(|e| format!("unwrapMasterKey: {e}"))?;
    Ok(r.key)
}

// ---------------------------------------------------------------------------
// SAF 目录树（P1-3 host_file / 目录上传下载调用）
// ---------------------------------------------------------------------------

#[derive(Serialize, Deserialize)]
struct TreePayload {
    #[serde(rename = "treeUri")]
    tree_uri: String,
    #[serde(rename = "cacheRelPath")]
    cache_rel_path: String,
}

#[derive(Serialize, Deserialize)]
struct TreeUriPayload {
    #[serde(rename = "treeUri")]
    tree_uri: String,
}

#[derive(Serialize, Deserialize)]
struct DeleteTreePayload {
    #[serde(rename = "treeUri")]
    tree_uri: String,
    #[serde(rename = "relativePath")]
    relative_path: String,
}

#[derive(Deserialize)]
struct CopyTreeResult {
    target: String,
    errors: String,
}

#[derive(Deserialize)]
struct ErrorsResult {
    errors: String,
}

/// 持久化目录树 URI 的读写授权（前端选目录后调用一次）
pub async fn persist_tree_uri(app: &tauri::AppHandle, tree_uri: &str) -> Result<(), String> {
    let b = bridge(app)?;
    b.0.run_mobile_plugin_async::<serde_json::Value>(
        "persistTreeUri",
        TreeUriPayload {
            tree_uri: tree_uri.to_string(),
        },
    )
    .await
    .map_err(|e| format!("persistTreeUri: {e}"))?;
    Ok(())
}

/// SAF 树 → 应用缓存目录（目录下载第一步；返回缓存绝对路径）
pub async fn copy_tree_to_cache(
    app: &tauri::AppHandle,
    tree_uri: &str,
    cache_rel: &str,
) -> Result<String, String> {
    let b = bridge(app)?;
    let r: CopyTreeResult =
        b.0.run_mobile_plugin_async(
            "copyTreeToCache",
            TreePayload {
                tree_uri: tree_uri.to_string(),
                cache_rel_path: cache_rel.to_string(),
            },
        )
        .await
        .map_err(|e| format!("copyTreeToCache: {e}"))?;
    if !r.errors.is_empty() {
        log::warn!("SAF 树复制部分失败: {}", r.errors);
    }
    Ok(r.target)
}

/// 应用缓存目录 → SAF 树（目录上传/导出第二步）
pub async fn copy_cache_dir_to_tree(
    app: &tauri::AppHandle,
    tree_uri: &str,
    cache_rel: &str,
) -> Result<(), String> {
    let b = bridge(app)?;
    let r: ErrorsResult =
        b.0.run_mobile_plugin_async(
            "copyCacheDirToTree",
            TreePayload {
                tree_uri: tree_uri.to_string(),
                cache_rel_path: cache_rel.to_string(),
            },
        )
        .await
        .map_err(|e| format!("copyCacheDirToTree: {e}"))?;
    if !r.errors.is_empty() {
        return Err(crate::i18n::tr("err.safCopyFailed", &[("err", &r.errors)]));
    }
    Ok(())
}

/// 删除 SAF 树内子树（空 relative_path = 清空树）
pub async fn delete_tree(
    app: &tauri::AppHandle,
    tree_uri: &str,
    relative_path: &str,
) -> Result<(), String> {
    let b = bridge(app)?;
    b.0.run_mobile_plugin_async::<serde_json::Value>(
        "deleteTree",
        DeleteTreePayload {
            tree_uri: tree_uri.to_string(),
            relative_path: relative_path.to_string(),
        },
    )
    .await
    .map_err(|e| format!("deleteTree: {e}"))?;
    Ok(())
}

// ---------------------------------------------------------------------------
// 前台服务（P1-6 lib.rs / conn.rs 切换连接时调用）
// ---------------------------------------------------------------------------

#[derive(Serialize, Deserialize)]
struct ServicePayload {
    #[serde(rename = "connectionName")]
    connection_name: String,
}

pub async fn start_monitoring_service(
    app: &tauri::AppHandle,
    connection_name: &str,
) -> Result<(), String> {
    let b = bridge(app)?;
    b.0.run_mobile_plugin_async::<serde_json::Value>(
        "startMonitoringService",
        ServicePayload {
            connection_name: connection_name.to_string(),
        },
    )
    .await
    .map_err(|e| format!("startMonitoringService: {e}"))?;
    Ok(())
}

pub async fn update_monitoring_service(
    app: &tauri::AppHandle,
    connection_name: &str,
) -> Result<(), String> {
    let b = bridge(app)?;
    b.0.run_mobile_plugin_async::<serde_json::Value>(
        "updateMonitoringService",
        ServicePayload {
            connection_name: connection_name.to_string(),
        },
    )
    .await
    .map_err(|e| format!("updateMonitoringService: {e}"))?;
    Ok(())
}

pub async fn stop_monitoring_service(app: &tauri::AppHandle) -> Result<(), String> {
    let b = bridge(app)?;
    b.0.run_mobile_plugin_async::<serde_json::Value>("stopMonitoringService", ())
        .await
        .map_err(|e| format!("stopMonitoringService: {e}"))?;
    Ok(())
}

// ---------------------------------------------------------------------------
// 分享（P1-3 导出替代 openPath）
// ---------------------------------------------------------------------------

#[derive(Serialize, Deserialize)]
struct ShareFilePayload {
    path: String,
    mime: String,
    title: String,
}

#[derive(Serialize, Deserialize)]
struct ShareTextPayload {
    text: String,
    title: String,
}

/// 分享文本到外部应用（克隆码 / 日志片段等轻量导出）
pub async fn share_text(app: &tauri::AppHandle, text: &str, title: &str) -> Result<(), String> {
    let b = bridge(app)?;
    b.0.run_mobile_plugin_async::<serde_json::Value>(
        "shareText",
        ShareTextPayload {
            text: text.to_string(),
            title: title.to_string(),
        },
    )
    .await
    .map_err(|e| format!("shareText: {e}"))?;
    Ok(())
}

pub async fn share_file(
    app: &tauri::AppHandle,
    path: &str,
    mime: &str,
    title: &str,
) -> Result<(), String> {
    let b = bridge(app)?;
    b.0.run_mobile_plugin_async::<serde_json::Value>(
        "shareFile",
        ShareFilePayload {
            path: path.to_string(),
            mime: mime.to_string(),
            title: title.to_string(),
        },
    )
    .await
    .map_err(|e| format!("shareFile: {e}"))?;
    Ok(())
}
