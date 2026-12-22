/**
 * 移动端 Shell（P2-2）：Android 的应用框架层——顶部状态栏 + 页面内容区 +
 * 底部标签导航 + 「更多」面板。桌面端不渲染本组件（App.tsx 按平台分支）。
 *
 * 导航栈：push/pop 驱动详情页与全屏弹层，系统返回键经 androidPlatform 的
 * onBackButtonPress 触发 popBack（P1-8 根级兜底在栈空时才退出应用）。
 */
import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Boxes,
  Check,
  ChevronUp,
  Eraser,
  HardDrive,
  Image as ImageIcon,
  KeyRound,
  LayoutDashboard,
  Layers,
  MoreHorizontal,
  Network,
  RefreshCw,
  Settings,
  ShieldCheck,
} from "lucide-react";
import { api } from "../lib/api";
import { useT, type TFunc } from "../lib/i18n";
import { cn, Spinner, StatusDot } from "./ui";
import { activeConnection, displayConnName, useSettings, useSwitchConnection } from "../lib/settings";
import type { ConnectionKind } from "../types/settings";
import type { PageKey } from "./Sidebar";

/** 底部导航项：概览/容器/镜像/编排/更多（其余页面收进 More Sheet） */
const TABS: { key: PageKey; labelKey: Parameters<TFunc>[0]; icon: typeof Boxes }[] = [
  { key: "overview", labelKey: "nav.overview", icon: LayoutDashboard },
  { key: "containers", labelKey: "nav.containers", icon: Boxes },
  { key: "images", labelKey: "nav.images", icon: ImageIcon },
  { key: "compose", labelKey: "nav.compose", icon: Layers },
];

/** 更多面板项：清理/存储/设置（低频页不占底栏） */
const MORE_ITEMS: { key: PageKey; labelKey: Parameters<TFunc>[0]; icon: typeof Boxes }[] = [
  { key: "storage", labelKey: "nav.storage", icon: HardDrive },
  { key: "cleanup", labelKey: "nav.cleanup", icon: Eraser },
  { key: "settings", labelKey: "nav.settings", icon: Settings },
];

const KIND_ICON: Record<ConnectionKind, typeof Boxes> = {
  local: Boxes,
  ssh: KeyRound,
  tls: ShieldCheck,
  tcp: Network,
};

// ---------------------------------------------------------------------------
// 导航栈：Shell 内的逐级返回（详情页 / 全屏弹层）。页面级状态由 App 持有，
// 这里仅维护「返回处理器」栈——每层 UI 可压入自己的关闭逻辑
// ---------------------------------------------------------------------------

type BackEntry = { id: number; handler: () => void };

const NavStackContext = createContext<{
  pushBack: (handler: () => void) => () => void;
  popBack: () => void;
  stackDepth: number;
}>({ pushBack: () => () => {}, popBack: () => {}, stackDepth: 0 });

/** 压入返回处理器：组件卸载时自动弹出（返回注销函数） */
export function useBackHandler(handler: () => void, active = true): void {
  const { pushBack } = useContext(NavStackContext);
  useEffect(() => {
    if (!active) return;
    return pushBack(handler);
    // handler 由调用方保证稳定（或经 ref 转发）；变更时重挂
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pushBack, active]);
}

// ---------------------------------------------------------------------------
// Shell
// ---------------------------------------------------------------------------

