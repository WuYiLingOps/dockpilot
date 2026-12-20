import { t } from "./i18n";
import type { PortDto } from "../types/docker";

/** 多行错误消息取首行短原因：完整原因与操作指引在日志、悬停提示或引导页中查看 */
export function firstLine(s: string): string {
  return s.split("\n", 1)[0]?.trim() || s;
}

export function formatBytes(n: number, digits = 1): string {
  if (!Number.isFinite(n) || n < 0) return "-";
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(i === 0 ? 0 : digits)} ${units[i]}`;
}

export function timeAgo(unixSeconds: number): string {
  if (!unixSeconds) return "-";
  const diff = Date.now() / 1000 - unixSeconds;
  const m = Math.floor(diff / 60);
  if (m < 1) return t("format.justNow");
  if (m < 60) return t("format.minAgo", { n: m });
  const h = Math.floor(m / 60);
  if (h < 24) return t("format.hourAgo", { n: h });
  const d = Math.floor(h / 24);
  if (d < 30) return t("format.dayAgo", { n: d });
  const mo = Math.floor(d / 30);
  if (mo < 12) return t("format.monthAgo", { n: mo });
  return t("format.yearAgo", { n: Math.floor(mo / 12) });
}

export function shortId(id: string): string {
  return id ? id.slice(0, 12) : "-";
}

/** CPU 核数展示：去掉多余的尾零（1.5 → "1.5 核"，2 → "2 核"） */
export function formatCores(cores: number): string {
  if (!Number.isFinite(cores) || cores <= 0) return "-";
  const n = Number(cores.toFixed(2));
  return t(n === 1 ? "format.coreOne" : "format.cores", { n });
}

/** RFC3339 时间字符串（卷/网络/构建缓存的 created 字段）转 unix 秒；无效时返回 0（timeAgo 显示 "-"） */
export function rfc3339ToUnix(s: string | null | undefined): number {
  if (!s) return 0;
  const t = Date.parse(s);
  return Number.isNaN(t) ? 0 : Math.floor(t / 1000);
}

/**
 * 依据镜像引用的路径前缀归组（registry/命名空间），用于来源筛选：
 *   goharbor/harbor-core:v2.13.2                          → "goharbor"
 *   registry.cn-hangzhou.aliyuncs.com/wylhub/redis:7-alpine → "registry.cn-hangzhou.aliyuncs.com/wylhub"
 *   nginx:1.27-alpine（无前缀，Docker Hub 官方）             → "docker.io"
 *   无标签（悬空镜像）                                      → "<none>"
 */
export function imageGroup(imageRef: string | undefined): string {
  if (!imageRef) return "<none>";
  const parts = imageRef.split("/");
  return parts.length === 1 ? "docker.io" : parts.slice(0, -1).join("/");
}

/** imageGroup 返回值的展示名 */
export function imageGroupLabel(group: string): string {
  if (group === "docker.io") return t("format.groupDockerHub");
  if (group === "<none>") return t("format.groupDangling");
  return group;
}

/**
 * 镜像引用的短展示名：去掉 registry/命名空间前缀，只留「仓库名:标签」。
 *   registry.cn-hangzhou.aliyuncs.com/wylhub/redis:7-alpine → redis:7-alpine
 *   goharbor/harbor-core:v2.13.2                            → harbor-core:v2.13.2
 *   nginx:1.27-alpine                                       → nginx:1.27-alpine
 * 完整引用请保留在 title/详情等处展示。
 */
export function imageShortRef(ref: string): string {
  const slash = ref.lastIndexOf("/");
  return slash === -1 ? ref : ref.slice(slash + 1);
}

export function formatPorts(ports: PortDto[]): string {
  if (!ports.length) return "-";
  const parts = ports.map((p) => {
    if (p.public_port != null) {
      return `${p.ip || "0.0.0.0"}:${p.public_port}→${p.private_port}${
        p.proto ? `/${p.proto}` : ""
      }`;
    }
    return `${p.private_port}${p.proto ? `/${p.proto}` : ""}`;
  });
  const shown = parts.slice(0, 3).join(", ");
  return parts.length > 3 ? t("format.portsMore", { shown, n: parts.length }) : shown;
}

/**
 * 判断导入文件是否为压缩归档（.tar.gz/.tgz/.tar.bz2/.tar.xz/.tar.zst 及
 * 单段压缩扩展名）。压缩归档的 docker load 在 daemon 侧多一个解压阶段，
 * 首层进度出现前上传耗时明显更长，用于在导入弹窗给出针对性提示。
 */
export function isCompressedArchive(path: string): boolean {
  const ext = path.slice(path.lastIndexOf(".")).toLowerCase();
  return [".gz", ".tgz", ".bz2", ".xz", ".zst", ".zstd"].includes(ext);
}

/**
 * 容器是否属于「运行中」一侧：running/restarting/paused。
 * 口径与后端 sort_containers 的 rank 0+1 分组一致（src-tauri containers.rs），
 * 其余状态（exited/created/dead/removing）归「未运行」。
 */
export function isRunningLike(state: string): boolean {
  return ["running", "restarting", "paused"].includes(state);
}
