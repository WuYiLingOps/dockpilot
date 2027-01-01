import { Database, Trash2 } from "lucide-react";
import { formatBytes, rfc3339ToUnix, timeAgo } from "../../lib/format";
import { useT } from "../../lib/i18n";
import type { VolumeDto } from "../../types/docker";
import { Badge, EmptyState, IconButton } from "../../components/ui";

const VOLUME_GRID =
  "grid grid-cols-[minmax(150px,1.25fr)_84px_92px_minmax(112px,0.9fr)_92px_minmax(150px,1fr)_52px] items-center gap-x-3";

export function VolumeList({
  vols,
  onOpen,
  onDelete,
}: {
  vols: VolumeDto[];
  onOpen: (name: string) => void;
  onDelete: (v: VolumeDto) => void;
}) {
  const t = useT();

  return vols.length === 0 ? (
    <EmptyState
      icon={<Database size={40} strokeWidth={1.5} />}
      title={t("st.volEmpty")}
      desc={t("st.volEmptyHint")}
    />
  ) : (
    <div className="flex-1 overflow-auto p-4 pt-2 mobile:p-3 mobile:pt-2">
      <div className="overflow-hidden rounded-card border border-edge bg-panel shadow-[var(--app-shadow)] mobile:rounded-none mobile:border-x-0">
        <div
          className={`${VOLUME_GRID} h-8 border-b border-edge bg-panel2/60 px-4 text-[11px] font-medium text-fg3 mobile:hidden`}
        >
          <div>{t("st.name")}</div>
          <div>{t("st.driver")}</div>
          <div>{t("st.thSize")}</div>
          <div>{t("st.thRefs")}</div>
          <div>{t("containers.thCreated")}</div>
          <div>{t("st.mountpoint")}</div>
          <div />
        </div>
        {vols.map((v) => (
          <div
            key={v.name}
            onClick={() => onOpen(v.name)}
            className={`${VOLUME_GRID} group relative cursor-pointer border-b border-edge/60 px-4 py-2.5 transition-colors last:border-0 hover:bg-hover mobile:flex mobile:flex-col mobile:items-stretch mobile:justify-center mobile:px-3.5 mobile:py-3`}
          >
            <div className="min-w-0">
              <div className="truncate font-medium text-fg" title={v.name}>
                {v.name}
              </div>
            </div>
            <div className="truncate font-mono text-[12px] text-fg2 mobile:hidden">{v.driver}</div>
            <div className="truncate text-[12px] tabular-nums text-fg2 mobile:hidden">
              {formatBytes(v.size)}
            </div>
            <div className="mobile:hidden">
              {v.in_use ? (
                <Badge tone="accent" >
                  <span title={v.used_by.join("、")}>
                    {t("st.nContainers", { n: v.ref_count })}
                  </span>
                </Badge>
              ) : (
                <Badge tone="warn">{t("st.unused")}</Badge>
              )}
            </div>
            <div className="text-[12px] text-fg3 mobile:hidden">{timeAgo(rfc3339ToUnix(v.created))}</div>
            <div
              className="truncate font-mono text-[11px] text-fg3 mobile:hidden"
              title={v.mountpoint}
            >
              {v.mountpoint}
            </div>
            {/* 移动端次行：驱动 · 大小 · 引用 · 时间 + 挂载点（桌面隐藏）；
                卡片 flex 纵向布局，名称与次行作为整体垂直居中、水平左对齐，
                删除键绝对定位右缘居中，不参与内容流 */}
            <div className="hidden mobile:mt-1.5 mobile:flex mobile:min-w-0 mobile:flex-wrap mobile:items-center mobile:gap-2 mobile:text-[11px] mobile:text-fg3">
              <span className="font-mono">{v.driver}</span>
              <span className="tabular-nums">{formatBytes(v.size)}</span>
              {v.in_use ? (
                <Badge tone="accent">{t("st.nContainers", { n: v.ref_count })}</Badge>
              ) : (
                <Badge tone="warn">{t("st.unused")}</Badge>
              )}
              <span className="shrink-0">{timeAgo(rfc3339ToUnix(v.created))}</span>
              <span className="w-full truncate font-mono" title={v.mountpoint}>
                {v.mountpoint}
              </span>
            </div>
            <div
              className="flex items-center justify-end opacity-0 transition-opacity duration-150 group-hover:opacity-100 mobile:absolute mobile:inset-y-0 mobile:right-3 mobile:opacity-100"
              onClick={(e) => e.stopPropagation()}
              data-no-drag
            >
              <IconButton
                title={t("containers.actRemove")}
                className="hover:bg-err/10 hover:text-err"
                onClick={() => onDelete(v)}
              >
                <Trash2 size={14} />
              </IconButton>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
