import { QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import ReactDOM from "react-dom/client";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Toaster } from "sonner";
import App from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { applog, installGlobalErrorHandlers } from "./lib/applog";
import { t } from "./lib/i18n";
import { useTheme } from "./lib/theme";
import "./index.css";

const queryClient = new QueryClient({
  queryCache: new QueryCache({
    // 查询失败（重试耗尽）统一记录到应用日志；同一键的相同错误只记一次，避免轮询刷屏
    onError: (() => {
      const lastByKey = new Map<string, string>();
      return (error, query) => {
        const key = String(query.queryKey[0] ?? "");
        const msg = String(error);
        if (lastByKey.get(key) === msg) return;
        lastByKey.set(key, msg);
        void applog.warn(t("log.queryFailed", { key, msg }));
      };
    })(),
  }),
  defaultOptions: {
    queries: { retry: 1, refetchOnWindowFocus: false },
  },
});

// 全局兜底：未捕获异常 / Promise 拒绝写入应用日志
installGlobalErrorHandlers();

// 窗口圆角：CSS clip-path 裁剪方案仅用于 Linux；Windows 上 WebView2 透明合成的
// 裁剪边缘会有黑边瑕疵，改用原生 DWM 圆角（见 src-tauri lib.rs），页面恒为直角。
// 最大化/全屏时给 html 加 window-square 恢复直角（规则见 index.css）。
// 浏览器预览（tauri-mock）没有窗口插件命令，isMaximized 失败即保持圆角
function setupWindowCorner() {
  const apply = (square: boolean) =>
    document.documentElement.classList.toggle("window-square", square);
  // Android 无桌面窗口语义（无最大化/圆角），跳过窗口检测
  if (navigator.userAgent.includes("Android")) return;
  if (navigator.userAgent.includes("Windows NT")) {
    apply(true);
    return;
  }
  try {
    const win = getCurrentWindow();
    const update = () => {
      void Promise.all([win.isMaximized(), win.isFullscreen()])
        .then(([max, full]) => apply(max || full))
        .catch(() => apply(false));
    };
    void update();
    try {
      void win.listen("tauri://resize", update);
    } catch {
      // mock 环境无事件系统
    }
  } catch {
    // 非 Tauri 环境：保持圆角
  }
}
setupWindowCorner();

// Android 平台级初始化：返回键兜底、WebView 版本检测、前后台切换重校验。
// 仅 Android 执行（桌面/浏览器 mock 无返回键与生命周期事件）
void import("./lib/platform").then(({ platform }) =>
  void platform().then((p) => {
    if (p === "android") {
      void import("./lib/androidPlatform").then(({ setupAndroid }) =>
        setupAndroid(queryClient),
      );
    }
  }),
);

// Android 安全区：三键导航栏不产生 safe-area-inset（env() 返回 0），
// MainActivity.onWebViewCreate 监听 WindowInsets 后经此桥写入实际高度。
// Kotlin 传入的是物理像素，需除以 devicePixelRatio 转成 CSS 像素；
// 与 env() 取大者（手势条模式 env() 有值且更准确），window 尽早注册——
// Kotlin 侧多拍重发（300ms-2500ms）在前端 bundle 就绪后必有一拍送达。
(window as unknown as Record<string, unknown>).__setAndroidSafeAreas = (
  top: number,
  bottom: number,
) => {
  const dpr = window.devicePixelRatio || 1;
  const html = document.documentElement;
  const cur = getComputedStyle(html);
  const envTop = parseFloat(cur.getPropertyValue("--safe-top-env")) || 0;
  const envBottom = parseFloat(cur.getPropertyValue("--safe-bottom-env")) || 0;
  html.style.setProperty("--safe-top", `${Math.max(top / dpr, envTop)}px`);
  html.style.setProperty("--safe-bottom", `${Math.max(bottom / dpr, envBottom)}px`);
};

// 不使用 StrictMode：日志/终端等流式副作用依赖挂载-卸载生命周期，
// 开发期的双重挂载会造成重复订阅
ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <QueryClientProvider client={queryClient}>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
    <ThemedToaster />
  </QueryClientProvider>,
);

function ThemedToaster() {
  const { isDark } = useTheme();
  return <Toaster theme={isDark ? "dark" : "light"} position="top-center" richColors />;
}
