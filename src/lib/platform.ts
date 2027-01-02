import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

/** 后端运行平台（std::env::consts::OS："linux" / "windows" / "macos" / "android"），进程内只取一次 */
const platformPromise: Promise<string> = invoke<string>("platform").catch(() => "linux");

export function platform(): Promise<string> {
  return platformPromise;
}

/**
 * 浏览器 mock 的平台覆盖：?platform=android / localStorage["dockpilot.platform"]。
 * 优先级：URL 参数 > localStorage > 后端返回。桌面开发者可在浏览器里预览移动端
 * Shell（配 tauri-mock.js 的平台 mock），不影响 Tauri 环境
 */
export function mockPlatformOverride(): string | null {
  try {
    const url = new URLSearchParams(window.location.search).get("platform");
    if (url) return url;
    return localStorage.getItem("dockpilot.platform");
  } catch {
    return null;
  }
}

// 进程内解析后的平台（含 mock 覆盖）；platform() 消费前先完成覆盖判定
let resolved: string | null = null;
let resolvedPromise: Promise<string> | null = null;

export function resolvedPlatform(): Promise<string> {
  if (resolvedPromise) return resolvedPromise;
  resolvedPromise = (async () => {
    const override = mockPlatformOverride();
    const p = override ?? (await platform());
    resolved = p;
    // 全局移动态：html.platform-mobile 驱动 CSS 的移动端降级样式（P2-1）
    if (p === "android") {
      document.documentElement.classList.add("platform-mobile");
    }
    return p;
  })();
  return resolvedPromise;
}

export function platformSync(): string {
  return resolved ?? "";
}

/** 应用版本（tauri.conf.json 的 version；mock 环境回退占位值），进程内只取一次 */
const versionPromise: Promise<string> = import("@tauri-apps/api/app")
  .then(({ getVersion }) => getVersion())
  .catch(() => "0.0.0");

export function getAppVersion(): Promise<string> {
  return versionPromise;
}

/** 是否 Windows 构建：依赖本机 Docker 的功能（本地连接/镜像加速/编排）在 Windows 不可用 */
export function useIsWindows(): boolean {
  const [win, setWin] = useState(false);
  useEffect(() => {
    let mounted = true;
    void resolvedPlatform().then((p) => {
      if (mounted) setWin(p === "windows");
    });
    return () => {
      mounted = false;
    };
  }, []);
  return win;
}

/** 平台是否支持「本地连接」（本机 /var/run/docker.sock）：仅 Unix 桌面（Linux / macOS）。
 *  Windows / Android 无本机 Docker socket，连接列表与类型选择器均不出现本地连接 */
export function supportsLocalPlatform(p: string): boolean {
  return p !== "" && p !== "windows" && p !== "android";
}

/** 当前平台是否支持本地连接（解析完成前一律按不支持处理，避免闪现本地选项） */
export function useSupportsLocal(): boolean {
  const [ok, setOk] = useState(() => supportsLocalPlatform(platformSync()));
  useEffect(() => {
    let mounted = true;
    void resolvedPlatform().then((p) => {
      if (mounted) setOk(supportsLocalPlatform(p));
    });
    return () => {
      mounted = false;
    };
  }, []);
  return ok;
}

/** 是否 Android 构建：移动端 Shell/触屏适配/远程连接引导的判断依据 */
export function useIsAndroid(): boolean {
  const [android, setAndroid] = useState(platformSync() === "android");
  useEffect(() => {
    let mounted = true;
    void resolvedPlatform().then((p) => {
      if (mounted) setAndroid(p === "android");
    });
    return () => {
      mounted = false;
    };
  }, []);
  return android;
}

/** 通用平台 hook：返回当前平台字符串（解析完成前为空串） */
export function useIsPlatform(): string {
  const [p, setP] = useState(platformSync());
  useEffect(() => {
    let mounted = true;
    void resolvedPlatform().then((v) => {
      if (mounted) setP(v);
    });
    return () => {
      mounted = false;
    };
  }, []);
  return p;
}
