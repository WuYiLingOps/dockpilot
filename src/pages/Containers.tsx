import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Boxes,
  Copy,
  LayoutGrid,
  LayoutList,
  Pause,
  Play,
  Plus,
  RotateCw,
  Square,
  Trash2,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { api } from "../lib/api";
import { useIsAndroid } from "../lib/platform";
import { isRunningLike } from "../lib/format";
import { useSettings } from "../lib/settings";
import type { ContainerDto, ContainerSpec } from "../types/docker";
import { actionPendingText, useContainerActions } from "../hooks/useContainerActions";
import { useContainerStats } from "../hooks/useContainerStats";
import { useViewMode } from "../hooks/useViewMode";
import { useT } from "../lib/i18n";
import { timeAgo } from "../lib/format";
import { CreateContainerModal } from "../components/containers/CreateContainerModal";
import { ContainerCard } from "../components/containers/ContainerCard";
import {
  Button,
  EmptyState,
  ErrorNote,
  HealthBadge,
  IconButton,
  Modal,
  PageHeader,
  PortChips,
  RefreshIcon,
  SearchInput,
  SegmentedControl,
  Select,
  Spinner,
  StatusDot,
  statusText,
} from "../components/ui";

const GRID =
  "grid grid-cols-[104px_minmax(170px,1.4fr)_minmax(130px,1fr)_minmax(140px,1fr)_104px_148px] items-center gap-x-3";

/** 卡片网格：窄窗口自动降列数（容器页卡片视图） */
const CARD_GRID = "grid gap-3 grid-cols-[repeat(auto-fill,minmax(300px,1fr))] mobile:grid-cols-[repeat(auto-fill,minmax(260px,1fr))] mobile:gap-2.5 mobile:p-3 mobile:pt-2";

/** 卡片/列表视图偏好 key（useViewMode 持久化，纯本地 UI 偏好） */
const VIEW_KEY = "dockpilot.containers.view";

