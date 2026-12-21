import {
  CloudUpload,
  FileDown,
  Play,
  Tag,
  Tags,
  Trash2,
} from "lucide-react";
import { useState } from "react";
import { Badge, IconButton, cn } from "../ui";
import {
  MobileActionSheet,
  MobileCardMenuButton,
  type MobileActionItem,
} from "../MobileActionSheet";
import {
  formatBytes,
  imageGroup,
  imageGroupLabel,
  imageShortRef,
  shortId,
  timeAgo,
} from "../../lib/format";
import { useT } from "../../lib/i18n";
import { useIsAndroid } from "../../lib/platform";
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
  const isAndroid = useIsAndroid();
  const [menuOpen, setMenuOpen] = useState(false);
  const [main = "", ...rest] = img.tags;
  const dangling = img.tags.length === 0;
  const display = dangling ? "<none>:<none>" : imageShortRef(main);

  // 移动端 `⋯` 菜单：运行做主按钮，其余收进菜单
  const menuItems: MobileActionItem[] = [
    {
      key: "tag",
      label: t("img.tagOneTitle", { name: main || shortId(img.id) }),
      icon: Tag,
      disabled: dangling,
      disabledTitle: dangling ? t("img.noTagRun") : undefined,
      onSelect: onTag,
    },
    {
      key: "tags",
      label: t("img.viewAllTags"),
      icon: Tags,
      disabled: rest.length === 0,
      onSelect: onTags,
    },
    {
      key: "push",
      label: dangling ? t("img.noTagPush") : t("img.pushTitle", { name: main }),
      icon: CloudUpload,
      disabled: dangling,
      disabledTitle: dangling ? t("img.noTagPush") : undefined,
      onSelect: onPush,
    },
    {
      key: "export",
      label: dangling ? t("img.exportDangling") : t("img.exportOneTitle", { name: main }),
      icon: FileDown,
      onSelect: onExport,
    },
    {
      key: "remove",
      label: t("containers.actRemove"),
      icon: Trash2,
      danger: true,
      disabled: removePending,
      onSelect: onDelete,
    },
  ];

  // ---------- 移动端卡片 ----------
  if (isAndroid) {
    return (
      <>
        <div
          className={cn(
            "mobile-pressable relative flex flex-col overflow-hidden rounded-card bg-panel",
            dangling && "opacity-60",
          )}
        >
          {/* 头部：标签名大字 + ⋯ */}
          <div className="flex min-w-0 items-start gap-2 pl-4 pr-1.5 pt-3.5">
            <div className="min-w-0 flex-1">
              <span
                className={cn(
                  "block truncate text-[16px] font-bold leading-tight",
                  dangling ? "text-fg3" : "text-fg",
                )}
                title={main || "<none>:<none>"}
              >
                {display}
              </span>
              <div className="mt-1 truncate font-mono text-[11px] text-fg3">
                {imageGroupLabel(imageGroup(main || undefined))}
              </div>
            </div>
            <MobileCardMenuButton onClick={() => setMenuOpen(true)} />
          </div>

          {/* 引用徽标 + 大小 · 时间 */}
          <div className="mt-2.5 flex min-w-0 flex-wrap items-center gap-2 pl-4 pr-4">
            {img.container_count > 0 ? (
              <button type="button" onClick={onRefs} className="shrink-0">
                <Badge tone="accent">
                  <span className="tabular-nums">
                    {t("st.nContainers", { n: img.container_count })}
                  </span>
                </Badge>
              </button>
            ) : (
              <Badge tone="neutral">{t("st.unused")}</Badge>
            )}
            {rest.length > 0 && (
              <button type="button" onClick={onTags} className="shrink-0">
                <Badge tone="neutral">{t("img.cardTagsBadge", { n: img.tags.length })}</Badge>
              </button>
            )}
            <span
              className={cn(
                "ml-auto shrink-0 text-[12px] font-medium tabular-nums",
                sizeTextClass(img.size),
              )}
            >
              {formatBytes(img.size)}
            </span>
          </div>

          {/* 主操作（运行）+ 次要信息 */}
          <div className="mt-3 flex items-center gap-2.5 px-4 pb-3.5">
            <button
              type="button"
              disabled={dangling}
              onClick={onRun}
              className="flex h-10 items-center gap-1.5 rounded-xl bg-accent px-4 text-[14px] font-semibold text-on-accent active:opacity-80 disabled:opacity-40"
            >
              <Play size={15} />
              {t("img.cardRun")}
            </button>
            <div className="min-w-0 flex-1 truncate text-right font-mono text-[11px] text-fg3">
              {timeAgo(img.created)}
            </div>
          </div>
        </div>

        <MobileActionSheet
          open={menuOpen}
          title={display}
          subtitle={`${shortId(img.id)} · ${formatBytes(img.size)}`}
          items={menuItems}
          onClose={() => setMenuOpen(false)}
        />
      </>
    );
  }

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
