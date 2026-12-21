import { describe, expect, it } from "vitest";
import { MAX_SAMPLE_DT, diffStats } from "./statsDiff";
import type { ContainerStatSample } from "../../types/docker";

function sample(overrides: Partial<ContainerStatSample>): ContainerStatSample {
  return {
    id: "a1b2c3d4e5f6",
    cpu_total: 1_000_000,
    system_cpu: 100_000_000,
    online_cpus: 8,
    mem_usage: 512 * 1024 * 1024,
    mem_limit: 8 * 1024 * 1024 * 1024,
    mem_percent: 6.25,
    net_rx: 1_000_000,
    net_tx: 500_000,
    ...overrides,
  };
}

describe("diffStats", () => {
  it("按 system_cpu 增量与核数差分 CPU%", () => {
    const d = diffStats(
      sample({ cpu_total: 1_000_000, system_cpu: 100_000_000 }),
      sample({ cpu_total: 3_000_000, system_cpu: 116_000_000 }),
      2,
    );
    // 2e6 / 16e6 × 8核 = 100%
    expect(d?.cpuPercent).toBeCloseTo(100, 5);
  });

  it("网络速率 = 字节增量 / 间隔秒", () => {
    const d = diffStats(
      sample({ net_rx: 1_000_000, net_tx: 500_000 }),
      sample({ net_rx: 1_180_000, net_tx: 560_000 }),
      2,
    );
    expect(d?.rxRate).toBeCloseTo(90_000, 5);
    expect(d?.txRate).toBeCloseTo(30_000, 5);
  });

  it("间隔超过上限时返回 null（计数器不可比）", () => {
    expect(diffStats(sample({}), sample({}), MAX_SAMPLE_DT + 0.1)).toBeNull();
  });

  it("间隔为 0 或非有限数时返回 null", () => {
    expect(diffStats(sample({}), sample({}), 0)).toBeNull();
    expect(diffStats(sample({}), sample({}), -2)).toBeNull();
    expect(diffStats(sample({}), sample({}), Number.NaN)).toBeNull();
  });

  it("system_cpu 无增量时 CPU% 按 0 处理，速率照常计算", () => {
    const d = diffStats(
      sample({ system_cpu: 100_000_000 }),
      sample({ cpu_total: 2_000_000, system_cpu: 100_000_000 }),
      2,
    );
    expect(d?.cpuPercent).toBe(0);
    expect(d?.rxRate).toBeCloseTo(0, 5);
  });

  it("容器重启导致计数器回绕（负增量）时按 0 处理", () => {
    const d = diffStats(
      sample({ cpu_total: 5_000_000, net_rx: 2_000_000 }),
      sample({ cpu_total: 1_000, net_rx: 100 }),
      2,
    );
    expect(d?.cpuPercent).toBe(0);
    expect(d?.rxRate).toBe(0);
  });
});
