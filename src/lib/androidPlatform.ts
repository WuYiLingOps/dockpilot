/**
 * Android 平台级初始化与生命周期（P1-7/P1-8/P1-9 前端部分）。
 * main.tsx 在 Android 平台调用 setupAndroid()，桌面与浏览器 mock 不执行。
 */
import { listen } from "@tauri-apps/api/event";
import { onBackButtonPress } from "@tauri-apps/api/app";
import { exit } from "@tauri-apps/plugin-process";
import type { QueryClient } from "@tanstack/react-query";

/** WebView 版本检测（Tailwind 4 需要 Chromium 111+）：过低时页面仍可渲染，
 *  但样式可能异常——给出一次性提示，不阻断使用 */
function checkWebViewVersion(): void {
  const m = navigator.userAgent.match(/Chrome\/(\d+)\./);
  const major = m ? Number(m[1]) : 0;
  if (major > 0 && major < 111) {
    console.warn(`[dockpilot] WebView ${major} < 111，部分样式可能异常，建议升级 Android System WebView`);
  }
}

/** 后台 → 前台恢复（Rust RunEvent::Resumed → emit app-resumed）：
 *  失效全部查询缓存（连接可能已被系统断开），由 React Query 自动重取 */
async function setupResumeRevalidate(queryClient: QueryClient): Promise<() => void> {
  const unlisten = await listen("app-resumed", () => {
    void queryClient.invalidateQueries();
  });
  return unlisten;
}

/** 页面可见性：进入后台暂停轮询（React Query refetchOnWindowFocus=false 时
 *  定时器仍在跑），回到前台恢复。用 invalidate 触发一次立即刷新 */
function setupVisibilityRevalidate(queryClient: QueryClient): () => void {
  const onVisible = () => {
    if (document.visibilityState === "visible") {
      void queryClient.invalidateQueries();
    }
  };
  document.addEventListener("visibilitychange", onVisible);
  return () => document.removeEventListener("visibilitychange", onVisible);
}

/** 返回键导航（P1-8）：P2-2 MobileShell 引入导航栈后，由导航层注册真正的
 *  逐级返回 handler；当前先注册根级兜底——直接退出应用 */
function setupBackButton(): void {
  onBackButtonPress(() => {
    // TODO(P2-2): 导航栈非空时逐级返回；栈空才退出
    void exit(0);
  });
}

/** Android 平台入口：main.tsx 在 platform() === "android" 时调用 */
export function setupAndroid(queryClient: QueryClient): void {
  checkWebViewVersion();
  setupBackButton();
  setupVisibilityRevalidate(queryClient);
  void setupResumeRevalidate(queryClient);
}
