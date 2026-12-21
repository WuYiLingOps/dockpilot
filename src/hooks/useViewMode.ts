import { useCallback, useState } from "react";

/** 列表页视图模式：卡片 / 列表 */
export type ViewMode = "list" | "cards";

function isValidViewMode(v: string | null): v is ViewMode {
  return v === "list" || v === "cards";
}

/**
 * 列表页卡片/列表视图模式。语义为「默认值 + 会话覆盖」：
 * - 设置文件中的 *_default_view（随云同步）是默认值，经 defaultMode 传入；
 * - 页头手动切换写 localStorage（各页独立 key，如 dockpilot.containers.view），
 *   本页下次进入优先用它——个人习惯覆盖默认值，设备本地、不参与云同步；
 * - localStorage 无有效值（新设备 / 被清理）时回落设置默认值。
 */
export function useViewMode(
  key: string,
  defaultMode: ViewMode = "list",
): {
  viewMode: ViewMode;
  switchViewMode: (v: ViewMode) => void;
} {
  const [viewMode, setViewMode] = useState<ViewMode>(() => {
    try {
      const stored = localStorage.getItem(key);
      if (isValidViewMode(stored)) return stored;
    } catch {
      // localStorage 不可用时直接跟随设置默认值
    }
    return defaultMode;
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
