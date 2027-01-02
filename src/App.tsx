import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Container, FlaskConical, Settings as SettingsIcon, TriangleAlert } from "lucide-react";
import { Sidebar, type PageKey } from "./components/Sidebar";
import { MobileShell } from "./components/MobileShell";
import { BackStackProvider, useBackHandler } from "./components/backStack";
import { WindowControls } from "./components/TitleBar";
import { AppLogViewer } from "./components/AppLogViewer";
import { ClosePromptDialog } from "./components/ClosePromptDialog";
import { Button, RefreshIcon } from "./components/ui";
import { SyncBanners } from "./components/settings/SyncBanners";
import { Overview } from "./pages/Overview";
import { Containers } from "./pages/Containers";
import { ContainerDetail } from "./pages/ContainerDetail";
import { Images } from "./pages/images";
import { Compose } from "./pages/Compose";
import { ComposeDetail } from "./pages/ComposeDetail";
import { Storage, type StorageTab } from "./pages/storage";
import { Cleanup } from "./pages/Cleanup";
import { ConnectionDialog } from "./components/settings/ConnectionDialog";
import {
  SettingsDialog,
  type SettingsCategory,
} from "./components/settings/SettingsDialog";
import { api, isDemoMode } from "./lib/api";
import { onOpenAppLogViewer } from "./lib/applog";
import { useIsAndroid, useIsWindows } from "./lib/platform";
import {
  activeConnection,
  useSettings,
  useSettingsLangSync,
  useSettingsThemeSync,
} from "./lib/settings";
import { useT } from "./lib/i18n";
import { useCloudSync } from "./hooks/useCloudSync";
import { useAppUpdate } from "./hooks/useAppUpdate";
import type { LastCrashInfo } from "./types/diagnostics";

/** Docker 引擎不可达时的引导页（覆盖内容区，侧栏保持可见） */
function DisconnectedOverlay({
  message,
  onRetry,
  retrying,
  onManage,
  windows,
}: {
  message: string;
  onRetry: () => void;
  retrying: boolean;
  onManage: () => void;
  windows: boolean;
}) {
  const t = useT();
  return (
    <div className="absolute inset-0 z-40 flex flex-col items-center justify-center gap-2 bg-canvas p-8 text-center">
      <div className="mb-3 flex h-16 w-16 items-center justify-center rounded-2xl bg-panel text-fg3 shadow-[var(--app-shadow)]">
        <Container size={30} strokeWidth={1.5} />
      </div>
      <div className="text-[15px] font-semibold text-fg">{t("app.disconnectedTitle")}</div>
      <p className="max-w-md break-all text-[12px] text-fg3">{message}</p>
      {windows ? (
        <p className="max-w-md text-[12px] text-fg3">{t("app.windowsHint")}</p>
      ) : (
        <p className="max-w-md text-[12px] text-fg3">
          {t("app.linuxHintBefore")}
          <span className="mx-1 font-mono text-fg2">sudo usermod -aG docker $USER</span>
          {t("app.linuxHintAfter")}
        </p>
      )}
      <div className="mt-3 flex gap-2">
        <Button variant="primary" onClick={onRetry} disabled={retrying}>
          <RefreshIcon spinning={retrying} size={14} />
          {t("app.retryConnect")}
        </Button>
        <Button variant="outline" onClick={onManage}>
          <SettingsIcon size={14} />
          {t("app.connectionSettings")}
        </Button>
      </div>
    </div>
  );
}

