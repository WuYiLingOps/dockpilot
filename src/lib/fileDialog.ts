/**
 * 文件选择/保存统一封装（P1-3）：桌面与 Android 共用一层调用签名。
 *
 * - 单/多文件 open、save 用 plugin-dialog（Android 上返回 content:// URI）
 * - 目录选择：桌面用 plugin-dialog directory；Android 用同一 API（Tauri dialog
 *   插件在 Android 走 ACTION_OPEN_DOCUMENT_TREE，返回树 URI）
 * - 目录树 URI 的持久化授权与缓存桥接由 src/lib/android.ts 的 SAF 函数承担
 * - 导出类操作统一落应用缓存目录（appCacheDir），随后 shareFile 分享给用户
 */
import { open, save } from "@tauri-apps/plugin-dialog";
import { isBridgeAvailable, persistTreeUri, shareFile } from "./android";
import { platform } from "./platform";

/** Android 应用缓存目录前缀（导出暂存用；Rust 侧返回绝对路径） */
let cachedAndroidCacheDir: string | null = null;

async function androidCacheDir(): Promise<string> {
  if (cachedAndroidCacheDir) return cachedAndroidCacheDir;
  const { appCacheDir } = await import("@tauri-apps/api/path");
  cachedAndroidCacheDir = await appCacheDir();
  return cachedAndroidCacheDir;
}

/** 选择单个文件（返回平台路径或 content:// URI；取消返回 null） */
export async function pickFile(filters?: { name: string; extensions: string[] }[]): Promise<string | null> {
  const r = await open({
    multiple: false,
    directory: false,
    filters,
  });
  return typeof r === "string" ? r : null;
}

/** 选择多个文件（取消返回空数组） */
export async function pickFiles(filters?: { name: string; extensions: string[] }[]): Promise<string[]> {
  const r = await open({
    multiple: true,
    directory: false,
    filters,
  });
  if (Array.isArray(r)) return r;
  return typeof r === "string" ? [r] : [];
}

/** 选择目录（Android 返回 tree URI；桌面返回绝对路径；取消 null） */
export async function pickDirectory(): Promise<string | null> {
  const r = await open({ directory: true, multiple: false });
  if (typeof r === "string" && r) {
    // Android 树 URI 需持久化授权，后续会话仍可访问
    if (r.startsWith("content://")) {
      try {
        if (await isBridgeAvailable()) {
          await persistTreeUri(r);
        }
      } catch {
        // 持久化失败不阻断（当前会话仍可用）
      }
    }
    return r;
  }
  return null;
}

/** 保存对话框（桌面返回目标路径；Android 无系统保存对话框，返回 null 走缓存+分享路径） */
export async function pickSavePath(
  defaultName: string,
  filters?: { name: string; extensions: string[] }[],
): Promise<string | null> {
  const p = await platform();
  if (p === "android") {
    // Android：不经 save 对话框，直接以缓存路径返回（调用方写缓存后 shareFile）
    const dir = await androidCacheDir();
    return `${dir}/${defaultName}`;
  }
  const r = await save({ defaultPath: defaultName, filters });
  return typeof r === "string" ? r : null;
}

/** Android 导出收尾：把缓存文件经系统分享面板交给用户（桌面为空操作） */
export async function shareExportedFile(path: string, mime: string, title: string): Promise<void> {
  const p = await platform();
  if (p !== "android") return;
  if (!(await isBridgeAvailable())) return;
  try {
    await shareFile(path, mime, title);
  } catch {
    // 用户取消分享或无可用应用：静默（文件仍在缓存，可再次分享）
  }
}
