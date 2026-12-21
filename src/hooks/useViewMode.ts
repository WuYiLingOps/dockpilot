import { useCallback, useState } from "react";

/** 列表页视图模式：卡片 / 列表 */
export type ViewMode = "list" | "cards";

/**
 * 列表页卡片/列表视图的持久化（纯本地 UI 偏好，不进设置文件 / 云同步，同侧栏折叠）。
 * 各页面用独立 key（如 dockpilot.containers.view / dockpilot.compose.view），互不影响。
 */
export function useViewMode(key: string): {
  viewMode: ViewMode;
  switchViewMode: (v: ViewMode) => void;
} {
  const [viewMode, setViewMode] = useState<ViewMode>(() => {
    try {
      return localStorage.getItem(key) === "cards" ? "cards" : "list";
    } catch {
      return "list";
    }
  });
  const switchViewMode = useCallback(
    (v: ViewMode) => {
      setViewMode(v);
      try {
        localStorage.setItem(key, v);
      } catch {
        // 忽略持久化失败，视图模式仍在本会话内生效
      }
    },
    [key],
  );
  return { viewMode, switchViewMode };
}
