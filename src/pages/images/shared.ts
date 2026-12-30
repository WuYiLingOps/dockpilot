import { shortId } from "../../lib/format";
import type { ImageDto, PullProgress } from "../../types/docker";
import type { RegistryProfile } from "../../types/settings";

/** 保存对话框默认文件名：单镜像按标签生成（非法字符转 -），批量用日期 */
export function defaultExportName(imgs: ImageDto[]): string {
  if (imgs.length === 1) {
    const base = (imgs[0].tags[0] || shortId(imgs[0].id))
      .replace(/^sha256:/, "")
      .replace(/[^a-zA-Z0-9._-]+/g, "-");
    return `${base}.tar`;
  }
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `docker-images-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}.tar`;
}

/** 从本地镜像引用推导推送目标建议：去掉与已知仓库一致的 host 前缀，拆出 tag */
export function suggestPushTarget(reference: string): { repository: string; tag: string } {
  const colon = reference.lastIndexOf(":");
  const hasTag = colon > reference.lastIndexOf("/") && colon >= 0;
  const repo = hasTag ? reference.slice(0, colon) : reference;
  const t = hasTag ? reference.slice(colon + 1) : "latest";
  const segments = repo.split("/");
  // 首段形如域名（含 . 或 : 端口 或 localhost）时视为 registry host，去掉后作为仓库名
  const first = segments[0] ?? "";
  const hostLike = segments.length > 1 && (first.includes(".") || first.includes(":") || first === "localhost");
  const repository = hostLike ? segments.slice(1).join("/") : repo;
  return { repository: repository || repo, tag: t || "latest" };
}

/** 推送目标预填：凭据默认命名空间 + 仓库名（`ns/repo`）。
 * 仓库名自带命名空间时（如源镜像 `wangxiaochun/kuboard`）替换为默认命名空间（`wylhub/kuboard`）——
 * 跨 registry 推送时源命名空间通常属于源账号，默认命名空间才是推送账号的目标空间；
 * 无默认命名空间 → 原样返回；多级路径（Harbor `project/app`）只取最后一段作仓库名 */
export function withDefaultNamespace(repository: string, namespace: string | null | undefined): string {
  const ns = (namespace ?? "").trim().replace(/^\/+|\/+$/g, "");
  if (!ns) return repository;
  const segments = repository.trim().split("/").filter(Boolean);
  if (segments.length === 0) return ns;
  // 末段 = 实际仓库名（kuboard）；前面的段视为源命名空间/项目，整体替换
  return `${ns}/${segments[segments.length - 1]}`;
}

const HUB_HOSTS = new Set(["docker.io", "index.docker.io", "registry-1.docker.io"]);

/** 与后端 ref_registry_domain 同规则：提取镜像引用的 registry 域名（无域名前缀 = Docker Hub 官方镜像） */
export function refRegistryDomain(reference: string): string {
  const name = reference.split("@")[0] ?? reference;
  const segments = name.split("/");
  const first = segments[0] ?? "";
  return segments.length > 1 &&
    (first.includes(".") || first.includes(":") || first === "localhost")
    ? first
    : "docker.io";
}

function sameRegistry(a: string, b: string): boolean {
  const na = a.trim().toLowerCase();
  const nb = b.trim().toLowerCase();
  if (HUB_HOSTS.has(na) && HUB_HOSTS.has(nb)) return true;
  return na === nb;
}

/** 拉取将自动使用的凭据：按镜像引用的 registry 域名匹配已保存凭据（无匹配 = 匿名拉取） */
export function resolvePullCredential(
  reference: string,
  registries: RegistryProfile[],
): RegistryProfile | null {
  const domain = refRegistryDomain(reference);
  return registries.find((r) => sameRegistry(r.registry, domain)) ?? null;
}

/* ------------------------------------------------------------------ */
/* 拉取进度聚合 — 把引擎逐层推送的进度事件归并为单一百分比 + 层摘要，    */
/* 替代原日志刷屏（纯函数，可单测）                                     */
/* ------------------------------------------------------------------ */

/** 单层滚动状态：按层 id 归并进度事件 */
export interface PullLayerState {
  status: string;
  current: number;
  total: number;
}

/** 一次拉取会话的聚合状态：字节各层求和（Downloading/Extracting 阶段引擎提供 current/total） */
export interface PullSummary {
  layers: Map<string, PullLayerState>;
  current: number;
  total: number;
  /** 无层 id 的整体消息（如 "Downloaded newer image…"），取最新一条 */
  lastStatus: string | null;
}

export function initPullSummary(): PullSummary {
  return { layers: new Map(), current: 0, total: 0, lastStatus: null };
}

/** 归并一条进度事件到聚合状态（原地更新）；返回是否产生变化（避免无关事件触发重渲染） */
export function foldPullProgress(s: PullSummary, p: PullProgress): boolean {
  if (p.id) {
    if (p.current != null && p.total != null && p.total > 0) {
      const prev = s.layers.get(p.id);
      const before = prev ? prev.current : 0;
      // 引擎按阶段（Downloading/Extracting）各自从 0 计数：直接覆盖该层累计值
      s.layers.set(p.id, {
        status: p.status ?? prev?.status ?? "",
        current: p.current,
        total: p.total,
      });
      s.current += p.current - before;
      s.total = [...s.layers.values()].reduce((acc, l) => acc + l.total, 0);
      return true;
    }
    // 无字节进度的状态行（Pulling fs layer / Verifying / Complete 等）只刷新该层状态文案
    const prev = s.layers.get(p.id);
    if (p.status && (!prev || prev.status !== p.status)) {
      s.layers.set(p.id, {
        status: p.status,
        current: prev?.current ?? 0,
        total: prev?.total ?? 0,
      });
      return true;
    }
    return false;
  }
  if (p.status && p.status !== s.lastStatus) {
    s.lastStatus = p.status;
    return true;
  }
  return false;
}

/** 聚合进度百分比：总字节未知（尚无任何带 total 的事件）时返回 null（前端转圈） */
export function pullSummaryPercent(s: PullSummary): number | null {
  if (s.total <= 0) return null;
  return Math.min(100, Math.round((s.current / s.total) * 100));
}

/** 层摘要行：进行中（有字节且未到总量）的排前，其余按出现序跟随；limit 之外折叠为计数 */
export function pullLayerRows(
  s: PullSummary,
  limit = 4,
): { rows: Array<{ id: string } & PullLayerState>; hidden: number } {
  const all = [...s.layers.entries()].map(([id, l]) => ({ id, ...l }));
  const active = all.filter((r) => r.total > 0 && r.current < r.total);
  const rest = all.filter((r) => !(r.total > 0 && r.current < r.total));
  const rows = [...active, ...rest].slice(0, limit);
  return { rows, hidden: Math.max(0, all.length - rows.length) };
}
