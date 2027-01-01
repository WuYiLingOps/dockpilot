import { Download, Eraser } from "lucide-react";
import { save } from "@tauri-apps/plugin-dialog";
import { toast } from "sonner";
import { useEffect, useRef, useState } from "react";
import { api } from "../../lib/api";
import { formatBytes } from "../../lib/format";
import { useSettings } from "../../lib/settings";
import { useT } from "../../lib/i18n";
import { cn, Button, CheckDot, Input, Select } from "../ui";

type Stream = "out" | "err";

interface Line {
  text: string;
  stream: Stream;
}

const MAX_LINES = 5000;

/** 容器详情 · 日志 Tab（流式、自动跟随、关键字过滤；默认值来自设置） */
export function LogsView({ id }: { id: string }) {
  const t = useT();
  const { data: settings } = useSettings();
  const [tail, setTail] = useState(() =>
    String(settings?.logs_default_tail ?? 1000),
  );
  const [follow, setFollow] = useState(true);
  const [timestamps, setTimestamps] = useState(
    () => settings?.logs_timestamps ?? false,
  );
  const [filter, setFilter] = useState("");
  const [lines, setLines] = useState<Line[]>([]);
  const [exporting, setExporting] = useState(false);

  const boxRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const pending = useRef<Line | null>(null);

  useEffect(() => {
    setLines([]);
    pending.current = null;
    stick.current = true;

    const push = (chunk: { stream: Stream; data: string }) => {
      const completed: Line[] = [];
      const parts = chunk.data.split("\n");
      parts.forEach((part, i) => {
        const isLast = i === parts.length - 1;
        if (pending.current) {
          pending.current.text += part;
          if (!isLast) {
            completed.push(pending.current);
            pending.current = null;
          }
        } else if (isLast) {
          if (part !== "") pending.current = { text: part, stream: chunk.stream };
        } else {
          completed.push({ text: part, stream: chunk.stream });
        }
      });
      if (completed.length > 0) {
        setLines((prev) => {
          const next = [...prev, ...completed];
          return next.length > MAX_LINES ? next.slice(next.length - MAX_LINES) : next;
        });
      }
    };

    const unsub = api.streamLogs(id, follow, tail, timestamps, push);
    return () => unsub();
  }, [id, follow, tail, timestamps]);

  // 自动滚动到底部（用户上滚时暂停）
  useEffect(() => {
    const el = boxRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [lines]);

  const keyword = filter.trim().toLowerCase();
  const shown = keyword
    ? lines.filter((l) => l.text.toLowerCase().includes(keyword))
    : lines;

  /** 按当前参数（回看行数/时间戳）把日志写入用户选择的文件 */
  const exportLogs = async () => {
    if (exporting) return;
    try {
      const path = await save({
        title: t("logs.exportDialogTitle"),
        defaultPath: `container-${id.slice(0, 12)}.log`,
        filters: [{ name: t("appLog.exportFilterName"), extensions: ["log", "txt"] }],
      });
      if (!path) return;
      setExporting(true);
      const size = await api.exportLogs(id, tail, timestamps, path);
      toast.success(t("appLog.exported", { size: formatBytes(size), path }));
    } catch (e) {
      toast.error(t("appLog.exportFailed", { err: String(e) }));
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* 工具栏：桌面单行；移动端不锁高度（flex-wrap 换行），避免 44px 控件
          溢出 h-10 盒子压到日志区（换行后两行高 ~96px 由内容自然撑开） */}
      <div
        className="flex h-10 shrink-0 flex-wrap items-center gap-3 border-b border-edge bg-panel px-4 mobile:h-auto mobile:min-h-10 mobile:flex-wrap mobile:gap-x-3 mobile:gap-y-1 mobile:px-3 mobile:py-1.5"
        data-no-drag
      >
        <Select
          value={tail}
          onChange={(e) => setTail(e.target.value)}
          className="w-32 mobile:w-28"
        >
          <option value="100">{t("logs.tail", { n: 100 })}</option>
          <option value="1000">{t("logs.tail", { n: 1000 })}</option>
          <option value="5000">{t("logs.tail", { n: 5000 })}</option>
          <option value="10000">{t("logs.tail", { n: 10000 })}</option>
        </Select>
        <button
          type="button"
          role="checkbox"
          aria-checked={follow}
          title={t("appLog.follow")}
          onClick={() => setFollow(!follow)}
          className="inline-flex cursor-pointer select-none items-center gap-1.5 text-[12px] text-fg2 hover:text-fg"
        >
          <CheckDot checked={follow} />
          {t("appLog.follow")}
        </button>
        <button
          type="button"
          role="checkbox"
          aria-checked={timestamps}
          title={t("logs.timestamps")}
          onClick={() => setTimestamps(!timestamps)}
          className="inline-flex cursor-pointer select-none items-center gap-1.5 text-[12px] text-fg2 hover:text-fg"
        >
          <CheckDot checked={timestamps} />
          {t("logs.timestamps")}
        </button>
        <Input
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder={t("appLog.filterPlaceholder")}
          className="ml-auto h-7 w-44 mobile:ml-0 mobile:w-full mobile:flex-1"
        />
        <div className="ml-auto flex items-center gap-1 mobile:ml-0">
          <Button variant="ghost" className="h-7" onClick={() => setLines([])}>
            <Eraser size={14} />
            {t("logs.clear")}
          </Button>
          <Button
            variant="ghost"
            className="h-7"
            title={t("logs.exportTitle")}
            disabled={exporting}
            onClick={() => void exportLogs()}
          >
            <Download size={14} />
            {t("appLog.export")}
          </Button>
        </div>
      </div>

      <div
        ref={boxRef}
        onScroll={() => {
          const el = boxRef.current;
          if (el) {
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
          }
        }}
        className="min-h-0 flex-1 overflow-auto px-4 py-3 font-mono text-[12px] leading-5"
      >
        {shown.length === 0 ? (
          <div className="pt-8 text-center text-fg3">
            {lines.length === 0 ? t("logs.empty") : t("logs.noMatch")}
          </div>
        ) : (
          shown.map((l, i) => (
            <div
              key={i}
              className={cn(
                "whitespace-pre-wrap break-all",
                l.stream === "err" ? "text-err" : "text-fg2",
              )}
            >
              {l.text || " "}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
