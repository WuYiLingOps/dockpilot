import {
  CloudUpload,
  FileDown,
  Play,
  Tag,
  Trash2,
} from "lucide-react";
import { Badge, IconButton, cn } from "../ui";
import {
  formatBytes,
  imageGroup,
  imageGroupLabel,
  imageShortRef,
  shortId,
  timeAgo,
} from "../../lib/format";
import { useT } from "../../lib/i18n";
import type { ImageDto } from "../../types/docker";

/** 体积文字分档着色：≥1GB 红（清理大头）、≥500MB 黄、其余中性灰 */
function sizeTextClass(size: number): string {
  if (size >= 1024 * 1024 * 1024) return "text-err";
  if (size >= 500 * 1024 * 1024) return "text-warn";
  return "text-fg3";
}

export function ImageCard({
  img,
  onTags,
  onRefs,
  onRun,
  onTag,
  onPush,
  onExport,
  onDelete,
  removePending,
}: {
  img: ImageDto;
  /** 打开标签管理弹窗（多标签徽标） */
  onTags: () => void;
  /** 打开引用容器弹窗（引用徽标） */
  onRefs: () => void;
  onRun: () => void;
  onTag: () => void;
  onPush: () => void;
  onExport: () => void;
  onDelete: () => void;
  removePending?: boolean;
}) {
  const t = useT();
  const [main = "", ...rest] = img.tags;
  const dangling = img.tags.length === 0;
  const display = dangling ? "<none>:<none>" : imageShortRef(main);

  return (
    <div
      className={cn(
        "group relative flex flex-col overflow-hidden rounded-card border border-edge bg-panel shadow-[var(--app-shadow)] transition-colors hover:bg-hover",
        // 悬空镜像整卡弱化：「可清理」的镜像视觉退后，正常镜像自然突出
        dangling && "opacity-60 hover:opacity-100",
      )}
    >
      {/* 主标签短名 + 多标签徽标 */}
      <div className="flex min-w-0 items-center gap-2 pl-3.5 pr-3 pt-3">
        <span
          className={cn("truncate text-[13px] font-medium", dangling ? "text-fg3" : "text-fg")}
          title={main || "<none>:<none>"}
        >
          {display}
        </span>
        {rest.length > 0 && (
          <button
            type="button"
            onClick={onTags}
            title={t("img.viewAllTags")}
            className="shrink-0 cursor-pointer"
          >
            <Badge tone="neutral">{t("img.cardTagsBadge", { n: img.tags.length })}</Badge>
          </button>
        )}
      </div>

      {/* 来源分组（mono 弱化） */}
      <div className="mt-1 min-w-0 pl-3.5 pr-3">
        <div className="truncate font-mono text-[11px] text-fg3">
          {imageGroupLabel(imageGroup(main || undefined))}
        </div>
      </div>

      {/* 引用徽标 + 大小 · 时间 */}
      <div className="mt-2 flex min-w-0 items-center gap-2 pl-3.5 pr-3">
        {img.container_count > 0 ? (
          <button
            type="button"
            onClick={onRefs}
            title={t("img.viewRefs", {
              n: img.container_count,
              names: img.used_by.join("、"),
            })}
            className="shrink-0 cursor-pointer transition-opacity hover:opacity-80"
          >
            <Badge tone="accent">
              <span className="tabular-nums">
                {t("st.nContainers", { n: img.container_count })}
              </span>
            </Badge>
          </button>
        ) : (
          <Badge tone="neutral">{t("st.unused")}</Badge>
        )}
        <span className={cn("ml-auto shrink-0 text-[11px] tabular-nums", sizeTextClass(img.size))}>
          {formatBytes(img.size)} · {timeAgo(img.created)}
        </span>
      </div>

      {/* 短 ID */}
      <div className="mt-1 min-w-0 pl-3.5 pr-3 pb-3">
        <div className="truncate font-mono text-[10.5px] text-fg3" title={img.id}>
          {shortId(img.id)}
        </div>
      </div>

      {/* 底部操作条常显（与容器/编排卡片一致） */}
      <div className="mt-auto border-t border-edge/60 px-2 py-1.5">
        <div className="flex items-center justify-end gap-0.5">
          <IconButton
            title={
              dangling ? t("img.noTagRun") : t("img.runTitle", { name: main })
            }
            disabled={dangling}
            onClick={onRun}
          >
            <Play size={14} />
          </IconButton>
          <IconButton
            title={t("img.tagOneTitle", { name: main || shortId(img.id) })}
            onClick={onTag}
          >
            <Tag size={14} />
          </IconButton>
          <IconButton
            title={dangling ? t("img.noTagPush") : t("img.pushTitle", { name: main })}
            disabled={dangling}
            onClick={onPush}
          >
            <CloudUpload size={14} />
          </IconButton>
          <IconButton
            title={dangling ? t("img.exportDangling") : t("img.exportOneTitle", { name: main })}
            onClick={onExport}
          >
            <FileDown size={14} />
          </IconButton>
          <IconButton
            title={t("containers.actRemove")}
            disabled={removePending}
            className="hover:bg-err/10 hover:text-err"
            onClick={onDelete}
          >
            <Trash2 size={14} />
          </IconButton>
        </div>
      </div>
    </div>
  );
}
