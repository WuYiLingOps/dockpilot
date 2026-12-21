/**
 * Android 本机桥接封装（P1-1）：Keystore 主密钥 / SAF 目录树 / 前台服务 / 分享。
 *
 * Kotlin 插件位于 src-tauri/gen/android/.../bridge/，Rust 侧经 android_bridge
 * 注册为 Tauri 插件 "dockpilot-bridge"，前端用 @tauri-apps/api/core 的
 * invoke 直调插件命令（Tauri 2 移动插件自动暴露 `plugin:<name>|<command>` 形式）。
 * 仅 Android 调用；桌面调用会报"插件不存在"，组件层须先经 useIsAndroid 判断。
 */
import { invoke, isTauri } from "@tauri-apps/api/core";

/** 桥接插件是否可用（Android 真机/模拟器上为 true；浏览器 mock/桌面为 false） */
let available: boolean | null = null;

async function checkAvailable(): Promise<boolean> {
  if (available !== null) return available;
  if (!isTauri()) {
    available = false;
    return available;
  }
  try {
    await invoke("plugin:dockpilot-bridge|ping");
    available = true;
  } catch {
    available = false;
  }
  return available;
}

export function isBridgeAvailable(): Promise<boolean> {
  return checkAvailable();
}

// ---------------------------------------------------------------------------
// 前台服务（后台持续监控的常驻通知）
// ---------------------------------------------------------------------------

export async function startMonitoringService(connectionName: string): Promise<void> {
  await invoke("plugin:dockpilot-bridge|start_monitoring_service", {
    payload: { connectionName },
  });
}

export async function updateMonitoringService(connectionName: string): Promise<void> {
  await invoke("plugin:dockpilot-bridge|update_monitoring_service", {
    payload: { connectionName },
  });
}

export async function stopMonitoringService(): Promise<void> {
  await invoke("plugin:dockpilot-bridge|stop_monitoring_service");
}

// ---------------------------------------------------------------------------
// SAF 目录树（目录上传/下载的移动端文件桥）
// ---------------------------------------------------------------------------

/** 持久化目录树 URI 的读写授权（选目录成功后调用一次） */
export async function persistTreeUri(treeUri: string): Promise<void> {
  await invoke("plugin:dockpilot-bridge|persist_tree_uri", {
    payload: { treeUri },
  });
}

/** SAF 树 → 应用缓存目录；返回缓存绝对路径（Rust 侧继续读取） */
export async function copyTreeToCache(treeUri: string, cacheRelPath: string): Promise<string> {
  return await invoke<string>("plugin:dockpilot-bridge|copy_tree_to_cache", {
    payload: { treeUri, cacheRelPath },
  });
}

/** 应用缓存目录 → SAF 树 */
export async function copyCacheDirToTree(treeUri: string, cacheRelPath: string): Promise<void> {
  await invoke("plugin:dockpilot-bridge|copy_cache_dir_to_tree", {
    payload: { treeUri, cacheRelPath },
  });
}

/** 删除 SAF 树内子树（relativePath 空 = 清空树） */
export async function deleteTree(treeUri: string, relativePath = ""): Promise<void> {
  await invoke("plugin:dockpilot-bridge|delete_tree", {
    payload: { treeUri, relativePath },
  });
}

// ---------------------------------------------------------------------------
// 分享（FileProvider：导出文件/文本到外部应用，替代桌面 openPath）
// ---------------------------------------------------------------------------

export async function shareFile(path: string, mime: string, title = ""): Promise<void> {
  await invoke("plugin:dockpilot-bridge|share_file", {
    payload: { path, mime, title },
  });
}

export async function shareText(text: string, title = ""): Promise<void> {
  await invoke("plugin:dockpilot-bridge|share_text", {
    payload: { text, title },
  });
}
