import type { ReactNode } from "react";
import { Play, Square, Trash2 } from "lucide-react";
import {
  Badge,
  IconButton,
  PortChips,
  Spinner,
  StatusDot,
  cn,
  statusColor,
} from "../ui";
import { isRunningLike } from "../../lib/format";
import { useT } from "../../lib/i18n";
import type { ComposeProjectDto, ComposeServiceDto } from "../../types/compose";

/** 项目整体状态（与列表行同源）：全部运行 → running，全部停止 → exited，部分 → paused */
export function projectState(p: ComposeProjectDto): string {
  if (p.total_count === 0 || p.running_count === 0) return "exited";
  if (p.running_count === p.total_count) return "running";
  return "paused";
}

/** 卡片直显的服务行数上限；超出折叠为摘要行（title 悬停看全量） */
const MAX_SERVICE_ROWS = 4;

/** 逐服务行：名称 + status 文案 + 端口；异常状态（非运行中）才显示色点——
    正常态不打标，避免与左缘色条/项目级汇总重复成一片绿；点击直达容器详情 */
function ServiceRow({
  s,
  clickable,
  onOpenContainer,
}: {
  s: ComposeServiceDto;
  clickable: boolean;
  onOpenContainer: () => void;
}) {
  const abnormal = !isRunningLike(s.state);
  return (
    <div
      className={cn(
        "group/svc flex min-w-0 items-center gap-2 rounded-btn px-1 py-0.5 -mx-1",
        clickable && "cursor-pointer transition-colors hover:bg-hover",
      )}
      title={clickable ? s.status : undefined}
      onClick={
        clickable
          ? (e) => {
              e.stopPropagation();
              onOpenContainer();
            }
          : undefined
      }
    >
      {abnormal && (
        <StatusDot
          state={s.state}
          className="ml-0.5"
        />
      )}
      <span className={cn("shrink-0 text-[12px] text-fg", abnormal ? "text-fg3" : "")}>{s.name}</span>
      <span className={cn("min-w-0 flex-1 truncate text-[11px]", abnormal ? "text-warn/90" : "text-fg3")}>
        {s.status}
      </span>
      <div className="shrink-0 scale-[0.92] origin-right">
        <PortChips ports={s.ports} />
      </div>
    </div>
  );
}

