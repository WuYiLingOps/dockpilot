import type { ContainerStatSample } from "../../types/docker";

/**
 * 容器页卡片视图的资源差分计算：containers_stats 返回累计计数器
 * （CPU 时间 / 网络字节），速率与占用率由相邻两次采样差分得出，
 * 与 Overview 的 host_stats 差分口径一致。
 */

/** 相邻两次采样的间隔秒数；无效（≤0 或异常大）时差分不可信 */
export const MAX_SAMPLE_DT = 10;

/** 单容器一份差分结果；首采样前或间隔无效时为 null（卡片隐藏对应行） */
export interface StatDelta {
  /** 相对整机 CPU 的百分比（0-100+，可超 100 仅在计数器异常时） */
  cpuPercent: number;
  /** 网络接收速率 B/s */
  rxRate: number;
  /** 网络发送速率 B/s */
  txRate: number;
}

/**
 * 两份采样差分出 CPU% 与网络速率。
 * 容器集合变化（启停）时计数器不可比，返回 null（调用方应清基准、下轮再算）；
 * system_cpu 无增量（刚启动 / 内核未刷新）时 CPU% 按 0 处理，速率照常计算。
 */
export function diffStats(
  prev: ContainerStatSample,
  cur: ContainerStatSample,
  dtSeconds: number,
): StatDelta | null {
  if (!Number.isFinite(dtSeconds) || dtSeconds <= 0 || dtSeconds > MAX_SAMPLE_DT) return null;

  const sysDelta = cur.system_cpu - prev.system_cpu;
  const cpuDelta = cur.cpu_total - prev.cpu_total;
  // 计数器可能因容器重启回绕：负增量视为不可比
  const cpuPercent =
    sysDelta > 0 && cpuDelta >= 0 ? (cpuDelta / sysDelta) * cur.online_cpus * 100 : 0;

  const rxDelta = cur.net_rx - prev.net_rx;
  const txDelta = cur.net_tx - prev.net_tx;
  const rxRate = rxDelta >= 0 ? rxDelta / dtSeconds : 0;
  const txRate = txDelta >= 0 ? txDelta / dtSeconds : 0;

  return { cpuPercent, rxRate, txRate };
}