/** 上次异常退出横幅（诊断数据由后端启动时检测，正常退出/首次运行为 null 不显示） */function CrashBanner({
  info,
  onOpenLogs,
  onDismiss,
}: {
  info: LastCrashInfo;
  onOpenLogs: () => void;
  onDismiss: () => void;
}) {
  const when = info.timestamp ? new Date(info.timestamp).toLocaleString() : "";
  const t = useT();
  const text =
    info.kind === "panic"
      ? t("app.crashPanic", {
          location: info.location ?? t("app.crashUnknownLocation"),
          message: info.message ?? t("app.crashUnknownMessage"),
        })
      : t("app.crashUnclean");
  return (
    <div
      className="flex shrink-0 items-center gap-2 border-b border-edge bg-warn/10 px-4 py-1.5 text-[12px] text-fg2"
      data-no-drag
    >
      <TriangleAlert size={14} className="shrink-0 text-warn" />
      <span className="min-w-0 flex-1 truncate" title={text}>
        {when && <span className="text-fg3">{when}　</span>}
        {text}
      </span>
      <button
        type="button"
        onClick={onOpenLogs}
        className="shrink-0 cursor-pointer rounded-btn px-1.5 py-0.5 text-[12px] text-fg2 transition-colors hover:bg-hover hover:text-fg"
      >
        {t("app.viewLogs")}
      </button>
      <button
        type="button"
        onClick={onDismiss}
        className="shrink-0 cursor-pointer rounded-btn px-1.5 py-0.5 text-[12px] text-fg3 transition-colors hover:bg-hover hover:text-fg"
      >
        {t("app.dismiss")}
      </button>
    </div>
  );
}

/** 示例数据横幅：引擎不可用（Android 无连接 / Windows local）时列表页仍有
 *  示例内容可看，顶部提示当前数据为演示用，避免误认为真实引擎 */
function DemoDataBanner() {
  const t = useT();
  return (
    <div
      className="flex shrink-0 items-center gap-2 border-b border-edge bg-accent/10 px-4 py-1.5 text-[12px] text-accent"
      data-no-drag
    >
      <FlaskConical size={14} className="shrink-0" />
      <span className="min-w-0 flex-1 truncate">{t("app.demoDataBanner")}</span>
    </div>
  );
}

/** 详情页返回键接入（Android）：详情页/编排详情打开时注册返回 handler，
 *  返回键回列表页而非退出应用。独立小组件以条件化使用 hook */
function DetailBackHandler({
  active,
  onBack,
}: {
  active: boolean;
  onBack: () => void;
}) {
  useBackHandler(onBack, active);
  return null;
}