export function MobileShell({
  page,
  onPage,
  onOpenSettings,
  onRefresh,
  refreshing,
  children,
}: {
  page: PageKey;
  onPage: (p: PageKey) => void;
  /** 设置不是页面而是弹窗：More 面板的设置项由此回调唤起（与桌面侧栏一致） */
  onOpenSettings: () => void;
  onRefresh: () => void;
  refreshing: boolean;
  children: React.ReactNode;
}) {
  const t = useT();
  const [moreOpen, setMoreOpen] = useState(false);
  const [connOpen, setConnOpen] = useState(false);
  const [backStack, setBackStack] = useState<BackEntry[]>([]);

  const pushBack = useCallback((handler: () => void) => {
    const id = Date.now() + Math.random();
    setBackStack((s) => [...s, { id, handler }]);
    return () => setBackStack((s) => s.filter((e) => e.id !== id));
  }, []);
  const popBack = useCallback(() => {
    setBackStack((s) => {
      const last = s[s.length - 1];
      if (last) {
        // 栈顶处理器负责自己的状态收尾；弹出后由系统决定是否退出
        setTimeout(() => last.handler(), 0);
        return s.slice(0, -1);
      }
      return s;
    });
  }, []);

  // 导航栈接入系统返回键：经 window 事件桥接 androidPlatform 的根级兜底。
  // 栈非空时拦截（dispatchEvent 返回 false 阻止默认退出）
  useEffect(() => {
    const onAndroidBack = () => {
      if (moreOpen) {
        setMoreOpen(false);
        return true;
      }
      if (connOpen) {
        setConnOpen(false);
        return true;
      }
      if (backStack.length > 0) {
        popBack();
        return true;
      }
      return false; // 栈空：交给根级兜底（退出应用）
    };
    window.addEventListener("dockpilot-back", () => {
      onAndroidBack();
    });
    return () => window.removeEventListener("dockpilot-back", () => {});
  }, [moreOpen, connOpen, backStack.length, popBack]);

  const settingsQuery = useQuery({
    queryKey: ["settings"],
    queryFn: api.getSettings,
  });
  // Android 无 local 兜底（activeConnection 的 local fallback 是桌面语义）：
  // 无连接设置时显示引导文案而非错误的 Local
  const activeConn = {
    data: settingsQuery.data?.connections.length
      ? activeConnection(settingsQuery.data)
      : null,
  };

  const tabKeys = TABS.map((x) => x.key);

  return (
    <NavStackContext.Provider value={{ pushBack, popBack, stackDepth: backStack.length }}>
      <div className="flex h-full flex-col bg-canvas text-fg">
                {/* 顶部栏：连接状态 + 刷新（安全区避让；移动端唯一全局栏） */}
        <header
          className="flex shrink-0 items-center gap-2 bg-canvas px-4 pt-2 pb-1"
          style={{ paddingTop: "calc(8px + var(--safe-top, 0px))" }}
        >
          <ConnectionChip
            onOpen={() => setConnOpen(true)}
            connName={
              activeConn.data
                ? displayConnName(activeConn.data.name)
                : t("mobile.noConnection")
            }
            kind={activeConn.data?.kind as ConnectionKind | undefined}
            connStatus={activeConn.data ? "running" : "exited"}
          />
          <div className="flex-1" />
          <button
            type="button"
            onClick={onRefresh}
            className="mobile-pressable flex h-11 w-11 items-center justify-center rounded-full text-fg2 active:bg-hover"
            aria-label={t("app.retryConnect")}
          >
            {refreshing ? <Spinner className="h-[18px] w-[18px]" /> : <RefreshCw size={20} strokeWidth={1.8} />}
          </button>
        </header>

        {/* 内容区 */}
        <main className="relative flex min-h-0 flex-1 flex-col overflow-hidden">{children}</main>

        {/* 底部导航：悬浮胶囊（不通栏、左右留边、圆角容器） */}
        <div className="shrink-0 px-3 pb-[max(8px,var(--safe-bottom,0px))] pt-1">
        <nav
          className="flex items-stretch rounded-[28px] bg-panel px-2 py-1.5 shadow-[0_4px_24px_rgba(0,0,0,0.22)]"
        >
          {TABS.map((tab) => (
            <NavTab
              key={tab.key}
              active={page === tab.key || (tab.key === "containers" && page === "containers")}
              icon={<tab.icon size={22} strokeWidth={page === tab.key ? 2.2 : 1.7} />}
              label={t(tab.labelKey)}
              onClick={() => {
                onPage(tab.key);
                setMoreOpen(false);
              }}
            />
          ))}
          <NavTab
            active={moreOpen || !tabKeys.includes(page)}
            icon={<MoreHorizontal size={22} strokeWidth={1.7} />}
            label={t("mobile.more")}
            onClick={() => setMoreOpen((v) => !v)}
          />
        </nav>
        </div>

        {/* 更多面板（底部上滑） */}
        {moreOpen && (
          <>
            <div
              className="absolute inset-0 z-[55] animate-fade bg-black/30"
              onClick={() => setMoreOpen(false)}
            />
            <div className="absolute inset-x-0 bottom-0 z-[60] animate-pop rounded-t-2xl border-t border-edge bg-panel pb-[max(12px,var(--safe-bottom,0px))] shadow-[var(--app-shadow)]">
              <div className="mx-auto mt-2 h-1 w-10 rounded-full bg-edge-strong" />
              <div className="py-2">
                {MORE_ITEMS.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => {
                      if (item.key === "settings") {
                        // 设置为弹窗：不切页（页面上下文保持，与桌面侧栏行为一致）
                        onOpenSettings();
                      } else {
                        onPage(item.key);
                      }
                      setMoreOpen(false);
                    }}
                    className={cn(
                      "flex w-full items-center gap-3 px-5 py-3.5 text-left text-[15px] active:bg-hover",
                      page === item.key ? "text-accent" : "text-fg",
                    )}
                  >
                    <item.icon size={20} strokeWidth={1.7} />
                    {t(item.labelKey)}
                    {page === item.key && <Check size={16} className="ml-auto text-accent" />}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => {
                    setConnOpen(true);
                    setMoreOpen(false);
                  }}
                  className="flex w-full items-center gap-3 px-5 py-3.5 text-left text-[15px] text-fg active:bg-hover"
                >
                  <Network size={20} strokeWidth={1.7} />
                  {t("mobile.switchConnection")}
                </button>
              </div>
            </div>
          </>
        )}

        {/* 连接切换面板 */}
        {connOpen && (
          <MobileConnectionSheet onClose={() => setConnOpen(false)} />
        )}
      </div>
    </NavStackContext.Provider>
  );
}

