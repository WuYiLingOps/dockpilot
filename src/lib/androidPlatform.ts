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

/**
 * 返回键导航（P1-8 / P2-2）：系统返回键经 Tauri back-button 事件转发给
 * 前端导航层处理——MobileShell 的返回栈（连接面板 → 弹窗 → 详情页逐级
 * 出栈），栈空时由导航层 dispatch `dockpilot-exit-request` 回到这里退出。
 * Tauri 的 back-button 是通知型事件（无法在前端取消默认行为），所以
 * "退出"必须由前端在确认无拦截层后显式调用，不能留在本兜底里。
 */
function setupBackButton(): void {
  onBackButtonPress(() => {
    window.dispatchEvent(new CustomEvent("dockpilot-back"));
  });
  window.addEventListener("dockpilot-exit-request", () => {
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
