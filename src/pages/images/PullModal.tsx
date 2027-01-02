import { useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Download, XCircle } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { useT } from "../../lib/i18n";
import { api } from "../../lib/api";
import { formatBytes } from "../../lib/format";
import { useRegistries } from "../../lib/registries";
import {
  foldPullProgress,
  initPullSummary,
  pullLayerRows,
  pullSummaryPercent,
  refRegistryDomain,
  resolvePullCredential,
} from "./shared";
import type { PullSummary } from "./shared";
import { Button, Input, Modal, Spinner } from "../../components/ui";

export function PullModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const [image, setImage] = useState("");
  const [running, setRunning] = useState(false);
  const [summary, setSummary] = useState<PullSummary | null>(null);
  const [result, setResult] = useState<"ok" | "error" | "cancelled" | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  // 聚合状态放 ref 原地归并（每层/每字节事件都 setState 会造成无谓重渲染），
  // 快照 state 仅用于触发渲染
  const summaryRef = useRef<PullSummary | null>(null);
  const cancelRef = useRef<(() => void) | null>(null);

  const { data: registries } = useRegistries();
  const name = image.trim();
  // 凭据提示：按镜像引用的 registry 域名自动匹配（与后端拉取行为一致）
  const credential = registries && name ? resolvePullCredential(name, registries) : null;
  const domain = name ? refRegistryDomain(name) : null;

  const percent = summary ? pullSummaryPercent(summary) : null;
  // 拉取中且尚无字节数（等待 manifest / 校验阶段）：转圈 + 状态文案，避免"卡死"观感
  const indeterminate = running && percent == null;

  // 层摘要：下载/解压中的层排前，最多 4 条，其余折叠为计数
  const { rows: layerRows, hidden: hiddenLayers } = useMemo(
    () => (summary ? pullLayerRows(summary) : { rows: [], hidden: 0 }),
    [summary],
  );

  useEffect(() => () => cancelRef.current?.(), []);

  const start = () => {
    const ref = image.trim();
    if (!ref || running) return;
    setRunning(true);
    setResult(null);
    setErrorMsg(null);
    const s = initPullSummary();
    summaryRef.current = s;
    setSummary({ ...s, layers: new Map(s.layers) });
    cancelRef.current = api.pullImage(ref, (p) => {
      const cur = summaryRef.current;
      if (cur && foldPullProgress(cur, p)) {
        // 快照触发重渲染（Map 原地更新，React 需新对象感知变化）
        setSummary({ ...cur, layers: new Map(cur.layers) });
      }
      if (p.done) {
        setRunning(false);
        cancelRef.current = null;
        if (p.cancelled) {
          setResult("cancelled");
          toast.info(t("img.pullCancelled"));
        } else if (p.error) {
          setResult("error");
          setErrorMsg(p.error);
          toast.error(t("img.pullFailed", { err: p.error }));
        } else {
          setResult("ok");
          toast.success(t("img.pullDone"));
          void qc.invalidateQueries({ queryKey: ["images"] });
          void qc.invalidateQueries({ queryKey: ["dockerInfo"] });
        }
      }
    });
  };

  const cancel = () => {
    cancelRef.current?.();
    cancelRef.current = null;
  };

  const close = () => {
    if (running) cancelRef.current?.();
    cancelRef.current = null;
    setRunning(false);
    setSummary(null);
    setResult(null);
    setErrorMsg(null);
    setImage("");
    onClose();
  };

  const statusLine = summary?.lastStatus ?? (running ? t("img.pullingStart", { name }) : null);

  const resultIcon =
    result === "error" ? (
      <XCircle size={16} className="shrink-0 text-err" />
    ) : result === "cancelled" ? (
      <XCircle size={16} className="shrink-0 text-fg3" />
    ) : (
      <CheckCircle2 size={16} className="shrink-0 text-ok" />
    );

  const resultLabel =
    result === "ok"
      ? t("img.pullDone")
      : result === "error"
        ? t("img.pullFailed", { err: errorMsg ?? "" })
        : t("img.pullCancelled");

  return (
    <Modal
      open={open}
      title={t("img.pullTitle")}
      icon={<Download size={18} />}
      size="sm"
      onClose={close}
      footer={
        <>
          <Button variant="outline" onClick={close}>
            {t("common.close")}
          </Button>
          {running ? (
            <Button variant="outline" onClick={cancel} className="gap-1.5">
              <Spinner className="h-3 w-3" />
              {t("common.cancel")}
            </Button>
          ) : (
            <Button variant="primary" disabled={!image.trim()} onClick={start}>
              {t("img.startPull")}
            </Button>
          )}
        </>
      }
    >
      <p className="text-[12px] leading-5 text-fg2 mobile:text-[13px]">{t("img.pullIntro")}</p>
      <Input
        value={image}
        onChange={(e) => setImage(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && start()}
        placeholder={t("img.pullPlaceholder")}
        disabled={running}
        className="mt-3 w-full font-mono"
        autoFocus
      />
      {name && (
        <div className="mt-2 text-[11px] leading-4 text-fg3">
          {credential
            ? t("img.usingCredential", { name: credential.name, registry: credential.registry })
            : domain !== "docker.io" &&
              t("img.privateRepoHint", { domain: domain ?? "" })}
        </div>
      )}

      {/* 进度区常驻（空态占位）：弹窗高度固定，拉取开始/结束不跳动 */}
      <div className="mt-3 rounded-ctl border border-edge bg-panel2 p-3">
        {running || result ? (
          <>
            {/* 主进度区：确定进度显示百分比 + 字节数；未确定显示转圈 + 最新状态 */}
            <div className="flex items-center gap-2.5">
              {running ? (
                <Spinner className="h-4 w-4 shrink-0" color="border-accent" />
              ) : (
                resultIcon
              )}
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline justify-between gap-2">
                  <span
                    className={
                      "truncate text-[12px] font-medium " +
                      (result === "error" ? "text-err" : "text-fg")
                    }
                  >
                    {running
                      ? indeterminate
                        ? t("img.pulling")
                        : t("img.pullingWithPercent", { percent: percent ?? 0 })
                      : result
                        ? resultLabel
                        : ""}
                  </span>
                  {percent != null && running && (
                    <span className="shrink-0 font-mono text-[11px] text-fg3">
                      {formatBytes(summary?.current ?? 0)} / {formatBytes(summary?.total ?? 0)}
                    </span>
                  )}
                </div>
                {statusLine && running && (
                  <div className="mt-0.5 truncate font-mono text-[11px] text-fg3">{statusLine}</div>
                )}
              </div>
            </div>

            {/* 进度条：运行中跟踪字节进度（未确定阶段 8% 缓动占位）；结束后按结果定格 */}
            <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-edge">
              <div
                className={
                  "h-full rounded-full transition-[width] duration-300 " +
                  (result === "error" || result === "cancelled" ? "bg-fg3/40" : "bg-accent")
                }
                style={{
                  width:
                    result === "ok"
                      ? "100%"
                      : running && percent != null
                        ? `${percent}%`
                        : running
                          ? "8%"
                          : "100%",
                }}
              />
            </div>

            {/* 活跃层摘要：下载/解压中的层排前，替代原日志刷屏；4 行定高防跳动 */}
            {running && layerRows.length > 0 && (
              <div className="mt-2.5 space-y-1 border-t border-edge pt-2.5">
                {layerRows.map((l) => {
                  const pct = l.total > 0 ? Math.min(100, Math.round((l.current / l.total) * 100)) : null;
                  return (
                    <div key={l.id} className="flex items-center gap-2 font-mono text-[11px]">
                      <span className="w-14 shrink-0 truncate text-fg3 mobile:w-10" title={l.id}>
                        {l.id}
                      </span>
                      <span className="w-20 shrink-0 truncate text-fg2 mobile:w-16">{l.status}</span>
                      <div className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-edge">
                        <div
                          className="h-full rounded-full bg-accent/70 transition-[width] duration-300"
                          style={{ width: pct != null ? `${pct}%` : "8%" }}
                        />
                      </div>
                      <span className="w-24 shrink-0 text-right text-fg3 mobile:w-20">
                        {pct != null ? `${formatBytes(l.current)} / ${formatBytes(l.total)}` : ""}
                      </span>
                    </div>
                  );
                })}
                {hiddenLayers > 0 && (
                  <div className="text-[11px] text-fg3">
                    {t("img.pullMoreLayers", { n: hiddenLayers })}
                  </div>
                )}
              </div>
            )}

            {/* 失败详情（含后端附加的可操作提示） */}
            {result === "error" && errorMsg && (
              <div className="mt-2.5 break-all border-t border-edge pt-2.5 font-mono text-[11px] leading-4 text-err">
                {errorMsg}
              </div>
            )}
          </>
        ) : (
          /* 空态占位：与有内容时同构（图标行 + 进度条 + 4 行层区），保证切换零高度变化 */
          <div className="text-fg3/60">
            <div className="flex items-center gap-2.5">
              <div className="h-4 w-4 shrink-0 rounded-full border-2 border-edge-strong" />
              <div className="text-[12px]">{t("img.pullIdleHint")}</div>
            </div>
            <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-edge">
              <div className="h-full w-full rounded-full bg-edge" />
            </div>
            <div className="mt-2.5 space-y-1 border-t border-edge pt-2.5">
              {Array.from({ length: 4 }, (_, i) => (
                <div key={i} className="flex h-4 items-center gap-2 font-mono text-[11px]">
                  <span className="w-14 shrink-0 truncate mobile:w-10">{t("img.pullIdleLayer")}</span>
                  <span className="w-20 shrink-0 truncate mobile:w-16">{t("img.pullIdleLayer")}</span>
                  <div className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-edge">
                    <div className="h-full w-0 rounded-full" />
                  </div>
                  <span className="w-24 shrink-0 mobile:w-20" />
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
