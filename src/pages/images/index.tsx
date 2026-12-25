import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CloudUpload,
  Download,
  FileDown,
  FileUp,
  Image as ImageIcon,
  LayoutGrid,
  LayoutList,
  Play,
  Tag,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { open, save } from "@tauri-apps/plugin-dialog";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { useSettings } from "../../lib/settings";
import {
  formatBytes,
  imageGroup,
  imageGroupLabel,
  imageShortRef,
  isCompressedArchive,
  shortId,
  timeAgo,
} from "../../lib/format";
import type { ImageDto } from "../../types/docker";
import { CreateContainerModal } from "../../components/containers/CreateContainerModal";
import { BatchPushModal } from "../../components/images/BatchPushModal";
import {
  Button,
  Badge,
  CheckDot,
  Checkbox,
  EmptyState,
  ErrorNote,
  IconButton,
  Modal,
  PageHeader,
  RefreshIcon,
  SearchInput,
  SegmentedControl,
  Select,
  Spinner,
  StateBadge,
} from "../../components/ui";
import { defaultExportName } from "./shared";
import { TagModal } from "./TagModal";
import { PushModal } from "./PushModal";
import { TagsModal } from "./TagsModal";
import { PullModal } from "./PullModal";
import { ImageCard } from "../../components/images/ImageCard";
import { useViewMode } from "../../hooks/useViewMode";
import { useIsAndroid } from "../../lib/platform";

const GRID =
  "grid grid-cols-[36px_minmax(180px,1.6fr)_120px_100px_100px_100px_84px] items-center gap-x-3";

/** 卡片网格：窄窗口自动降列数（与容器/编排页卡片同款） */
const CARD_GRID = "grid gap-3 grid-cols-[repeat(auto-fill,minmax(300px,1fr))] mobile:grid-cols-[repeat(auto-fill,minmax(260px,1fr))] mobile:gap-2.5 mobile:p-3 mobile:pt-2";

