import {
  Copy,
  Layers,
  Pause,
  Play,
  RotateCw,
  Square,
  Trash2,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import {
  HealthBadge,
  IconButton,
  PortChips,
  Spinner,
  StateBadge,
  cn,
  statusColor,
} from "../ui";
import {
  MobileActionSheet,
  MobileCardMenuButton,
  type MobileActionItem,
} from "../MobileActionSheet";
import { formatBytes, shortId, timeAgo } from "../../lib/format";
import { actionPendingText } from "../../hooks/useContainerActions";
import type { ContainerStats } from "../../hooks/useContainerStats";
import { useT } from "../../lib/i18n";
import { useIsAndroid } from "../../lib/platform";
import type { ContainerDto } from "../../types/docker";

/** 菜单 subtitle 的状态文案（复用 StateBadge 的文案映射） */
function statusTextMobile(state: string, t: ReturnType<typeof useT>): string {
  return t(`state.${state}` as Parameters<typeof t>[0]) || state;
}

/** 指标条填充色：默认 accent，≥80% 转警告，≥90% 转错误 */
function meterTone(percent: number): string {
  if (percent >= 90) return "bg-err";
  if (percent >= 80) return "bg-warn";
  return "bg-accent";
}

/** 指标行：标签 + 进度轨道 + 数值（markup 仿 Overview 用量条）；pending 时轨道为空、数值显示 … */
function MeterRow({
  label,
  value,
  percent,
  title,
  pending = false,
}: {
  label: string;
  value: string;
  percent: number;
  title?: string;
  pending?: boolean;
}) {
  return (
    <div className="flex items-center gap-2" title={title}>
      <span className="w-8 shrink-0 text-[11px] text-fg3">{label}</span>
      <div className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-panel2">
        {!pending && percent > 0 && (
          <div
            className={cn("h-full rounded-full transition-[width] duration-500", meterTone(percent))}
            style={{ width: `${Math.min(Math.max(percent, 0), 100)}%` }}
          />
        )}
      </div>
      <span className="w-12 shrink-0 text-right text-[11px] tabular-nums text-fg2">{value}</span>
    </div>
  );
}

export function ContainerCard({
  c,
  stats,
  isPending,
  pendingAct,
  onOpen,
  onOpenProject,
  onAction,
  onClone,
  onDelete,
}: {
  c: ContainerDto;
  /** 差分后的展示数据；无（首采样前 / 已停止）时隐藏指标区 */
  stats?: ContainerStats;
  /** 该容器有生命周期操作正在进行（与表格行的行内反馈同源） */
  isPending: boolean;
  pendingAct?: string;
  onOpen: () => void;
  onOpenProject: () => void;
  onAction: (act: string) => void;
  onClone: () => void;
  onDelete: () => void;
}) {
  const t = useT();
  const isAndroid = useIsAndroid();
  const [menuOpen, setMenuOpen] = useState(false);

  const spinIcon = (act: string, icon: ReactNode) =>
    isPending && pendingAct === act ? <Spinner className="h-3.5 w-3.5" /> : icon;

  const running = c.state === "running";

  // 移动端 `⋯` 菜单项：主操作（启停）留按钮，次操作收进菜单
  const menuItems: MobileActionItem[] = [];
  if (running) {
    menuItems.push(
      {
        key: "restart",
        label: t("containers.actRestart"),
        icon: RotateCw,
        onSelect: () => onAction("restart"),
      },
      {
        key: "pause",
        label: t("containers.actPause"),
        icon: Pause,
        onSelect: () => onAction("pause"),
      },
    );
  }
  if (c.state === "paused") {
    menuItems.push({
      key: "unpause",
      label: t("containers.actUnpause"),
      icon: Play,
      onSelect: () => onAction("unpause"),
    });
  }
  if (c.state === "restarting") {
    menuItems.push({
      key: "stop",
      label: t("containers.stopFromRestartLoop"),
      icon: Square,
      onSelect: () => onAction("stop"),
    });
  }
  menuItems.push(
    {
      key: "clone",
      label: t("containers.cloneTitle"),
      icon: Copy,
      onSelect: onClone,
    },
    {
      key: "remove",
      label: t("containers.actRemove"),
      icon: Trash2,
      danger: true,
      onSelect: onDelete,
    },
  );

  // 移动端主操作：运行中=停止，暂停=恢复，停止类=启动
  const primaryAct = running
    ? "stop"
    : c.state === "paused"
      ? "unpause"
      : c.state === "exited" || c.state === "created" || c.state === "dead"
        ? "start"
        : null;

  // ---------- 移动端卡片 ----------
  if (isAndroid) {
    return (
      <>
        <div
          onClick={onOpen}
          className={cn(
            "mobile-pressable group relative flex cursor-pointer flex-col overflow-hidden rounded-card bg-panel",
            isPending && "border-warn/40",
          )}
        >
          {/* 左缘状态色条 */}
          <span
            aria-hidden
            className={cn("absolute inset-y-0 left-0 w-1.5", statusColor(c.state))}
          />

          {/* 头部：名称大字 + ⋯ 菜单 */}
          <div className="flex min-w-0 items-start gap-2 pl-4 pr-1.5 pt-3.5">
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-2">
                <span className="truncate text-[17px] font-bold leading-tight text-fg" title={c.name}>
                  {c.name}
                </span>
                {c.health && <HealthBadge health={c.health} />}
              </div>
              <div className="mt-1 flex min-w-0 items-center gap-2">
                {isPending ? (
                  <>
                    <Spinner className="h-3 w-3 shrink-0" color="border-warn/60" />
                    <span className="shrink-0 text-[13px] text-warn">
                      {actionPendingText(pendingAct ?? "")}
                    </span>
                  </>
                ) : (
                  <StateBadge state={c.state} />
                )}
                {c.compose_project && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenProject();
                    }}
                    className="shrink-0 rounded-full bg-accent/10 px-2 py-0.5 text-[11px] font-medium leading-4 text-accent"
                  >
                    <Layers size={10} className="mr-0.5 inline" />
                    {c.compose_project}
                  </button>
                )}
              </div>
            </div>
            <MobileCardMenuButton onClick={() => setMenuOpen(true)} />
          </div>

          {/* 镜像 + 端口 */}
          <div className="mt-2 min-w-0 pl-4 pr-4">
            <div className="truncate font-mono text-[12px] text-fg3" title={c.image}>
              {c.image}
            </div>
            <div className="mt-1.5">
              <PortChips ports={c.ports} />
            </div>
          </div>

          {/* 资源指标：字阶加大、轨道加粗 */}
          {running && stats && (
            <div className="mt-3 space-y-2 pl-4 pr-4">
              <MeterRow
                label="CPU"
                value={stats.cpuPercent === null ? "…" : `${stats.cpuPercent.toFixed(0)}%`}
                percent={stats.cpuPercent ?? 0}
                pending={stats.cpuPercent === null}
              />
              <MeterRow
                label={t("overview.mem")}
                value={`${stats.memPercent.toFixed(0)}%`}
                percent={stats.memPercent}
                title={t("containers.cardMemTitle", {
                  used: formatBytes(stats.memUsage),
                  limit: formatBytes(stats.memLimit),
                })}
              />
              <div className="h-4 text-[12px] tabular-nums text-fg3">
                {stats.rxRate !== null && stats.txRate !== null
                  ? t("containers.cardNet", {
                      down: formatBytes(stats.rxRate),
                      up: formatBytes(stats.txRate),
                    })
                  : ""}
              </div>
            </div>
          )}

          {/* 底部：主操作明确按钮 + 次要信息 */}
          <div className="mt-3 flex items-center gap-2.5 px-4 pb-3.5">
            {primaryAct && !isPending && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onAction(primaryAct);
                }}
                className={cn(
                  "flex h-10 items-center gap-1.5 rounded-xl px-4 text-[14px] font-semibold active:opacity-80",
                  running ? "bg-panel2 text-fg" : "bg-accent text-on-accent",
                )}
              >
                {running ? <Square size={15} /> : <Play size={15} />}
                {running
                  ? t("containers.actStop")
                  : c.state === "paused"
                    ? t("containers.actUnpause")
                    : t("containers.actStart")}
              </button>
            )}
            <div className="min-w-0 flex-1 truncate text-right font-mono text-[11px] text-fg3">
              {shortId(c.id)} · {timeAgo(c.created)}
            </div>
          </div>
        </div>

        {/* ⋯ 操作菜单 */}
        <MobileActionSheet
          open={menuOpen}
          title={c.name}
          subtitle={`${statusTextMobile(c.state, t)} · ${c.image}`}
          items={menuItems}
          onClose={() => setMenuOpen(false)}
        />
      </>
    );
  }

  return (
    <div
      onClick={onOpen}
      className={cn(
        "group relative flex cursor-pointer flex-col overflow-hidden rounded-card border border-edge bg-panel shadow-[var(--app-shadow)] transition-colors hover:bg-hover",
        isPending && "border-warn/40",
      )}
    >
      {/* 左缘状态色条：与状态点同色系，扫一眼凭颜色分辨状态 */}
      <span
        aria-hidden
        className={cn("absolute inset-y-0 left-0 w-[3px]", statusColor(c.state))}
      />

      {/* 头部：状态 + 名称 + 健康徽章 + compose 项目徽章 */}
      <div className="flex min-w-0 items-center gap-1.5 pl-3.5 pr-3 pt-3">
        {isPending ? (
          <>
            <Spinner className="h-3 w-3 shrink-0" color="border-warn/60" />
            <span className="shrink-0 text-[12px] text-warn">
              {actionPendingText(pendingAct ?? "")}
            </span>
          </>
        ) : (
          <StateBadge state={c.state} />
        )}
        <span className="truncate text-[13px] font-medium text-fg" title={c.name}>
          {c.name}
        </span>
        {c.health && <HealthBadge health={c.health} />}
        {c.compose_project && (
          <button
            type="button"
            title={t("containers.composeTitle", { name: c.compose_project })}
            onClick={(e) => {
              e.stopPropagation();
              onOpenProject();
            }}
            className="shrink-0 cursor-pointer rounded-full bg-accent/10 px-2 py-0.5 text-[10.5px] font-medium leading-4 text-accent transition-colors hover:bg-accent/20"
          >
            {c.compose_project}
          </button>
        )}
      </div>

      {/* 镜像 + 端口 */}
      <div className="mt-1.5 min-w-0 pl-3.5 pr-3">
        <div className="truncate font-mono text-[11.5px] text-fg2" title={c.image}>
          {c.image}
        </div>
        <div className="mt-1.5">
          <PortChips ports={c.ports} />
        </div>
      </div>

      {/* 资源指标：运行中即展示。内存占比是绝对值首轮就有；CPU% 与网络速率
          等第二轮差分出来才有（null 期间渲染占位条 / 空速率行，避免卡片跳高） */}
      {running && stats && (
        <div className="mt-2.5 space-y-1.5 pl-3.5 pr-3">
          <MeterRow
            label="CPU"
            value={stats.cpuPercent === null ? "…" : `${stats.cpuPercent.toFixed(0)}%`}
            percent={stats.cpuPercent ?? 0}
            pending={stats.cpuPercent === null}
          />
          <MeterRow
            label={t("overview.mem")}
            value={`${stats.memPercent.toFixed(0)}%`}
            percent={stats.memPercent}
            title={t("containers.cardMemTitle", {
              used: formatBytes(stats.memUsage),
              limit: formatBytes(stats.memLimit),
            })}
          />
          <div className="h-4 text-[11px] tabular-nums text-fg3">
            {stats.rxRate !== null && stats.txRate !== null
              ? t("containers.cardNet", {
                  down: formatBytes(stats.rxRate),
                  up: formatBytes(stats.txRate),
                })
              : ""}
          </div>
        </div>
      )}

      {/* 底部：短 ID + 创建时间，以及常显操作条 */}
      <div className="mt-auto border-t border-edge/60 px-2 py-1.5">
        <div className="flex items-center justify-between gap-1">
          <div
            className="min-w-0 truncate pl-1.5 font-mono text-[10.5px] text-fg3"
            title={`${c.id} · ${t("containers.thCreated")}: ${timeAgo(c.created)}`}
          >
            {shortId(c.id)} · {timeAgo(c.created)}
          </div>
          <div className="flex shrink-0 items-center gap-0.5" onClick={(e) => e.stopPropagation()}>
            {(c.state === "exited" || c.state === "created" || c.state === "dead") && (
              <IconButton
                title={t("containers.actStart")}
                onClick={() => onAction("start")}
              >
                {spinIcon("start", <Play size={14} />)}
              </IconButton>
            )}
            {running && (
              <>
                <IconButton title={t("containers.actStop")} onClick={() => onAction("stop")}>
                  {spinIcon("stop", <Square size={14} />)}
                </IconButton>
                <IconButton
                  title={t("containers.actRestart")}
                  onClick={() => onAction("restart")}
                >
                  {spinIcon("restart", <RotateCw size={14} />)}
                </IconButton>
                <IconButton title={t("containers.actPause")} onClick={() => onAction("pause")}>
                  {spinIcon("pause", <Pause size={14} />)}
                </IconButton>
              </>
            )}
            {c.state === "restarting" && (
              <IconButton
                title={t("containers.stopFromRestartLoop")}
                onClick={() => onAction("stop")}
              >
                {spinIcon("stop", <Square size={14} />)}
              </IconButton>
            )}
            {c.state === "paused" && (
              <IconButton
                title={t("containers.actUnpause")}
                onClick={() => onAction("unpause")}
              >
                {spinIcon("unpause", <Play size={14} />)}
              </IconButton>
            )}
            <IconButton title={t("containers.cloneTitle")} onClick={onClone}>
              <Copy size={14} />
            </IconButton>
            <IconButton
              title={t("containers.actRemove")}
              className="hover:bg-err/10 hover:text-err"
              onClick={onDelete}
            >
              <Trash2 size={14} />
            </IconButton>
          </div>
        </div>
      </div>
    </div>
  );
}
