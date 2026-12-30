import { describe, expect, it } from "vitest";
import {
  defaultExportName,
  foldPullProgress,
  initPullSummary,
  pullLayerRows,
  pullSummaryPercent,
  refRegistryDomain,
  resolvePullCredential,
  suggestPushTarget,
  withDefaultNamespace,
} from "./shared";
import type { ImageDto, PullProgress } from "../../types/docker";
import type { RegistryProfile } from "../../types/settings";

function img(id: string, tags: string[]): ImageDto {
  return { id, tags } as ImageDto;
}

describe("defaultExportName", () => {
  it("单镜像按标签命名，非法字符替换为 -", () => {
    expect(defaultExportName([img("abc", ["myrepo/myapp:v1"])])).toBe("myrepo-myapp-v1.tar");
  });

  it("单镜像带 sha256 前缀时剥掉前缀", () => {
    expect(defaultExportName([img("abc", ["sha256:0123abcd.ef"])])).toBe("0123abcd.ef.tar");
  });

  it("无标签单镜像回退镜像 ID", () => {
    expect(defaultExportName([img("0123456789abcdef", [])])).toBe("0123456789ab.tar");
  });

  it("批量导出用日期命名", () => {
    expect(defaultExportName([img("a", ["x:1"]), img("b", ["y:2"])])).toMatch(
      /^docker-images-\d{8}\.tar$/,
    );
  });
});

describe("suggestPushTarget", () => {
  it("带 registry host 时剥掉 host 前缀并拆 tag", () => {
    expect(suggestPushTarget("registry.cn-hangzhou.aliyuncs.com/wylhub/redis:7-alpine")).toEqual({
      repository: "wylhub/redis",
      tag: "7-alpine",
    });
  });

  it("带端口的 host 同样剥掉", () => {
    expect(suggestPushTarget("harbor.local:5000/team/app:v2")).toEqual({
      repository: "team/app",
      tag: "v2",
    });
  });

  it("localhost 视为 host", () => {
    expect(suggestPushTarget("localhost/cache/img")).toEqual({
      repository: "cache/img",
      tag: "latest",
    });
  });

  it("无 host 的官方镜像整体作为仓库名", () => {
    expect(suggestPushTarget("nginx:1.27-alpine")).toEqual({
      repository: "nginx",
      tag: "1.27-alpine",
    });
    expect(suggestPushTarget("myapp")).toEqual({ repository: "myapp", tag: "latest" });
  });

  it("namespace/repo 无 tag 时 tag 回退 latest", () => {
    expect(suggestPushTarget("wylhub/redis")).toEqual({
      repository: "wylhub/redis",
      tag: "latest",
    });
  });
});

const registry = (partial: Partial<RegistryProfile>): RegistryProfile =>
  ({
    id: "r1",
    name: "hub",
    kind: "generic",
    registry: "docker.io",
    username: "u",
    secret_backend: "keyring",
    skip_tls_verify: false,
    created_at: 1,
    ...partial,
  }) as RegistryProfile;

describe("refRegistryDomain", () => {
  it("官方镜像（单段/官方域名前缀缺失）归到 docker.io", () => {
    expect(refRegistryDomain("nginx")).toBe("docker.io");
    expect(refRegistryDomain("nginx:1.27")).toBe("docker.io");
    expect(refRegistryDomain("nginx@sha256:abcd")).toBe("docker.io");
  });

  it("首段形如域名且有多段时取该段", () => {
    expect(refRegistryDomain("registry.cn-hangzhou.aliyuncs.com/wylhub/redis:7")).toBe(
      "registry.cn-hangzhou.aliyuncs.com",
    );
    expect(refRegistryDomain("localhost:5000/app:1")).toBe("localhost:5000");
    expect(refRegistryDomain("harbor.local:8443/proj/app@sha256:abcd")).toBe(
      "harbor.local:8443",
    );
  });
});

describe("resolvePullCredential", () => {
  const registries = [
    registry({ id: "hub", registry: "docker.io" }),
    registry({ id: "harbor", kind: "harbor", registry: "harbor.local:8443" }),
  ];

  it("官方镜像命中 Docker Hub 凭据", () => {
    expect(resolvePullCredential("nginx:latest", registries)?.id).toBe("hub");
  });

  it("带端口域名精确命中对应凭据", () => {
    expect(resolvePullCredential("harbor.local:8443/proj/app", registries)?.id).toBe(
      "harbor",
    );
  });

  it("无匹配凭据时返回 null（匿名拉取）", () => {
    expect(resolvePullCredential("quay.io/foo/bar", registries)).toBeNull();
    expect(resolvePullCredential("nginx", [])).toBeNull();
  });
});

