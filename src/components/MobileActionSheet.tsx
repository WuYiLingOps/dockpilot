/**
 * 移动端操作菜单（B3）：卡片 `⋯` 按钮唤起的底部 Sheet。
 * 项 = 图标 + 文案（+ 可选危险态），点按后自动关闭。桌面不使用。
 */
import { useEffect } from "react";
import type { LucideIcon } from "lucide-react";
import { useT } from "../lib/i18n";
import { cn } from "./ui";

export type MobileActionItem = {
  key: string;
  label: string;
  icon: LucideIcon;
  /** 危险操作（删除等）：红色文案与图标 */
  danger?: boolean;
  /** 禁用（附原因 title） */
  disabled?: boolean;
  disabledTitle?: string;
  onSelect: () => void;
};

export function MobileActionSheet({
  open,
  title,
  subtitle,
  items,
  onClose,
}: {
  open: boolean;
  /** 实体名（卡片标题），菜单上下文 */
  title: string;
  /** 次要信息（状态行等） */
  subtitle?: string;
  items: MobileActionItem[];
  onClose: () => void;
}) {
  const t = useT();

  // 打开期间锁 body 滚动 + Esc 关闭（桌面预览路径）
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <>
      <div
        className="animate-fade fixed inset-0 z-50 bg-black/40"
        onClick={onClose}
      />
      <div className="animate-pop fixed inset-x-0 bottom-0 z-50 rounded-t-2xl bg-panel pb-[max(8px,var(--safe-bottom,0px))] pt-2 shadow-[0_-8px_32px_rgba(0,0,0,0.25)]">
        {/* 抓手 */}
        <div className="mx-auto mb-1 h-1 w-10 rounded-full bg-edge-strong" />
        {/* 实体上下文 */}
        <div className="px-5 pb-2 pt-1">
          <div className="truncate text-[16px] font-semibold text-fg">{title}</div>
          {subtitle && (
            <div className="truncate text-[12px] text-fg3">{subtitle}</div>
          )}
        </div>
        {/* 操作项 */}
        <div className="pb-1">
          {items.map((item) => (
            <button
              key={item.key}
              type="button"
              disabled={item.disabled}
              title={item.disabledTitle}
              onClick={() => {
                onClose();
                item.onSelect();
              }}
              className={cn(
                "flex w-full items-center gap-4 px-5 py-3.5 text-left text-[15px] font-medium active:bg-hover disabled:opacity-40",
                item.danger ? "text-err" : "text-fg",
              )}
            >
              <item.icon size={20} strokeWidth={1.8} className="shrink-0" />
              <span className="min-w-0 flex-1 truncate">{item.label}</span>
            </button>
          ))}
        </div>
        {/* 取消 */}
        <div className="px-5 pb-1 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="w-full rounded-2xl bg-panel2 py-3 text-center text-[15px] font-semibold text-fg2 active:bg-hover"
          >
            {t("common.cancel")}
          </button>
        </div>
      </div>
    </>
  );
}

/** 卡片右上角的 `⋯` 触发按钮（移动端专用，桌面不渲染由调用方判断） */
export function MobileCardMenuButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label="more"
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      className="mobile-pressable -mr-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-fg3 active:bg-hover"
    >
      <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
        <circle cx="5" cy="12" r="1.8" />
        <circle cx="12" cy="12" r="1.8" />
        <circle cx="19" cy="12" r="1.8" />
      </svg>
    </button>
  );
}
