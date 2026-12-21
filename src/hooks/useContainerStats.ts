import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { api } from "../lib/api";
import { useSettings } from "../lib/settings";
import type { ContainerStatSample } from "../types/docker";
import { diffStats } from "../pages/containers/statsDiff";

/** 单容器的卡片展示数据；null = 该项尚无差分数据（卡片隐藏对应行） */
export interface ContainerStats {
  /** 相邻两次采样差分得出；首轮基准采样后为 null */
  cpuPercent: number | null;
  memUsage: number;
  memLimit: number;
  /** 内存占比是绝对值，首轮采样即可展示 */
  memPercent: number;
  rxRate: number | null;
  txRate: number | null;
}

/** 常态轮询间隔：与 Overview 的 host_stats（2s）错开，统计轻量 */
const POLL_MS = 3000;
/** 基准采样后的追平间隔：尽快补出第二轮差分，避免切回卡片视图时空窗过久 */
const FIRST_DIFF_MS = 1200;

/**
 * 批量拉取运行中容器的资源采样并差分成可展示速率。
 * 仅卡片视图激活时启用轮询（enabled）；返回 Map 以容器 id 为键。
 * 内存占比首轮即有；CPU% 与网络速率等第二轮差分出来才有（之前为 null）。
 * 匹配按容器 id（Map）而非顺序——daemon 两次 list 的顺序不保证一致。
 */
export function useContainerStats(enabled: boolean): Map<string, ContainerStats> {
  const qc = useQueryClient();
  const { data: settings } = useSettings();

  // 上次采样（按 id）：差分基准；容器集合变化时作废重来
  const prevRef = useRef<{ at: number; map: Map<string, ContainerStatSample> } | null>(null);
  // 最近一次成功的展示数据：采样失败 / 基准作废的轮次保留旧值，卡片数字不闪烁
  const lastRef = useRef<Map<string, ContainerStats>>(new Map());
  // 是否已产出过差分（驱动追平间隔 → 常态间隔的切换）；出错回落常态间隔，避免高频锤失败命令
  const hasDiffRef = useRef(false);
  const isErrorRef = useRef(false);

  // 离开卡片视图时清基准：回来后重新基准采样，旧样本跨了不可知的时长不可比
  useEffect(() => {
    if (!enabled) {
      prevRef.current = null;
      hasDiffRef.current = false;
    }
  }, [enabled]);

  // 切换连接后计数器属于另一台机器（与 Overview 同一保护），清空基准与缓存
  const connId = settings?.active_connection_id;
  const connRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (connRef.current === undefined) {
      connRef.current = connId;
      return;
    }
    if (connId !== connRef.current) {
      connRef.current = connId;
      prevRef.current = null;
      hasDiffRef.current = false;
      lastRef.current = new Map();
      void qc.invalidateQueries({ queryKey: ["containersStats"] });
    }
  }, [connId, qc]);

  const query = useQuery({
    queryKey: ["containersStats"],
    queryFn: api.containersStats,
    // 无差分数据时用追平间隔尽快补第二轮；出错回落常态间隔，避免高频锤失败命令
    refetchInterval: () => (isErrorRef.current || hasDiffRef.current ? POLL_MS : FIRST_DIFF_MS),
    enabled,
  });
  isErrorRef.current = query.isError;

  const list = enabled ? (query.data ?? []) : [];
  if (enabled && list.length === 0) {
    // 没有运行中容器：稳态，无需追平；基准清掉等下次有容器重新开始
    prevRef.current = null;
    hasDiffRef.current = true;
    if (lastRef.current.size > 0) lastRef.current = new Map();
  } else if (enabled && list.length > 0) {
    const at = query.dataUpdatedAt || Date.now();
    const prev = prevRef.current;
    const sameSet =
      prev !== null &&
      prev.map.size === list.length &&
      list.every((c) => prev.map.has(c.id));
    if (prev && sameSet) {
      const dt = (at - prev.at) / 1000;
      const next = new Map<string, ContainerStats>();
      let anyDiffed = false;
      for (const cur of list) {
        const base = prev.map.get(cur.id)!;
        const delta = diffStats(base, cur, dt);
        if (delta) anyDiffed = true;
        next.set(cur.id, {
          cpuPercent: delta ? delta.cpuPercent : null,
          memUsage: cur.mem_usage,
          memLimit: cur.mem_limit,
          memPercent: cur.mem_percent,
          rxRate: delta ? delta.rxRate : null,
          txRate: delta ? delta.txRate : null,
        });
      }
      if (anyDiffed) hasDiffRef.current = true;
      // 即使个别容器差分失败（计数器回绕等），内存绝对值仍然可用
      lastRef.current = next;
      prevRef.current = { at, map: new Map(list.map((c) => [c.id, c])) };
    } else {
      // 首轮 / 容器集合变化：只做基准；内存绝对值先上卡片，CPU/网络等下轮
      const baseline = new Map<string, ContainerStats>();
      for (const cur of list) {
        baseline.set(cur.id, {
          cpuPercent: null,
          memUsage: cur.mem_usage,
          memLimit: cur.mem_limit,
          memPercent: cur.mem_percent,
          rxRate: null,
          txRate: null,
        });
      }
      lastRef.current = baseline;
      prevRef.current = { at, map: new Map(list.map((c) => [c.id, c])) };
      hasDiffRef.current = false;
    }
  }

  return lastRef.current;
}