function NavTab({
  active,
  icon,
  label,
  onClick,
}: {
  active: boolean;
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "flex min-w-0 flex-1 flex-col items-center gap-0.5 rounded-2xl py-1.5 transition-colors",
        active ? "bg-accent/12 text-accent" : "text-fg3",
      )}
    >
      {icon}
      <span className="w-full truncate px-1 text-center text-[10px] leading-tight">{label}</span>
    </button>
  );
}

/** 顶部连接胶囊：当前连接名 + 状态点，点击展开连接切换 */
function ConnectionChip({
  connName,
  kind,
  connStatus,
  onOpen,
}: {
  connName: string;
  kind?: ConnectionKind;
  connStatus?: string;
  onOpen: () => void;
}) {
  const t = useT();
  const Icon = kind ? KIND_ICON[kind] : Boxes;
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex min-w-0 max-w-[60%] items-center gap-2 rounded-btn px-2 py-2 text-left active:bg-hover"
    >
      <span className="relative shrink-0">
        <Icon size={18} strokeWidth={1.8} className="text-fg2" />
        <StatusDot state={connStatus ?? "none"} className="absolute -right-0.5 -top-0.5" />
      </span>
      <span className="min-w-0">
        <span className="block truncate text-[13px] font-medium text-fg">{connName}</span>
        <span className="block truncate text-[10px] text-fg3">{t("mobile.connection")}</span>
      </span>
      <ChevronUp size={14} className="shrink-0 text-fg3" />
    </button>
  );
}

/** 连接切换底部面板：列出全部连接 + 管理入口（复用 settings 数据） */
function MobileConnectionSheet({ onClose }: { onClose: () => void }) {
  const t = useT();
  const { data: settings } = useSettings();
  const switchConn = useSwitchConnection();
  const active = settings ? activeConnection(settings) : null;

  return (
    <>
      <div className="absolute inset-0 z-[55] animate-fade bg-black/30" onClick={onClose} />
      <div className="absolute inset-x-0 bottom-0 z-[60] max-h-[70%] animate-pop overflow-y-auto rounded-t-2xl border-t border-edge bg-panel pb-[max(12px,var(--safe-bottom,0px))] shadow-[var(--app-shadow)]">
        <div className="mx-auto mt-2 h-1 w-10 rounded-full bg-edge-strong" />
        <div className="px-5 pb-1 pt-3 text-[13px] font-semibold text-fg2">
          {t("mobile.switchConnection")}
        </div>
        <div className="pb-2">
          {(settings?.connections ?? []).map((c) => (
            <button
              key={c.id}
              type="button"
              disabled={switchConn.isPending}
              onClick={() => {
                if (c.id !== active?.id) {
                  switchConn.mutate(c.id);
                onClose();
                } else {
                  onClose();
                }
              }}
              className="flex w-full items-center gap-3 px-5 py-3 text-left text-[15px] active:bg-hover"
            >
              {(() => {
                const Icon = KIND_ICON[c.kind as ConnectionKind] ?? Boxes;
                return <Icon size={18} strokeWidth={1.7} className="shrink-0 text-fg2" />;
              })()}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-fg">{c.name}</span>
                <span className="block truncate text-[11px] text-fg3">{c.host || c.kind}</span>
              </span>
              {c.id === active?.id && <Check size={16} className="shrink-0 text-accent" />}
            </button>
          ))}
          {(settings?.connections ?? []).length === 0 && (
            <div className="px-5 py-6 text-center text-[13px] text-fg3">
              {t("mobile.noConnection")}
              <p className="mt-1 text-[11px]">{t("mobile.remoteOnlyHint")}</p>
            </div>
          )}
        </div>
        <p className="px-5 pb-3 text-[11px] text-fg3">{t("mobile.remoteOnlyHint")}</p>
      </div>
    </>
  );
}