export function Containers({
  onOpen,
  onOpenProject,
  search,
  onSearch,
}: {
  onOpen: (id: string) => void;
  onOpenProject: (project: string) => void;
  search: string;
  onSearch: (v: string) => void;
}) {
  const t = useT();
  const qc = useQueryClient();
  const [pendingDelete, setPendingDelete] = useState<ContainerDto | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [cloneSpec, setCloneSpec] = useState<ContainerSpec | null>(null);
  // 状态筛选：运行中 / 未运行 / 全部（默认）；会话级，切页重置（与镜像页来源筛选一致）
  const [stateFilter, setStateFilter] = useState<"all" | "running" | "stopped">("all");
  const { action } = useContainerActions();
  const { data: settings } = useSettings();
  const isAndroid = useIsAndroid();
  // 视图模式：设置默认值（随云同步）+ 页头切换写 localStorage 会话覆盖；
  // Android 无列表横向空间，默认卡片视图（用户手动切换后走会话覆盖）
  const { viewMode, switchViewMode } = useViewMode(
    VIEW_KEY,
    isAndroid ? "cards" : settings?.containers_default_view === "cards" ? "cards" : "list",
  );
  // 卡片指标：仅卡片视图轮询（列表视图不产生统计开销）
  const stats = useContainerStats(viewMode === "cards");

  const query = useQuery({
    queryKey: ["containers"],
    queryFn: () => api.listContainers(true),
    refetchInterval: (settings?.containers_refresh_secs ?? 10) * 1000,
  });

  // 运行中/重启中/暂停中的容器 daemon 要求先停止才能删除，需带 force
  const needsForce = (c: ContainerDto) =>
    c.state === "running" || c.state === "restarting" || c.state === "paused";

  const deleteForce = useMutation({
    mutationFn: (c: ContainerDto) => api.containerAction(c.id, "remove", needsForce(c)),
    onSuccess: () => {
      toast.success(t("containers.removed"));
      setPendingDelete(null);
      void qc.invalidateQueries({ queryKey: ["containers"] });
      void qc.invalidateQueries({ queryKey: ["dockerInfo"] });
    },
    onError: (e) => toast.error(t("containers.removeFailed", { err: String(e) })),
  });

  /** 克隆容器：inspect 反解析为创建规格回填表单（compose 标签已被后端剔除） */
  const clone = async (c: ContainerDto) => {
    try {
      const spec = await api.containerSpec(c.id);
      // 换名避免与原容器冲突；原名为空（daemon 自动生成）时也留空
      spec.name = c.name ? `${c.name}-clone` : null;
      if (c.state === "running" || c.state === "restarting") {
        // 原容器在跑：克隆体的同名端口 / 数据卷几乎必然冲突（如数据库的
        // 数据目录锁），继承 always/unless-stopped 策略会陷入无限重启循环，
        // 因此重置为不重启，由用户确认配置后再手动启动
        spec.restart_policy = "no";
        toast.info(
          t("containers.cloneWarn"),
          { duration: 8000 },
        );
      }
      setCloneSpec(spec);
      setCreateOpen(true);
    } catch (e) {
      toast.error(t("containers.readSpecFailed", { err: String(e) }));
    }
  };

  const list = query.data ?? [];
  // 计数基于未过滤全集（与镜像页来源筛选的「全部（n）」口径一致），
  // 切到某个筛选键后数量仍反映全部容器分布
  const runningCount = list.filter((c) => isRunningLike(c.state)).length;
  const stoppedCount = list.length - runningCount;
  const keyword = search.trim().toLowerCase();
  const filtered = list.filter((c) => {
    if (stateFilter === "running" && !isRunningLike(c.state)) return false;
    if (stateFilter === "stopped" && isRunningLike(c.state)) return false;
    if (!keyword) return true;
    return (
      c.name.toLowerCase().includes(keyword) ||
      c.image.toLowerCase().includes(keyword) ||
      c.id.toLowerCase().includes(keyword)
    );
  });

  return (
    <>
      <PageHeader title={t("nav.containers")} desc={t("containers.pageDesc", { n: list.length })}>
        {/* 统一工具栏结构（移动端与桌面同构）：左过滤区（搜索+筛选）自动留白推右操作区
            （主操作+刷新最右）。移动端窄屏：过滤区收缩，操作区保持完整靠右 */}
        <div className="flex max-w-full flex-wrap items-center gap-2">
          <div className="order-1 flex min-w-0 shrink grow items-center gap-2 basis-[150px] mobile:order-1">
            <div className="min-w-[120px] flex-1">
              <SearchInput
                value={search}
                onChange={onSearch}
                placeholder={t("search.containers")}
                className="w-full"
              />
            </div>
            <Select
              value={stateFilter}
              onChange={(e) => setStateFilter(e.target.value as typeof stateFilter)}
              className="w-40 shrink-0 mobile:w-[108px] mobile:shrink"
              title={t("containers.filterTitle")}
            >
              <option value="running">{t("containers.filterRunning", { n: runningCount })}</option>
              <option value="stopped">{t("containers.filterStopped", { n: stoppedCount })}</option>
              <option value="all">{t("containers.filterAll", { n: list.length })}</option>
            </Select>
          </div>
          <div className="order-2 flex flex-1 items-center justify-end gap-2 sm:flex-none sm:ml-auto">
            {/* 列表/卡片视图切换：仅桌面端（Android 恒为卡片视图，无切换入口） */}
            {!isAndroid && (
              <SegmentedControl
                options={[
                  {
                    key: "list",
                    label: t("containers.viewList"),
                    icon: <LayoutList size={15} strokeWidth={1.8} />,
                  },
                  {
                    key: "cards",
                    label: t("containers.viewCards"),
                    icon: <LayoutGrid size={15} strokeWidth={1.8} />,
                  },
                ]}
                value={viewMode}
                onChange={switchViewMode}
              />
            )}
            <Button
              variant="primary"
              onClick={() => {
                setCloneSpec(null);
                setCreateOpen(true);
              }}
              className="mobile:h-11 mobile:w-full mobile:justify-center mobile:whitespace-nowrap mobile:px-4 mobile:text-[15px]"
            >
              <Plus size={15} />
              {t("containers.createAction")}
            </Button>
{!isAndroid && (
            <IconButton
              title={t("common.refresh")}
              onClick={() => void query.refetch()}
              className="h-8 w-8 mobile:h-11 mobile:w-11"
            >
              <RefreshIcon spinning={query.isFetching} size={15} />
            </IconButton>
          )}
          </div>
        </div>
</PageHeader>

      {query.isLoading ? (
        <div className="flex flex-1 items-center justify-center">
          <Spinner className="h-6 w-6" />
        </div>
      ) : query.isError ? (
        <ErrorNote message={String(query.error)} onRetry={() => void query.refetch()} />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={<Boxes size={40} strokeWidth={1.5} />}
          title={
            // 三种空态：关键字无匹配 / 筛选下无容器 / 真的没有容器
            keyword
              ? t("containers.emptySearch")
              : stateFilter === "running"
                ? t("containers.emptyFilteredRunning")
                : stateFilter === "stopped"
                  ? t("containers.emptyFilteredStopped")
                  : t("containers.empty")
          }
          desc={
            keyword
              ? t("inspect.noMatchHint")
              : stateFilter === "all"
                ? t("containers.emptyHint")
                : undefined
          }
        />
      ) : viewMode === "cards" ? (
        <div className="flex-1 overflow-auto p-4 pt-2">
          <div className={CARD_GRID}>
            {filtered.map((c) => (
              <ContainerCard
                key={c.id}
                c={c}
                stats={stats.get(c.id)}
                isPending={action.isPending && action.variables?.id === c.id}
                pendingAct={action.variables?.act}
                onOpen={() => onOpen(c.id)}
                onOpenProject={() => c.compose_project && onOpenProject(c.compose_project)}
                onAction={(act) => action.mutate({ id: c.id, act })}
                onClone={() => void clone(c)}
                onDelete={() => setPendingDelete(c)}
              />
            ))}
          </div>
        </div>
      ) : (
        <div className="flex-1 overflow-auto p-4 pt-2 mobile:p-3 mobile:pt-2">
          <div className="overflow-hidden rounded-card border border-edge bg-panel shadow-[var(--app-shadow)] mobile:rounded-none mobile:border-x-0">
            <div
              className={`${GRID} h-8 border-b border-edge bg-panel2/60 px-4 text-[11px] font-medium text-fg3 mobile:hidden`}
            >
              <div>{t("containers.thState")}</div>
              <div>{t("containers.thName")}</div>
              <div>{t("nav.images")}</div>
              <div>{t("containers.thPorts")}</div>
              <div>{t("containers.thCreated")}</div>
              <div />
            </div>
            {filtered.map((c) => {
              // 该行的生命周期操作进行中：状态列与对应按钮给即时反馈
              const isRowPending =
                action.isPending && action.variables?.id === c.id;
              const spinIcon = (act: string, icon: ReactNode) =>
                isRowPending && action.variables?.act === act ? (
                  <Spinner className="h-3.5 w-3.5" />
                ) : (
                  icon
                );
              return (
              <div
                key={c.id}
                onClick={() => onOpen(c.id)}
                className={`${GRID} group cursor-pointer border-b border-edge/60 px-4 py-2.5 transition-colors last:border-0 hover:bg-hover mobile:block mobile:px-3.5 mobile:py-3 mobile:active:bg-hover`}
              >
                <div title={c.status}>
                  <div className="flex items-center gap-1.5 text-[12px] text-fg2">
                    {isRowPending ? (
                      <>
                        <Spinner
                          className="h-3 w-3"
                          color="border-warn/60"
                        />
                        <span className="text-warn">
                          {actionPendingText(action.variables?.act ?? "")}
                        </span>
                      </>
                    ) : (
                      <>
                        <StatusDot state={c.state} />
                        {statusText(c.state)}
                      </>
                    )}
                  </div>
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate font-medium text-fg">{c.name}</span>
                    {c.health && <HealthBadge health={c.health} />}
                    {c.compose_project && (
                      <button
                        type="button"
                        title={t("containers.composeTitle", { name: c.compose_project })}
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenProject(c.compose_project!);
                        }}
                        className="shrink-0 cursor-pointer rounded-full bg-accent/10 px-2 py-0.5 text-[10.5px] font-medium leading-4 text-accent transition-colors hover:bg-accent/20"
                      >
                        {c.compose_project}
                      </button>
                    )}
                  </div>
                  <div className="truncate font-mono text-[11px] text-fg3">
                    {c.id.slice(0, 12)}
                  </div>
                </div>
                <div className="min-w-0 mobile:hidden">
                  <div className="truncate font-mono text-[12px] text-fg2" title={c.image}>
                    {c.image}
                  </div>
                </div>
                <div className="mobile:hidden"><PortChips ports={c.ports} /></div>
                <div className="text-[12px] text-fg3 mobile:hidden">{timeAgo(c.created)}</div>
                {/* 移动端次行：镜像摘要 + 创建时间（桌面隐藏） */}
                <div className="hidden mobile:mt-1.5 mobile:flex mobile:min-w-0 mobile:items-center mobile:gap-2">
                  <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-fg3" title={c.image}>
                    {c.image}
                  </span>
                  <span className="shrink-0 text-[11px] text-fg3">{timeAgo(c.created)}</span>
                </div>
                <div
                  className={`flex items-center justify-end gap-0.5 transition-opacity duration-150 ${isRowPending ? "opacity-100" : "opacity-0 group-hover:opacity-100 mobile:opacity-100"}`}
                  onClick={(e) => e.stopPropagation()}
                  data-no-drag
                >
                  {(c.state === "exited" || c.state === "created" || c.state === "dead") && (
                    <IconButton
                      title={t("containers.actStart")}
                      disabled={action.isPending}
                      onClick={() => action.mutate({ id: c.id, act: "start" })}
                    >
                      {spinIcon("start", <Play size={14} />)}
                    </IconButton>
                  )}
                  {c.state === "running" && (
                    <>
                      <IconButton
                        title={t("containers.actStop")}
                        disabled={action.isPending}
                        onClick={() => action.mutate({ id: c.id, act: "stop" })}
                      >
                        {spinIcon("stop", <Square size={14} />)}
                      </IconButton>
                      <IconButton
                        title={t("containers.actRestart")}
                        disabled={action.isPending}
                        onClick={() => action.mutate({ id: c.id, act: "restart" })}
                      >
                        {spinIcon("restart", <RotateCw size={14} />)}
                      </IconButton>
                      <IconButton
                        title={t("containers.actPause")}
                        disabled={action.isPending}
                        onClick={() => action.mutate({ id: c.id, act: "pause" })}
                      >
                        {spinIcon("pause", <Pause size={14} />)}
                      </IconButton>
                    </>
                  )}
                  {c.state === "restarting" && (
                    <IconButton
                      title={t("containers.stopFromRestartLoop")}
                      disabled={action.isPending}
                      onClick={() => action.mutate({ id: c.id, act: "stop" })}
                    >
                      {spinIcon("stop", <Square size={14} />)}
                    </IconButton>
                  )}
                  {c.state === "paused" && (
                    <IconButton
                      title={t("containers.actUnpause")}
                      disabled={action.isPending}
                      onClick={() => action.mutate({ id: c.id, act: "unpause" })}
                    >
                      {spinIcon("unpause", <Play size={14} />)}
                    </IconButton>
                  )}
                  <IconButton title={t("containers.cloneTitle")} onClick={() => void clone(c)}>
                    <Copy size={14} />
                  </IconButton>
                  <IconButton
                    title={t("containers.actRemove")}
                    disabled={deleteForce.isPending}
                    className="hover:bg-err/10 hover:text-err"
                    onClick={() => setPendingDelete(c)}
                  >
                    <Trash2 size={14} />
                  </IconButton>
                </div>
              </div>
              );
            })}
          </div>
        </div>
      )}

      <CreateContainerModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        initialSpec={cloneSpec}
      />

      <Modal
        open={pendingDelete !== null}
        title={t("containers.deleteConfirmTitle")}
        onClose={() => setPendingDelete(null)}
        footer={
          <>
            <Button variant="outline" onClick={() => setPendingDelete(null)}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="danger"
              disabled={deleteForce.isPending}
              onClick={() => pendingDelete && deleteForce.mutate(pendingDelete)}
            >
              {deleteForce.isPending ? t("containers.deleting") : t("containers.confirmDelete")}
            </Button>
          </>
        }
      >
        <p>
          {t("containers.deleteConfirmBefore")}
          <span className="font-mono text-fg">{pendingDelete?.name}</span>
          {t("containers.deleteConfirmAfter")}
        </p>
        {(pendingDelete?.state === "running" ||
          pendingDelete?.state === "restarting" ||
          pendingDelete?.state === "paused") && (
          <p className="mt-2 text-[12px] text-warn">
            {t("containers.deleteForceWarn", {
              state: pendingDelete.state === "restarting" ? t("containers.restartLoopState") : t("containers.notStopped"),
            })}
          </p>
        )}
      </Modal>
    </>
  );
}