export function ComposeCard({
  p,
  pending,
  pendingAction,
  pendingText,
  cliReady,
  cliMissingHint,
  quickRunBusy,
  sourceLabel,
  onOpen,
  onQuickAction,
  onRemoveTracked,
  onOpenContainer,
}: {
  p: ComposeProjectDto;
  /** 该项目有 CLI 操作正在进行（quickRun.target === p.name，与列表行同源） */
  pending: boolean;
  pendingAction?: string;
  pendingText?: string;
  /** compose CLI 可用；不可用时快捷操作禁用并提示原因 */
  cliReady: boolean;
  cliMissingHint: string;
  /** quickRun 整体在跑时禁用所有快捷按钮 */
  quickRunBusy: boolean;
  /** 项目来源徽标文案（containers 来源为 null 不显示） */
  sourceLabel: string | null;
  onOpen: () => void;
  onQuickAction: (action: "up" | "stop") => void;
  onRemoveTracked: () => void;
  /** 点服务行直达容器详情；缺省（预览环境）时服务行纯展示 */
  onOpenContainer?: (id: string) => void;
}) {
  const t = useT();

  const spinIcon = (act: string, icon: ReactNode) =>
    pending && pendingAction === act ? <Spinner className="h-3.5 w-3.5" /> : icon;

  const summary =
    p.total_count === 0
      ? t("compose.notRunningLocal")
      : t("compose.runningSummary", {
          running: p.running_count,
          total: p.total_count,
          files:
            p.config_files.length > 1
              ? t("compose.configFiles", { n: p.config_files.length })
              : "",
        });

  // 副本扩容时同名服务会出现多行：卡片逐服务展示完整行，不按名去重
  const shown = p.services.slice(0, MAX_SERVICE_ROWS);
  const overflow = p.services.length - shown.length;
  const containerClickable = typeof onOpenContainer === "function";

  return (
    <div
      onClick={onOpen}
      className={cn(
        "group relative flex cursor-pointer flex-col overflow-hidden rounded-card border border-edge bg-panel shadow-[var(--app-shadow)] transition-colors hover:bg-hover",
        pending && "border-warn/40",
      )}
    >
      {/* 左缘状态色条：与状态点同色系 */}
      <span
        aria-hidden
        className={cn("absolute inset-y-0 left-0 w-[3px]", statusColor(projectState(p)))}
      />

      {/* 头部：项目名 + 来源徽标 / pending 胶囊 + 运行汇总（项目级状态由左缘色条承载，不再放状态点） */}
      <div className="flex min-w-0 items-center gap-2 pl-3.5 pr-3 pt-3">
        {pending ? (
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-warn/10 px-2 py-0.5 text-[10.5px] font-medium leading-4 text-warn">
            <Spinner className="h-2.5 w-2.5" />
            {pendingText}
          </span>
        ) : null}
        <span className="truncate text-[13px] font-medium text-fg" title={p.name}>
          {p.name}
        </span>
        {!pending && sourceLabel && (
          <span className="shrink-0">
            <Badge>{sourceLabel}</Badge>
          </span>
        )}
        <span className="ml-auto shrink-0 text-[11px] tabular-nums text-fg3">{summary}</span>
      </div>

      {/* 逐服务状态行（>4 折叠）+ 工作目录 */}
      <div className="mt-2 min-w-0 space-y-0.5 pl-3.5 pr-3">
        {p.services.length === 0 ? (
          <div className="py-1 text-[12px] text-fg3" title={p.working_dir || undefined}>
            {p.working_dir || "—"}
          </div>
        ) : (
          <>
            {shown.map((s, i) => (
              <ServiceRow
                key={`${s.container_id}-${i}`}
                s={s}
                clickable={containerClickable}
                onOpenContainer={() => onOpenContainer?.(s.container_id)}
              />
            ))}
            {overflow > 0 && (
              <div
                className="px-1 py-0.5 text-[11px] text-fg3"
                title={p.services
                  .slice(MAX_SERVICE_ROWS)
                  .map((s) => `${s.name} · ${s.status}`)
                  .join("\n")}
              >
                {t("compose.servicesOverflow", { n: overflow })}
              </div>
            )}
            <div
              className="truncate pt-1 font-mono text-[11px] text-fg3"
              title={`${p.working_dir || "—"}\n${p.config_files.join("\n")}`}
            >
              {p.working_dir || "—"}
            </div>
          </>
        )}
      </div>

      {/* 底部：快捷操作条常显（与容器卡片一致） */}
      <div className="mt-auto border-t border-edge/60 px-2 py-1.5">
        <div className="flex items-center justify-end gap-0.5" onClick={(e) => e.stopPropagation()}>
          {(p.total_count === 0 || p.running_count < p.total_count) && (
            <IconButton
              title={cliReady ? t("compose.upTitle") : cliMissingHint}
              disabled={!cliReady || quickRunBusy}
              onClick={() => onQuickAction("up")}
            >
              {spinIcon("up", <Play size={14} />)}
            </IconButton>
          )}
          {p.running_count > 0 && (
            <IconButton
              title={cliReady ? t("compose.stopTitle") : cliMissingHint}
              disabled={!cliReady || quickRunBusy}
              onClick={() => onQuickAction("stop")}
            >
              {spinIcon("stop", <Square size={14} />)}
            </IconButton>
          )}
          {p.total_count === 0 && (
            <IconButton title={t("compose.removeTrackedTitle")} onClick={onRemoveTracked}>
              <Trash2 size={14} />
            </IconButton>
          )}
        </div>
      </div>
    </div>
  );
}