export function Images({
  search,
  onSearch,
  onOpenContainer,
}: {
  search: string;
  onSearch: (v: string) => void;
  /** 点击「N 个容器」徽标查看引用容器；onOpenContainer 缺省（预览环境）时仅展示列表 */
  onOpenContainer?: (id: string) => void;
}) {
  const qc = useQueryClient();
  const t = useT();
  const [pendingDelete, setPendingDelete] = useState<ImageDto | null>(null);
  const [forceDelete, setForceDelete] = useState(false);
  // ---- 批量删除：确认弹窗 + 逐个执行状态 ----
  const [pendingBatchDelete, setPendingBatchDelete] = useState(false);
  const [batchDeleting, setBatchDeleting] = useState(false);
  const [pullOpen, setPullOpen] = useState(false);
  const [runImage, setRunImage] = useState<string | null>(null);
  const [groupFilter, setGroupFilter] = useState("");
  const { data: settings } = useSettings();
  // 视图模式：设置默认值（随云同步）+ 页头切换写 localStorage 会话覆盖；
  // Android 默认卡片视图（触屏无行 hover，卡片操作区常显）
  const isAndroid = useIsAndroid();
  const { viewMode, switchViewMode } = useViewMode(
    "dockpilot.images.view",
    isAndroid ? "cards" : settings?.images_default_view === "cards" ? "cards" : "list",
  );

  // ---- 批量选择（按镜像 ID 记忆，随刷新剔除已消失的镜像） ----
  const [selected, setSelected] = useState<Set<string>>(new Set());

  // ---- 打标签 / 标签管理 ----
  const [tagTarget, setTagTarget] = useState<ImageDto | null>(null);
  const [tagsView, setTagsView] = useState<ImageDto | null>(null);

  // ---- 推送 ----
  const [pushTarget, setPushTarget] = useState<ImageDto | null>(null);
  const [pushList, setPushList] = useState<ImageDto[]>([]);
  const [batchPushOpen, setBatchPushOpen] = useState(false);

  // ---- 引用容器查看：点击「N 个容器」徽标弹窗展示名称与状态 ----
  const [refsView, setRefsView] = useState<ImageDto | null>(null);
  // 容器列表用于把 used_by 名称联到容器实体（状态徽标、点击跳详情）；
  // 与容器页/侧栏共享 ["containers"] 缓存，事件失效后自动跟随刷新
  const containersQuery = useQuery({
    queryKey: ["containers"],
    queryFn: () => api.listContainers(true),
    enabled: refsView !== null,
  });
  const referencedContainers = useMemo(() => {
    const all = containersQuery.data;
    if (!all || !refsView) return [];
    const wanted = new Set(refsView.used_by);
    return all.filter((c) => wanted.has(c.name));
  }, [containersQuery.data, refsView]);

  // ---- 导出（save）与导入（load）的运行态 ----
  const [exportState, setExportState] = useState<{
    label: string;
    total: number | null;
    dangling: boolean;
  } | null>(null);
  const [exportWritten, setExportWritten] = useState(0);
  const exportCancelRef = useRef<(() => void) | null>(null);
  const [importPath, setImportPath] = useState<string | null>(null);
  const [importLines, setImportLines] = useState<string[]>([]);
  const importCancelRef = useRef<(() => void) | null>(null);
  const importBoxRef = useRef<HTMLDivElement>(null);

  const query = useQuery({
    queryKey: ["images"],
    queryFn: api.listImages,
    refetchInterval: (settings?.images_refresh_secs ?? 20) * 1000,
  });

  const remove = useMutation({
    mutationFn: (v: { img: ImageDto; force: boolean }) =>
      api.removeImage(v.img.id, v.force),
    onSuccess: () => {
      toast.success(t("img.removed"));
      setPendingDelete(null);
      void qc.invalidateQueries({ queryKey: ["images"] });
      void qc.invalidateQueries({ queryKey: ["dockerInfo"] });
    },
    onError: (e) => toast.error(t("img.removeFailed", { err: String(e) })),
  });

  /**
   * 批量删除：确认后逐个处理，单镜像失败不阻塞后续，完成按结果汇总提示。
   * 有标签的镜像按行内主标签引用删除（docker rmi 标签语义）：仅移除该标签，
   * 其余标签保留；当它是最后一个标签时 Docker 会连带删除镜像本体。
   * 无标签（悬空）镜像按 ID 删除。
   */
  const runBatchDelete = async (imgs: ImageDto[], force: boolean) => {
    if (imgs.length === 0 || batchDeleting) return;
    setPendingBatchDelete(false);
    setBatchDeleting(true);
    let done = 0;
    const failures: string[] = [];
    for (const img of imgs) {
      const name = img.tags[0] || shortId(img.id);
      try {
        if (img.tags[0]) {
          await api.removeImage(img.tags[0], force);
        } else {
          await api.removeImage(img.id, force);
        }
        done++;
      } catch (e) {
        failures.push(`${name}: ${String(e)}`);
      }
    }
    setBatchDeleting(false);
    setSelected(new Set());
    void qc.invalidateQueries({ queryKey: ["images"] });
    void qc.invalidateQueries({ queryKey: ["dockerInfo"] });
    if (failures.length === 0) {
      toast.success(t("img.batchDeleted", { n: done }));
    } else {
      toast.error(
        t("img.batchDeletePartial", {
          done,
          failed: failures.length,
          err: failures.join("；"),
        }),
        { duration: 8000 },
      );
    }
  };

  const list = query.data ?? [];

  // 列表刷新后同步勾选状态（镜像被删除/清理后从勾选中剔除）
  useEffect(() => {
    setSelected((prev) => {
      if (prev.size === 0) return prev;
      const ids = new Set(list.map((i) => i.id));
      const next = new Set([...prev].filter((id) => ids.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [list]);

  // 按镜像地址前缀（registry/命名空间）归组，供来源筛选下拉使用
  const groups = useMemo(() => {
    const m = new Map<string, number>();
    for (const img of list) {
      const g = imageGroup(img.tags[0]);
      m.set(g, (m.get(g) ?? 0) + 1);
    }
    return [...m.entries()].sort(
      (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
    );
  }, [list]);

  const keyword = search.trim().toLowerCase();
  const filtered = list.filter((img) => {
    if (groupFilter && imageGroup(img.tags[0]) !== groupFilter) return false;
    if (!keyword) return true;
    return (
      img.tags.some((t) => t.toLowerCase().includes(keyword)) ||
      img.id.toLowerCase().includes(keyword)
    );
  });

  const allVisibleSelected =
    filtered.length > 0 && filtered.every((i) => selected.has(i.id));
  const toggleOne = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const toggleAll = () => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) filtered.forEach((i) => next.delete(i.id));
      else filtered.forEach((i) => next.add(i.id));
      return next;
    });
  };
  const selectedImages = list.filter((i) => selected.has(i.id));

  /** 导出（docker save）：选好保存路径后开始流式传输，进度在弹窗展示 */
  const startExport = async (imgs: ImageDto[]) => {
    if (imgs.length === 0 || exportState) return;
    let path: string | null;
    try {
      path = await save({
        title: t("img.exportDialogTitle"),
        defaultPath: defaultExportName(imgs),
        filters: [{ name: t("img.tarFilter"), extensions: ["tar"] }],
      });
    } catch {
      return; // 非桌面环境（浏览器 mock）无保存对话框
    }
    if (!path) return;

    const refs = imgs.map((i) => i.tags[0] || i.id);
    setExportWritten(0);
    setExportState({
      label:
        imgs.length === 1
          ? imgs[0].tags[0] || shortId(imgs[0].id)
          : t("img.nImages", { n: imgs.length }),
      // 批量导出因共享层去重，tar 总量小于大小之和，无法预估百分比
      total:
        imgs.length === 1 && imgs[0].tags.length > 0 ? imgs[0].size : null,
      dangling: imgs.some((i) => i.tags.length === 0),
    });
    exportCancelRef.current = api.exportImages(refs, path, (p) => {
      setExportWritten(p.written);
      if (p.done) {
        exportCancelRef.current = null;
        setExportState(null);
        if (p.cancelled) toast.info(t("img.exportCancelled"));
        else if (p.error) toast.error(t("img.exportFailed", { err: p.error }));
        else toast.success(t("img.exportedTo", { path }));
      }
    });
  };

  const cancelExport = () => {
    exportCancelRef.current?.();
    exportCancelRef.current = null;
    setExportState(null);
  };

  /** 导入（docker load）：选 tar / 压缩归档后开始上传，daemon 自动解压，进度流式展示 */
  const startImport = async () => {
    if (importPath) return;
    let file: string | string[] | null;
    try {
      file = await open({
        multiple: false,
        filters: [{ name: t("img.archiveFilter"), extensions: ["tar", "gz", "tgz", "bz2", "xz", "zst"] }],
      });
    } catch {
      return; // 非桌面环境（浏览器 mock）无文件对话框
    }
    if (typeof file !== "string" || !file) return;

    setImportLines([]);
    setImportPath(file);
    importCancelRef.current = api.importImage(file, (p) => {
      if (p.status || p.id || p.progress) {
        const text = [p.id, p.status, p.progress].filter(Boolean).join(" ");
        setImportLines((prev) => {
          const next = [...prev, text];
          return next.length > 300 ? next.slice(next.length - 300) : next;
        });
      }
      if (p.done) {
        importCancelRef.current = null;
        setImportPath(null);
        if (p.cancelled) toast.info(t("img.importCancelled"));
        else if (p.error) toast.error(t("img.importFailed", { err: p.error }));
        else {
          toast.success(t("img.importDone"));
          void qc.invalidateQueries({ queryKey: ["images"] });
          void qc.invalidateQueries({ queryKey: ["dockerInfo"] });
        }
      }
    });
  };

  const closeImport = () => {
    importCancelRef.current?.();
    importCancelRef.current = null;
    setImportPath(null);
  };

  // 导入输出区跟随滚动到底部
  useEffect(() => {
    const el = importBoxRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [importLines]);

  return (
    <>
      <PageHeader title={t("nav.images")} desc={t("img.pageDesc", { n: list.length })}>
        {/* 统一工具栏结构：左过滤区（搜索+来源筛选）自动留白推右操作区
            （导入次要 + 拉取主操作 + 刷新最右）。移动端窄屏：过滤区收缩，操作区保持完整 */}
        <div className="flex max-w-full flex-wrap items-center gap-2">
          <div className="order-1 flex min-w-0 shrink grow items-center gap-2 basis-[150px] mobile:order-1">
            <div className="min-w-[120px] flex-1">
              <SearchInput
                value={search}
                onChange={onSearch}
                placeholder={t("search.images")}
                className="w-full"
              />
            </div>
            {!isAndroid && (
              <Select
                value={groupFilter}
                onChange={(e) => setGroupFilter(e.target.value)}
                className="w-40 shrink-0"
                title={t("img.groupFilterTitle")}
              >
                <option value="">
                  {t("img.allSources", { n: list.length })}
                </option>
                {groups.map(([g, count]) => (
                  <option key={g} value={g}>
                    {imageGroupLabel(g)}（{count}）
                  </option>
                ))}
              </Select>
            )}
          </div>
          <div className="order-2 flex flex-1 items-center justify-end gap-2 sm:flex-none sm:ml-auto">
            {/* 列表/卡片视图切换：仅桌面端（Android 恒为卡片视图，无切换入口） */}
            {!isAndroid && (
              <SegmentedControl
                options={[
                  {
                    key: "list",
                    label: t("img.viewList"),
                    icon: <LayoutList size={15} strokeWidth={1.8} />,
                  },
                  {
                    key: "cards",
                    label: t("img.viewCards"),
                    icon: <LayoutGrid size={15} strokeWidth={1.8} />,
                  },
                ]}
                value={viewMode}
                onChange={switchViewMode}
              />
            )}
            <Button variant="outline" onClick={() => void startImport()} className="mobile:h-11 mobile:w-full mobile:justify-center mobile:whitespace-nowrap mobile:px-4 mobile:text-[15px]">
              <FileUp size={15} />
              {t("img.importAction")}
            </Button>
            <Button variant="primary" onClick={() => setPullOpen(true)} className="mobile:h-11 mobile:w-full mobile:justify-center mobile:whitespace-nowrap mobile:px-4 mobile:text-[15px]">
              <Download size={15} />
              {t("img.pullAction")}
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
          icon={<ImageIcon size={40} strokeWidth={1.5} />}
          title={
            keyword || groupFilter ? t("img.emptySearch") : t("img.empty")
          }
          desc={
            keyword || groupFilter
              ? t("img.emptySearchHint")
              : t("img.emptyHint")
          }
        />
      ) : viewMode === "cards" ? (
        <div className="flex-1 overflow-auto p-4 pt-2">
          <div className={CARD_GRID}>
            {filtered.map((img) => {
              const [main = ""] = img.tags;
              return (
                <ImageCard
                  key={img.id}
                  img={img}
                  onTags={() => setTagsView(img)}
                  onRefs={() => setRefsView(img)}
                  onRun={() => setRunImage(main)}
                  onTag={() => setTagTarget(img)}
                  onPush={() => setPushTarget(img)}
                  onExport={() => void startExport([img])}
                  onDelete={() => {
                    setForceDelete(false);
                    setPendingDelete(img);
                  }}
                  removePending={remove.isPending}
                />
              );
            })}
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex-1 overflow-auto p-4 pt-2 mobile:p-3 mobile:pt-2">
            <div className="overflow-hidden rounded-card border border-edge bg-panel shadow-[var(--app-shadow)] mobile:rounded-none mobile:border-x-0">
              <div
                className={`${GRID} h-8 border-b border-edge bg-panel2/60 px-4 text-[11px] font-medium text-fg3 mobile:hidden`}
              >
                <div>
                  <CheckDot
                    checked={allVisibleSelected}
                    onClick={toggleAll}
                    title={t("img.selectAll")}
                  />
                </div>
                <div>{t("img.thTags")}</div>
                <div>{t("img.thId")}</div>
                <div>{t("img.thSize")}</div>
                <div>{t("img.thContainers")}</div>
                <div>{t("containers.thCreated")}</div>
                <div />
              </div>
              {filtered.map((img) => {
                const [main = "", ...rest] = img.tags;
                return (
                  <div
                    key={img.id}
                    className={`${GRID} group border-b border-edge/60 px-4 py-2.5 transition-colors last:border-0 mobile:block mobile:px-3.5 mobile:py-3 ${
                      selected.has(img.id) ? "bg-accent/5 hover:bg-accent/10" : "hover:bg-hover"
                    }`}
                  >
                    <div>
                      <CheckDot
                        checked={selected.has(img.id)}
                        onClick={() => toggleOne(img.id)}
                        title={t("img.selectOne", {
                          name: main || shortId(img.id),
                        })}
                      />
                    </div>
                    <div className="min-w-0">
                      <div
                        className="truncate font-mono text-[12px] text-fg"
                        title={main || "<none>:<none>"}
                      >
                        {main || "<none>:<none>"}
                      </div>
                      {rest.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setTagsView(img)}
                          title={t("img.viewAllTags")}
                          className="text-left text-[11px] text-fg3 underline decoration-dotted underline-offset-2 transition-colors hover:text-fg2"
                        >
                          {t("img.moreTags", { n: rest.length })}
                        </button>
                      )}
                    </div>
                    <div className="font-mono text-[12px] text-fg3 mobile:hidden">{shortId(img.id)}</div>
                    <div className="font-mono text-[12px] text-fg2 mobile:hidden">
                      {formatBytes(img.size)}
                    </div>
                    <div className="mobile:hidden">
                      {img.container_count > 0 ? (
                        <button
                          type="button"
                          onClick={() => setRefsView(img)}
                          title={t("img.viewRefs", {
                            n: img.container_count,
                            names: img.used_by.join("、"),
                          })}
                          className="transition-opacity hover:opacity-80"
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
                    </div>
                    <div className="text-[12px] text-fg3 mobile:hidden">{timeAgo(img.created)}</div>
                    {/* 移动端次行：ID · 大小 · 引用数 · 时间（桌面隐藏） */}
                    <div className="hidden mobile:mt-1.5 mobile:flex mobile:min-w-0 mobile:items-center mobile:gap-2 mobile:text-[11px] mobile:text-fg3">
                      <span className="font-mono">{shortId(img.id)}</span>
                      <span>{formatBytes(img.size)}</span>
                      {img.container_count > 0 && (
                        <Badge tone="accent">{t("st.nContainers", { n: img.container_count })}</Badge>
                      )}
                      <span className="ml-auto shrink-0">{timeAgo(img.created)}</span>
                    </div>
                    <div className="flex items-center justify-end opacity-0 transition-opacity duration-150 group-hover:opacity-100 mobile:opacity-100">
                      <IconButton
                        title={
                          img.tags.length === 0
                            ? t("img.noTagRun")
                            : t("img.runTitle", { name: main })
                        }
                        disabled={img.tags.length === 0}
                        onClick={() => setRunImage(main)}
                      >
                        <Play size={14} />
                      </IconButton>
                      <IconButton
                        title={t("img.tagOneTitle", {
                          name: main || shortId(img.id),
                        })}
                        onClick={() => setTagTarget(img)}
                      >
                        <Tag size={14} />
                      </IconButton>
                      <IconButton
                        title={
                          img.tags.length === 0
                            ? t("img.noTagPush")
                            : t("img.pushTitle", { name: main })
                        }
                        disabled={img.tags.length === 0}
                        onClick={() => setPushTarget(img)}
                      >
                        <CloudUpload size={14} />
                      </IconButton>
                      <IconButton
                        title={
                          img.tags.length === 0
                            ? t("img.exportDangling")
                            : t("img.exportOneTitle", { name: main })
                        }
                        onClick={() => void startExport([img])}
                      >
                        <FileDown size={14} />
                      </IconButton>
                      <IconButton
                        title={t("containers.actRemove")}
                        disabled={remove.isPending}
                        className="hover:bg-err/10 hover:text-err"
                        onClick={() => {
                          setForceDelete(false);
                          setPendingDelete(img);
                        }}
                      >
                        <Trash2 size={14} />
                      </IconButton>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {selected.size > 0 && (
            <div
              className="flex shrink-0 items-center justify-between gap-3 border-t border-edge bg-panel px-4 py-2.5"
              data-no-drag
            >
              <span className="text-[12px] text-fg3">
                {t("img.selectedCount", { n: selected.size })}
              </span>
              <div className="flex items-center gap-2">
                <Button variant="outline" onClick={() => setSelected(new Set())}>
                  {t("img.clearSelection")}
                </Button>
                <Button
                  variant="outline"
                  disabled={exportState !== null}
                  onClick={() => {
                    const tagged = selectedImages.filter((i) => i.tags.length > 0);
                    const skipped = selectedImages.length - tagged.length;
                    if (tagged.length === 0) {
                      toast.error(t("img.noneTaggedForPush"));
                      return;
                    }
                    if (skipped > 0) {
                      toast.info(t("img.skippedUntagged", { n: skipped }));
                    }
                    setPushList(tagged);
                    setBatchPushOpen(true);
                  }}
                >
                  <CloudUpload size={14} />
                  {t("img.pushSelected")}
                </Button>
                <Button
                  variant="primary"
                  disabled={exportState !== null}
                  onClick={() => void startExport(selectedImages)}
                >
                  <FileDown size={14} />
                  {t("img.exportSelected")}
                </Button>
                <Button
                  variant="danger"
                  disabled={remove.isPending || batchDeleting}
                  onClick={() => {
                    setForceDelete(false);
                    setPendingBatchDelete(true);
                  }}
                >
                  <Trash2 size={14} />
                  {t("img.deleteSelected")}
                </Button>
              </div>
            </div>
          )}
        </div>
      )}

      <Modal
        open={pendingDelete !== null}
        title={t("img.deleteConfirmTitle")}
        onClose={() => setPendingDelete(null)}
        footer={
          <>
            <Button variant="outline" onClick={() => setPendingDelete(null)}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="danger"
              disabled={remove.isPending}
              onClick={() =>
                pendingDelete && remove.mutate({ img: pendingDelete, force: forceDelete })
              }
            >
              {t("containers.confirmDelete")}
            </Button>
          </>
        }
      >
        <p>
          {t("img.deleteConfirmBefore")}{" "}
          <span className="font-mono text-fg">
            {pendingDelete?.tags[0] || shortId(pendingDelete?.id ?? "")}
          </span>{" "}
          {t("img.deleteConfirmAfter")}
        </p>
        <div className="mt-3">
          <Checkbox
            label={t("img.forceDelete")}
            checked={forceDelete}
            onChange={setForceDelete}
          />
        </div>
      </Modal>

      <PullModal open={pullOpen} onClose={() => setPullOpen(false)} />

      <Modal
        open={pendingBatchDelete}
        title={t("img.batchDeleteTitle")}
        onClose={() => setPendingBatchDelete(false)}
        footer={
          <>
            <Button variant="outline" onClick={() => setPendingBatchDelete(false)}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="danger"
              disabled={remove.isPending || batchDeleting}
              onClick={() => void runBatchDelete(selectedImages, forceDelete)}
            >
              {t("containers.confirmDelete")}
            </Button>
          </>
        }
      >
        <p>{t("img.batchDeleteConfirm", { n: selectedImages.length })}</p>
        <div className="mt-3 max-h-56 space-y-1.5 overflow-y-auto pr-1">
          {selectedImages.map((img) => (
            <div
              key={img.id}
              className="truncate rounded-ctl border border-edge bg-panel2/40 px-2.5 py-1.5 font-mono text-[11.5px] text-fg2"
              title={img.tags[0] || shortId(img.id)}
            >
              {img.tags[0] || `${shortId(img.id)}（<none>）`}
            </div>
          ))}
        </div>
        <div className="mt-3">
          <Checkbox
            label={t("img.forceDelete")}
            checked={forceDelete}
            onChange={setForceDelete}
          />
        </div>
      </Modal>

      <Modal
        open={exportState !== null}
        title={t("img.exportDialogTitle")}
        onClose={cancelExport}
        footer={
          <Button variant="outline" onClick={cancelExport}>
            {t("img.cancelExport")}
          </Button>
        }
      >
        {exportState && (
          <div className="space-y-3">
            <div
              className="truncate font-mono text-[12px] text-fg"
              title={exportState.label}
            >
              {exportState.label}
            </div>
            {exportState.total != null && exportState.total > 0 ? (
              <>
                <div className="h-1.5 overflow-hidden rounded-full bg-panel2">
                  <div
                    className="h-full rounded-full bg-accent transition-[width] duration-200"
                    style={{
                      width: `${Math.min(
                        100,
                        (exportWritten / exportState.total) * 100,
                      ).toFixed(1)}%`,
                    }}
                  />
                </div>
                <div className="text-[11px] tabular-nums text-fg3">
                  {t("img.exportProgress", {
                    written: formatBytes(exportWritten),
                    total: formatBytes(exportState.total),
                  })}
                </div>
              </>
            ) : (
              <>
                <div className="h-1.5 overflow-hidden rounded-full bg-panel2">
                  <div className="h-full w-1/3 animate-pulse rounded-full bg-accent" />
                </div>
                <div className="text-[11px] tabular-nums text-fg3">
                  {t("img.exportWritten", { written: formatBytes(exportWritten) })}
                </div>
              </>
            )}
            {exportState.dangling && (
              <div className="text-[11px] leading-4 text-warn">
                {t("img.exportDanglingNote")}
              </div>
            )}
          </div>
        )}
      </Modal>

      <Modal
        open={importPath !== null}
        title={t("img.importImage")}
        onClose={closeImport}
        footer={
          <Button variant="outline" onClick={closeImport}>
            {t("img.cancelImport")}
          </Button>
        }
      >
        <div className="break-all font-mono text-[12px] text-fg2">{importPath}</div>
        <div
          ref={importBoxRef}
          className="mt-3 h-44 overflow-auto rounded-ctl border border-edge bg-panel2 p-2.5 font-mono text-[11px] leading-4 text-fg2"
        >
          {importLines.length === 0 ? (
            <div className="text-fg3">
              {isCompressedArchive(importPath ?? "")
                ? t("img.decompressingHint")
                : t("img.uploadingArchive")}
            </div>
          ) : (
            importLines.map((l, i) => (
              <div key={i} className="whitespace-pre-wrap break-all">
                {l}
              </div>
            ))
          )}
        </div>
      </Modal>

      {tagTarget && (
        <TagModal img={tagTarget} onClose={() => setTagTarget(null)} />
      )}
      {tagsView && <TagsModal img={tagsView} onClose={() => setTagsView(null)} />}
      {refsView && (
        <Modal
          open
          title={t("img.refsTitle")}
          onClose={() => setRefsView(null)}
          footer={
            <Button variant="outline" onClick={() => setRefsView(null)}>
              {t("common.close")}
            </Button>
          }
        >
          {/* 镜像标识独立成行：显示短引用（去 registry/命名空间前缀），完整名悬停可见；
              避免全名塞进标题被挤成多行 */}
          <p className="mb-3 flex items-center gap-1.5 text-[12px] text-fg3">
            <span>{t("img.refsImageLabel")}</span>
            <span
              className="min-w-0 truncate font-mono text-fg2"
              title={refsView.tags[0] || refsView.id}
            >
              {imageShortRef(refsView.tags[0] || "") || shortId(refsView.id)}
            </span>
          </p>
          {containersQuery.isLoading ? (
            <div className="flex justify-center py-4">
              <Spinner className="h-5 w-5" />
            </div>
          ) : referencedContainers.length === 0 ? (
            <p className="py-2 text-[12px] text-fg3">{t("img.refsEmpty")}</p>
          ) : (
            <div className="space-y-1">
              {referencedContainers.map((c) => {
                const clickable = !!onOpenContainer;
                return (
                  <button
                    key={c.id}
                    type="button"
                    disabled={!clickable}
                    onClick={() => {
                      setRefsView(null);
                      onOpenContainer?.(c.id);
                    }}
                    title={
                      clickable ? t("img.refsOpenDetail") : undefined
                    }
                    className={`flex w-full items-center justify-between gap-3 rounded-btn bg-panel2 px-2.5 py-1.5 text-left font-mono text-[12px] text-fg2 ${
                      clickable ? "transition-colors hover:bg-hover" : "cursor-default"
                    }`}
                  >
                    <span className="truncate" title={c.name}>
                      {c.name}
                    </span>
                    <StateBadge state={c.state} />
                  </button>
                );
              })}
            </div>
          )}
        </Modal>
      )}
      {pushTarget && (
        <PushModal img={pushTarget} onClose={() => setPushTarget(null)} />
      )}
      {batchPushOpen && (
        <BatchPushModal imgs={pushList} onClose={() => setBatchPushOpen(false)} />
      )}

      <CreateContainerModal
        open={runImage !== null}
        initialImage={runImage ?? ""}
        onClose={() => setRunImage(null)}
      />
    </>
  );
}
