import { Plus, X, type LucideIcon } from "lucide-react";
import type { KeyValueSpec } from "../../types/docker";
import { useT } from "../../lib/i18n";
import { Button, IconButton, Input, cn } from "../../components/ui";

/** 卷/网络名称约束，与后端 conn.rs 的校验一致 */
export const NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;

export function formatDateTime(s: string | null): string {
  if (!s) return "-";
  const t = new Date(s);
  return Number.isNaN(t.getTime()) ? s : t.toLocaleString();
}

/* ---------------------------------------------------------------- */
/* 页内小组件（与 Overview 的 Card/InfoRow/StatCell 同风格）            */
/* ---------------------------------------------------------------- */

export function Panel({
  icon: Icon,
  title,
  extra,
  className,
  children,
}: {
  icon: LucideIcon;
  title: string;
  extra?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <section
      className={cn(
        "flex min-w-0 flex-col overflow-hidden rounded-card border border-edge bg-panel shadow-[var(--app-shadow)]",
        className,
      )}
    >
      <div className="flex shrink-0 items-center gap-1.5 border-b border-edge/60 px-4 py-2.5 text-[12px] font-medium text-fg2 mobile:gap-2">
        <Icon size={13} className="shrink-0 text-fg3 mobile:hidden" />
        <span className="mobile:truncate">{title}</span>
        {extra && (
          <div className="ml-auto flex items-center gap-2 mobile:min-w-0 mobile:shrink">{extra}</div>
        )}
      </div>
      <div className="min-w-0 flex-1 p-4 mobile:p-3">{children}</div>
    </section>
  );
}

export function InfoRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-baseline gap-3 py-[3px]">
      <span className="w-20 shrink-0 text-right text-[12px] text-fg3">{label}</span>
      <span className="min-w-0 flex-1 break-all font-mono text-[12px] text-fg">{value}</span>
    </div>
  );
}

export function StatCell({
  label,
  value,
  sub,
  color,
}: {
  label: string;
  value: string;
  sub?: string;
  color?: string;
}) {
  return (
    <div className="min-w-0 mobile:rounded-2xl mobile:bg-panel2 mobile:p-3.5">
      <div className="flex items-center gap-1.5 text-[12px] text-fg3">
        {color && <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: color }} />}
        {label}
      </div>
      <div className="mt-0.5 truncate text-[16px] font-semibold tabular-nums text-fg mobile:mt-1.5 mobile:text-[20px] mobile:font-bold">
        {value}
      </div>
      {sub && <div className="truncate text-[11px] text-fg3 mobile:mt-0.5">{sub}</div>}
    </div>
  );
}

/** 标签键值对编辑行（与容器创建弹窗的交互一致）。
 *  flex 子项必须 min-w-0：Input 默认最小宽度为内容宽，缺 min-w-0 时值列
 *  会被 placeholder/长值撑出小卡右缘（移动端尤为明显） */
export function KVEditor({
  rows,
  onChange,
}: {
  rows: KeyValueSpec[];
  onChange: (rows: KeyValueSpec[]) => void;
}) {
  const t = useT();
  return (
    <div className="space-y-1.5">
      {rows.map((r, i) => (
        <div key={i} className="flex items-center gap-1.5">
          <Input
            className="h-7 min-w-0 flex-1 font-mono text-[12px] mobile:h-10 mobile:min-w-0 mobile:px-2 mobile:text-[12px]"
            placeholder={t("st.keyPlaceholder")}
            value={r.key}
            onChange={(e) =>
              onChange(rows.map((x, j) => (j === i ? { ...x, key: e.target.value } : x)))
            }
          />
          <Input
            className="h-7 min-w-0 flex-1 font-mono text-[12px] mobile:h-10 mobile:min-w-0 mobile:px-2 mobile:text-[12px]"
            placeholder={t("st.valuePlaceholder")}
            value={r.value}
            onChange={(e) =>
              onChange(rows.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))
            }
          />
          <IconButton
            title={t("st.removeLabel")}
            className="h-8 w-8 shrink-0 mobile:h-10 mobile:w-10"
            onClick={() => onChange(rows.filter((_, j) => j !== i))}
          >
            <X size={13} />
          </IconButton>
        </div>
      ))}
      <Button
        variant="ghost"
        className="h-7 px-2 text-[12px]"
        onClick={() => onChange([...rows, { key: "", value: "" }])}
      >
        <Plus size={13} />
        {t("st.addLabel")}
      </Button>
    </div>
  );
}