describe("foldPullProgress / pullSummaryPercent / pullLayerRows", () => {
  const ev = (p: Partial<PullProgress>): PullProgress => ({
    status: null,
    id: null,
    progress: null,
    current: null,
    total: null,
    error: null,
    cancelled: false,
    done: false,
    ...p,
  });

  it("各层字节进度聚合求和，百分比按总字节计算", () => {
    const s = initPullSummary();
    foldPullProgress(s, ev({ id: "a", status: "Downloading", current: 100, total: 200 }));
    foldPullProgress(s, ev({ id: "b", status: "Downloading", current: 50, total: 100 }));
    expect(s.current).toBe(150);
    expect(s.total).toBe(300);
    expect(pullSummaryPercent(s)).toBe(50);
  });

  it("同层重复事件按增量累加（current 前进而非覆盖）", () => {
    const s = initPullSummary();
    foldPullProgress(s, ev({ id: "a", status: "Downloading", current: 100, total: 200 }));
    foldPullProgress(s, ev({ id: "a", status: "Downloading", current: 180, total: 200 }));
    expect(s.current).toBe(180);
    expect(s.total).toBe(200);
    expect(pullSummaryPercent(s)).toBe(90);
  });

  it("引擎换阶段（Extracting）从 0 重新计数时覆盖该层累计值", () => {
    const s = initPullSummary();
    foldPullProgress(s, ev({ id: "a", status: "Downloading", current: 200, total: 200 }));
    foldPullProgress(s, ev({ id: "a", status: "Extracting", current: 40, total: 200 }));
    expect(s.current).toBe(40);
    expect(s.total).toBe(200);
    expect(s.layers.get("a")?.status).toBe("Extracting");
  });

  it("无字节事件只刷新层状态文案，不污染字节数", () => {
    const s = initPullSummary();
    foldPullProgress(s, ev({ id: "a", status: "Pulling fs layer" }));
    expect(s.layers.get("a")).toEqual({ status: "Pulling fs layer", current: 0, total: 0 });
    expect(pullSummaryPercent(s)).toBeNull();
    // 重复状态不视为变化
    expect(foldPullProgress(s, ev({ id: "a", status: "Pulling fs layer" }))).toBe(false);
    // 已有字节后状态刷新保留字节累计
    foldPullProgress(s, ev({ id: "a", status: "Downloading", current: 100, total: 200 }));
    foldPullProgress(s, ev({ id: "a", status: "Download complete" }));
    expect(s.layers.get("a")).toEqual({ status: "Download complete", current: 100, total: 200 });
    expect(s.current).toBe(100);
  });

  it("无 id 的整体消息进 lastStatus，重复不刷新", () => {
    const s = initPullSummary();
    expect(foldPullProgress(s, ev({ status: "Downloaded newer image for nginx:latest" }))).toBe(true);
    expect(s.lastStatus).toBe("Downloaded newer image for nginx:latest");
    expect(foldPullProgress(s, ev({ status: "Downloaded newer image for nginx:latest" }))).toBe(false);
  });

  it("total<=0 的字节事件不进字节数（避免除零与假进度），仅按状态行处理", () => {
    const s = initPullSummary();
    foldPullProgress(s, ev({ id: "a", status: "Downloading", current: 0, total: 0 }));
    expect(pullSummaryPercent(s)).toBeNull();
    expect(s.current).toBe(0);
    expect(s.total).toBe(0);
    // 层占位已建立（状态文案可见），但无字节
    expect(s.layers.get("a")).toEqual({ status: "Downloading", current: 0, total: 0 });
  });

  it("pullLayerRows 进行中的层排前且限量，其余折叠计数", () => {
    const s = initPullSummary();
    for (let i = 0; i < 6; i++) {
      // 第 0、2、4 层完成，1、3、5 层进行中
      const cur = i % 2 === 0 ? 100 : 50;
      foldPullProgress(s, ev({ id: `layer-${i}`, status: "Downloading", current: cur, total: 100 }));
    }
    const { rows, hidden } = pullLayerRows(s, 4);
    // 进行中的 3 层排前，再补 1 条已完成层
    expect(rows.map((r) => r.id)).toEqual(["layer-1", "layer-3", "layer-5", "layer-0"]);
    expect(hidden).toBe(2);
    expect(rows[0].current).toBe(50);
  });

  it("层摘要行数 ≤ limit 时 hidden 为 0", () => {
    const s = initPullSummary();
    foldPullProgress(s, ev({ id: "a", status: "Downloading", current: 1, total: 2 }));
    const { rows, hidden } = pullLayerRows(s);
    expect(rows).toHaveLength(1);
    expect(hidden).toBe(0);
  });
});

describe("withDefaultNamespace", () => {
  it("命名空间为空时原样返回", () => {
    expect(withDefaultNamespace("node", "")).toBe("node");
    expect(withDefaultNamespace("node", null)).toBe("node");
    expect(withDefaultNamespace("node", "  ")).toBe("node");
    expect(withDefaultNamespace("wangxiaochun/kuboard", "")).toBe("wangxiaochun/kuboard");
  });

  it("无命名空间的仓库名直接拼为 namespace/repo", () => {
    expect(withDefaultNamespace("node", "wylhub")).toBe("wylhub/node");
    expect(withDefaultNamespace("node", " wylhub ")).toBe("wylhub/node");
    expect(withDefaultNamespace("node", "/wylhub/")).toBe("wylhub/node");
  });

  it("仓库名自带命名空间时替换为默认命名空间（跨 registry 推送，源空间不属于推送账号）", () => {
    // 源 registry.cn-beijing.../wangxiaochun/kuboard → 推送目标 wylhub/kuboard
    expect(withDefaultNamespace("wangxiaochun/kuboard", "wylhub")).toBe("wylhub/kuboard");
    // Harbor 多级路径（project/app/repo）只保留末段作仓库名
    expect(withDefaultNamespace("team/app/service", "wylhub")).toBe("wylhub/service");
    // 源命名空间恰好等于默认命名空间时结果不变
    expect(withDefaultNamespace("wylhub/node", "wylhub")).toBe("wylhub/node");
    expect(withDefaultNamespace("wylhub/team/app", "wylhub")).toBe("wylhub/app");
  });

  it("仓库名为空时返回命名空间本身", () => {
    expect(withDefaultNamespace("", "wylhub")).toBe("wylhub");
    expect(withDefaultNamespace("  ", "wylhub")).toBe("wylhub");
  });
});