export default function App() {
  const [page, setPage] = useState<PageKey>("overview");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedProject, setSelectedProject] = useState<string | null>(null);
  const [storageTab, setStorageTab] = useState<StorageTab>("volumes");
  const [search, setSearch] = useState("");
  const [logViewerOpen, setLogViewerOpen] = useState(false);
  const [crashDismissed, setCrashDismissed] = useState(false);
  // 设置弹窗：可携带分类直达（同步横幅 → 同步与云）
  const [settingsDlg, setSettingsDlg] = useState<{
    open: boolean;
    category?: SettingsCategory;
  }>({ open: false });
  const openSettings = (category?: SettingsCategory) =>
    setSettingsDlg({ open: true, category });
  // 连接管理弹窗：侧栏底部「管理连接…」与断连引导唤起
  const [connDlgOpen, setConnDlgOpen] = useState(false);
  const qc = useQueryClient();
  const isWindows = useIsWindows();
  const isAndroid = useIsAndroid();

  useSettingsThemeSync();
  // 界面语言同步（内存 + 首帧缓存 + 后端上报），与主题同步并列
  useSettingsLangSync();
  const { data: settings } = useSettings();
  // 云同步自动化：启动远端检查、设置变更去抖上传、窗口可见时检查
  useCloudSync();
  // 更新检查自动化：启动静默检查，结果在设置「关于 → 软件更新」展示
  useAppUpdate();

  // 使用日志查看器：横幅与设置页「故障诊断」经信号打开
  useEffect(() => onOpenAppLogViewer(() => setLogViewerOpen(true)), []);

  // 上次异常退出（后端启动时检测并缓存；稳定数据，查询一次即可）
  const lastCrash = useQuery({
    queryKey: ["lastCrash"],
    queryFn: api.getLastCrash,
    staleTime: Infinity,
    retry: false,
  });

  // 带可选子 Tab 的导航：Overview 的统计卡片跳到「存储和网络」对应 Tab；
  // 跳到容器页时可携带容器 id 直达详情，未携带则落在容器列表
  const navigate = (p: PageKey, tab?: string, id?: string) => {
    setPage(p);
    if (p === "storage" && (tab === "volumes" || tab === "networks" || tab === "usage")) {
      setStorageTab(tab);
    }
    if (p === "containers") {
      setSelectedId(id ?? null);
    }
  };

  useEffect(
    () =>
      api.subscribeEvents((ev) => {
        if (ev.kind === "container") {
          void qc.invalidateQueries({ queryKey: ["containers"] });
          void qc.invalidateQueries({ queryKey: ["dockerInfo"] });
          void qc.invalidateQueries({ queryKey: ["composeProjects"] });
          // 容器增删会改变镜像的引用数，镜像列表随之失效
          void qc.invalidateQueries({ queryKey: ["images"] });
        }
        if (ev.kind === "image") {
          void qc.invalidateQueries({ queryKey: ["images"] });
          void qc.invalidateQueries({ queryKey: ["dockerInfo"] });
        }
        if (ev.kind === "volume") {
          void qc.invalidateQueries({ queryKey: ["volumes"] });
        }
        if (ev.kind === "network") {
          void qc.invalidateQueries({ queryKey: ["networks"] });
        }
        if (ev.kind === "volume" || ev.kind === "image") {
          void qc.invalidateQueries({ queryKey: ["diskUsage"] });
          void qc.invalidateQueries({ queryKey: ["systemDf"] });
        }
      }),
    [qc],
  );

  // 示例数据模式（Android 无连接 / Windows local）跟随 dockerInfo 查询刷新，
  // 判定带 10s TTL，配置连接后自动回到真实数据
  const [demoOn, setDemoOn] = useState(isDemoMode());
  useEffect(() => {
    const timer = setInterval(() => setDemoOn(isDemoMode()), 3000);
    return () => clearInterval(timer);
  }, []);

  const info = useQuery({
    queryKey: ["dockerInfo"],
    queryFn: api.dockerInfo,
    retry: false,
    refetchInterval: 15000,
  });

  // 页面内容（桌面与移动共享）：断连横幅/引导层只在桌面布局内叠放（移动端
  // 由 MobileShell 的全屏内容区承接，main 内元素定位一致）
  const pageContent = selectedId && (page === "containers" || page === "compose") ? (
    <ContainerDetail id={selectedId} onBack={() => setSelectedId(null)} />
  ) : page === "overview" ? (
    <Overview onNavigate={navigate} />
  ) : page === "containers" ? (
    <Containers
      onOpen={setSelectedId}
      onOpenProject={(name) => {
        setPage("compose");
        setSelectedId(null);
        setSelectedProject(name);
      }}
      search={search}
      onSearch={setSearch}
    />
  ) : page === "images" ? (
    <Images
      search={search}
      onSearch={setSearch}
      onOpenContainer={(id) => {
        setSelectedId(id);
        setPage("containers");
      }}
    />
  ) : page === "compose" && selectedProject ? (
    <ComposeDetail
      project={selectedProject}
      onBack={() => setSelectedProject(null)}
      onOpenContainer={setSelectedId}
    />
  ) : page === "compose" ? (
    <Compose
      onOpen={setSelectedProject}
      search={search}
      onSearch={setSearch}
      onOpenContainer={(id) => {
        setSelectedId(id);
        setPage("containers");
      }}
    />
  ) : page === "storage" ? (
    <Storage
      tab={storageTab}
      onTab={setStorageTab}
      onOpenCleanup={() => setPage("cleanup")}
    />
  ) : page === "cleanup" ? (
    <Cleanup />
  ) : (
    // page 不会为 "settings"（设置已改为弹窗），此处兜底渲染概览
    <Overview onNavigate={navigate} />
  );

  // Android：MobileShell 承载全部页面（顶部栏 + 底部导航 + 更多面板），
  // 无 Sidebar/WindowControls/关闭询问弹窗（无窗口关闭语义）
  if (isAndroid) {
    return (
      <div className="relative h-full bg-canvas text-fg">
        {/* 返回栈根部：包住 Shell 与兄弟弹窗（Settings/Connection），
            否则弹窗在 Provider 外拿到空实现，返回键误判栈空直接退出 */}
        <BackStackProvider>
        <MobileShell
          page={page}
          onPage={(p) => {
            setPage(p);
            setSelectedId(null);
            setSelectedProject(null);
          }}
          onOpenSettings={() => openSettings()}
          onManageConnections={() => setConnDlgOpen(true)}
        >
          {pageContent}
          {/* 详情页（容器/编排）打开时返回键回列表 */}
          <DetailBackHandler
            active={!!(selectedId || (page === "compose" && selectedProject))}
            onBack={() => {
              if (page === "compose" && selectedProject) setSelectedProject(null);
              else setSelectedId(null);
            }}
          />
          {demoOn && <DemoDataBanner />}
          {!demoOn && info.isError && (
            <DisconnectedOverlay
              message={String(info.error)}
              retrying={info.isFetching}
              windows={false}
              onRetry={() => {
                // Android 无 local 兜底：无连接设置时「重试」即引导去连接管理
                const first = settings?.connections[0];
                if (!first) {
                  setConnDlgOpen(true);
                  return;
                }
                void api
                  .switchConnection(first.id)
                  .catch(() => {})
                  .finally(() => void info.refetch());
              }}
              onManage={() => setConnDlgOpen(true)}
            />
          )}
          <SyncBanners onManage={() => openSettings("sync")} />
          <AppLogViewer open={logViewerOpen} onClose={() => setLogViewerOpen(false)} />
        </MobileShell>
        <ConnectionDialog open={connDlgOpen} onClose={() => setConnDlgOpen(false)} />
        <SettingsDialog
          open={settingsDlg.open}
          initialCategory={settingsDlg.category}
          onClose={() => setSettingsDlg({ open: false })}
        />
        </BackStackProvider>
      </div>
    );
  }

  return (
    <div className="relative flex h-full bg-canvas text-fg">
      <WindowControls />
      <Sidebar
        // 弹窗打开期间让侧栏「设置」项保持高亮
        page={settingsDlg.open ? "settings" : page}
        onChange={(p) => {
          // 设置不走页面：唤起弹窗，页面上下文保持不变
          if (p === "settings") {
            openSettings();
            return;
          }
          setPage(p);
          setSelectedId(null);
          setSelectedProject(null);
          if (p === "storage") setStorageTab("volumes");
        }}
        onOpenConnections={() => setConnDlgOpen(true)}
      />
      <main className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
        {pageContent}
        {lastCrash.data && !crashDismissed && (
          <CrashBanner
            info={lastCrash.data}
            onOpenLogs={() => setLogViewerOpen(true)}
            onDismiss={() => setCrashDismissed(true)}
          />
        )}
        {demoOn && <DemoDataBanner />}
        {!demoOn && info.isError && (
          <DisconnectedOverlay
            message={String(info.error)}
            retrying={info.isFetching}
            windows={isWindows}
            onRetry={() => {
              // 对远程连接需要重建（重启隧道/替换句柄），本地连接幂等重试；
              // 无连接配置时（Windows/Android 未配置远程连接）仅重试查询
              const active = activeConnection(settings);
              if (!active) {
                void info.refetch();
                return;
              }
              void api
                .switchConnection(active.id)
                .catch(() => {})
                .finally(() => void info.refetch());
            }}
            onManage={() => setConnDlgOpen(true)}
          />
        )}
        <SyncBanners onManage={() => openSettings("sync")} />
        <AppLogViewer open={logViewerOpen} onClose={() => setLogViewerOpen(false)} />
      </main>
      <ClosePromptDialog />
      <ConnectionDialog open={connDlgOpen} onClose={() => setConnDlgOpen(false)} />
      <SettingsDialog
        open={settingsDlg.open}
        initialCategory={settingsDlg.category}
        onClose={() => setSettingsDlg({ open: false })}
      />
    </div>
  );
}
