/**
 * 移动端示例数据（调试辅助）：Android 且未配置任何连接时，真实 IPC 全部不可达，
 * 页面只会停在「无法连接」引导层，无法走查 UI。这里提供一套与桌面浏览器预览
 * （public/tauri-mock.js）同口径的只读示例数据，api 层按方法覆盖回落，
 * 让列表/详情/图表在无连接时也有内容可看，方便移动端布局调试。
 *
 * 边界：
 * - 仅覆盖只读查询；写操作（启停/删除/创建等）仍走真实 IPC，失败即弹错误提示，
 *   不会把示例数据误当成真实资源。
 * - 判定条件 platform === "android" && settings.connections.length === 0，
 *   由 api.ts 在每次调用时惰性求值（缓存 settings 查询结果，避免重复 IPC）。
 * - 一旦配置了连接，全部方法立即回到真实数据，示例数据不再参与。
 */

import type {
  ContainerDto,
  ContainerStatSample,
  DockerInfoDto,
  HostStatsDto,
  ImageDto,
  NetworkDto,
  SystemDfDto,
  VolumeDto,
} from "../types/docker";
import type { DiskUsageDto } from "../types/daemon";
import type { ComposeProjectDto } from "../types/compose";

const now = Math.floor(Date.now() / 1000);

export const demoContainers: ContainerDto[] = [
  {
    id: "a1b2c3d4e5f6789012345678901234567890abcd",
    name: "redis-prod",
    image: "registry.cn-hangzhou.aliyuncs.com/wylhub/redis:7-alpine",
    state: "running",
    status: "Up 51 minutes",
    health: null,
    created: now - 3600,
    ports: [{ ip: "0.0.0.0", private_port: 6379, public_port: 6379, proto: "tcp" }],
    compose_project: null,
    compose_service: null,
  },
  {
    id: "b2c3d4e5f6a7789012345678901234567890abcd",
    name: "pg-prod",
    image: "registry.cn-hangzhou.aliyuncs.com/wylhub/postgres:17-alpine",
    state: "running",
    status: "Up 53 minutes",
    health: null,
    created: now - 3600 * 2,
    ports: [{ ip: "0.0.0.0", private_port: 5432, public_port: 5432, proto: "tcp" }],
    compose_project: null,
    compose_service: null,
  },
  {
    id: "c3d4e5f6a7b8789012345678901234567890abcd",
    name: "nexus3",
    image: "registry.cn-hangzhou.aliyuncs.com/wylhub/nexus3:3.93.2",
    state: "running",
    status: "Up 2 days (unhealthy)",
    health: "unhealthy",
    created: now - 3600 * 50,
    ports: [{ ip: "0.0.0.0", private_port: 8081, public_port: 8081, proto: "tcp" }],
    compose_project: null,
    compose_service: null,
  },
  {
    id: "d4e5f6a7b8c9789012345678901234567890abcd",
    name: "jellyfin",
    image: "registry.cn-hangzhou.aliyuncs.com/wylhub/jellyfin:latest",
    state: "running",
    status: "Up 5 days (healthy)",
    health: "healthy",
    created: now - 3600 * 120,
    ports: [{ ip: "0.0.0.0", private_port: 8096, public_port: 8096, proto: "tcp" }],
    compose_project: null,
    compose_service: null,
  },
  {
    id: "e5f6a7b8c9d0789012345678901234567890abcd",
    name: "dpanel",
    image: "dpanel/dpanel:latest",
    state: "exited",
    status: "Exited (0) 3 days ago",
    health: null,
    created: now - 3600 * 200,
    ports: [],
    compose_project: null,
    compose_service: null,
  },
  {
    id: "f6a7b8c9d0e1789012345678901234567890abcd",
    name: "myapp-stack-web-1",
    image: "nginx:1.27-alpine",
    state: "running",
    status: "Up 20 minutes",
    health: null,
    created: now - 3600 * 3,
    ports: [{ ip: "0.0.0.0", private_port: 80, public_port: 8080, proto: "tcp" }],
    compose_project: "myapp-stack",
    compose_service: "web",
  },
  {
    id: "a7b8c9d0e1f2789012345678901234567890abcd",
    name: "myapp-stack-api-1",
    image: "registry.cn-hangzhou.aliyuncs.com/wylhub/gin-vue3-blog:latest",
    state: "running",
    status: "Up 20 minutes",
    health: null,
    created: now - 3600 * 3,
    ports: [{ ip: "0.0.0.0", private_port: 8080, public_port: 8081, proto: "tcp" }],
    compose_project: "myapp-stack",
    compose_service: "api",
  },
  {
    id: "b8c9d0e1f2a3789012345678901234567890abcd",
    name: "myapp-stack-db-1",
    image: "registry.cn-hangzhou.aliyuncs.com/wylhub/postgres:17-alpine",
    state: "exited",
    status: "Exited (0) 8 minutes ago",
    health: null,
    created: now - 3600 * 3,
    ports: [],
    compose_project: "myapp-stack",
    compose_service: "db",
  },
];

export const demoImages: ImageDto[] = [
  { id: "sha256:1111222233334444555566667777888899990000aaaabbbbccccddddeeeeffff", tags: ["goharbor/harbor-core:v2.13.2"], size: 409_000_000, created: now - 86400 * 3, container_count: 0, used_by: [] },
  { id: "sha256:222233334444555566667777888899990000aaaabbbbccccddddeeeeffff1111", tags: ["goharbor/harbor-db:v2.13.2"], size: 566_000_000, created: now - 86400 * 3, container_count: 0, used_by: [] },
  { id: "sha256:33334444555566667777888899990000aaaabbbbccccddddeeeeffff11112222", tags: ["registry.cn-hangzhou.aliyuncs.com/wylhub/redis:7-alpine"], size: 34_100_000, created: now - 86400 * 5, container_count: 1, used_by: ["redis-prod"] },
  { id: "sha256:4444555566667777888899990000aaaabbbbccccddddeeeeffff111122223333", tags: ["registry.cn-hangzhou.aliyuncs.com/wylhub/postgres:17-alpine"], size: 399_000_000, created: now - 86400 * 30, container_count: 2, used_by: ["pg-prod", "myapp-stack-db-1"] },
  { id: "sha256:555566667777888899990000aaaabbbbccccddddeeeeffff1111222233334444", tags: ["registry.cn-hangzhou.aliyuncs.com/wylhub/nexus3:3.93.2"], size: 1_130_000_000, created: now - 86400 * 30, container_count: 1, used_by: ["nexus3"] },
  { id: "sha256:66667777888899990000aaaabbbbccccddddeeeeffff11112222333344445555", tags: ["registry.cn-hangzhou.aliyuncs.com/wylhub/jellyfin:latest"], size: 1_050_000_000, created: now - 86400 * 60, container_count: 1, used_by: ["jellyfin"] },
  { id: "sha256:7777888899990000aaaabbbbccccddddeeeeffff111122223333444455556666", tags: ["nginx:1.27-alpine"], size: 43_200_000, created: now - 86400 * 5, container_count: 1, used_by: ["myapp-stack-web-1"] },
  { id: "sha256:888899990000aaaabbbbccccddddeeeeffff1111222233334444555566667777", tags: [], size: 88_500_000, created: now - 86400 * 90, container_count: 0, used_by: [] },
];

export const demoVolumes: VolumeDto[] = [
  { name: "pgdata", driver: "local", scope: "local", mountpoint: "/var/lib/docker/volumes/pgdata/_data", created: new Date((now - 86400 * 30) * 1000).toISOString(), size: 28.2 * 1024 * 1024, ref_count: 2, in_use: true, used_by: ["pg-prod", "myapp-stack-db-1"], labels: [] },
  { name: "nexus-data", driver: "local", scope: "local", mountpoint: "/var/lib/docker/volumes/nexus-data/_data", created: new Date((now - 86400 * 60) * 1000).toISOString(), size: 5.1 * 1024 * 1024, ref_count: 1, in_use: true, used_by: ["nexus3"], labels: [] },
  { name: "jellyfin-config", driver: "local", scope: "local", mountpoint: "/var/lib/docker/volumes/jellyfin-config/_data", created: new Date((now - 86400 * 120) * 1000).toISOString(), size: 2.17 * 1024 * 1024, ref_count: 1, in_use: true, used_by: ["jellyfin"], labels: [] },
  { name: "backup-tmp", driver: "local", scope: "local", mountpoint: "/var/lib/docker/volumes/backup-tmp/_data", created: new Date((now - 86400 * 9) * 1000).toISOString(), size: 187 * 1024 * 1024, ref_count: 0, in_use: false, used_by: [], labels: [] },
  { name: "old-cache", driver: "local", scope: "local", mountpoint: "/var/lib/docker/volumes/old-cache/_data", created: new Date((now - 86400 * 45) * 1000).toISOString(), size: 27.4 * 1024 * 1024, ref_count: 0, in_use: false, used_by: [], labels: [] },
];

export const demoNetworks: NetworkDto[] = [
  {
    id: "f1e2d3c4b5a6" + "0".repeat(52),
    name: "bridge",
    driver: "bridge",
    scope: "local",
    internal: false,
    attachable: false,
    enable_ipv6: false,
    created: new Date((now - 86400 * 90) * 1000).toISOString(),
    subnet: "172.17.0.0/16",
    gateway: "172.17.0.1",
    built_in: true,
    labels: [],
    containers: [
      { name: "redis-prod", id: demoContainers[0].id, ipv4: "172.17.0.2/16", mac: "02:42:ac:11:00:02" },
      { name: "pg-prod", id: demoContainers[1].id, ipv4: "172.17.0.3/16", mac: "02:42:ac:11:00:03" },
    ],
  },
  {
    id: "a9b8c7d6e5f4" + "0".repeat(52),
    name: "host",
    driver: "host",
    scope: "local",
    internal: false,
    attachable: false,
    enable_ipv6: false,
    created: new Date((now - 86400 * 90) * 1000).toISOString(),
    subnet: null,
    gateway: null,
    built_in: true,
    labels: [],
    containers: [],
  },
  {
    id: "102030405060" + "0".repeat(52),
    name: "none",
    driver: "null",
    scope: "local",
    internal: false,
    attachable: false,
    enable_ipv6: false,
    created: new Date((now - 86400 * 90) * 1000).toISOString(),
    subnet: null,
    gateway: null,
    built_in: true,
    labels: [],
    containers: [],
  },
  {
    id: "c0ffee00dead" + "0".repeat(52),
    name: "myapp-stack_default",
    driver: "bridge",
    scope: "local",
    internal: false,
    attachable: false,
    enable_ipv6: false,
    created: new Date((now - 86400 * 3) * 1000).toISOString(),
    subnet: "172.18.0.0/16",
    gateway: "172.18.0.1",
    built_in: false,
    labels: [{ key: "com.docker.compose.project", value: "myapp-stack" }],
    containers: [
      { name: "myapp-stack-web-1", id: demoContainers[5].id, ipv4: "172.18.0.2/16", mac: "02:42:ac:12:00:02" },
      { name: "myapp-stack-api-1", id: demoContainers[6].id, ipv4: "172.18.0.3/16", mac: "02:42:ac:12:00:03" },
    ],
  },
];

export const demoDockerInfo: DockerInfoDto = {
  version: "27.3.1",
  api_version: "1.51",
  os: "linux",
  arch: "x86_64",
  containers: demoContainers.length,
  running: demoContainers.filter((c) => c.state === "running").length,
  paused: 0,
  stopped: demoContainers.filter((c) => c.state === "exited").length,
  images: demoImages.length,
  ncpu: 8,
  mem_total: 62.58 * 1024 * 1024 * 1024,
  driver: "overlay2",
  docker_root_dir: "/var/lib/docker",
  kernel_version: "6.8.0-45-generic",
  os_name: "Ubuntu 24.04 (示例)",
  os_type: "linux",
  logging_driver: "json-file",
  plugins_volume: ["local"],
  plugins_network: ["bridge", "host", "ipvlan", "macvlan", "null", "overlay"],
  host: "示例数据（未配置连接）",
};

/** 累计计数器：每次采样递增，前端差分出速率（与真实引擎口径一致） */
let hostTick = 0;
const hostCounters = { cpu: 0, sys: 0, net_rx: 0, net_tx: 0, blk_read: 0, blk_write: 0 };
const containerCounters: Record<string, ContainerStatSample> = {};

export function demoHostStats(): HostStatsDto {
  hostTick++;
  // 8 核 × 2s 采样 ≈ 1.6e8 系统 CPU 时间；CPU 增量模拟 3%-15% 轻负载
  hostCounters.cpu += Math.floor((0.5 + Math.random() * 4) * 1e7);
  hostCounters.sys += 160_000_000;
  hostCounters.net_rx += Math.floor(50_000 + Math.random() * 500_000);
  hostCounters.net_tx += Math.floor(20_000 + Math.random() * 200_000);
  hostCounters.blk_read += Math.floor(100_000 + Math.random() * 1_000_000);
  hostCounters.blk_write += Math.floor(50_000 + Math.random() * 400_000);
  return {
    online_cpus: 8,
    cpu_total: hostCounters.cpu,
    system_cpu: hostCounters.sys,
    mem_used: 18.4 * 1024 * 1024 * 1024,
    net_rx: hostCounters.net_rx,
    net_tx: hostCounters.net_tx,
    block_read: hostCounters.blk_read,
    block_write: hostCounters.blk_write,
    containers_running: demoContainers.filter((c) => c.state === "running").length,
  };
}

export function demoContainersStats(): ContainerStatSample[] {
  return demoContainers
    .filter((c) => c.state === "running")
    .map((c, i) => {
      const prev = containerCounters[c.id];
      // 累计值递增（CPU 按核折算，内存小幅波动），首次采样给非零基线
      const cpuDelta = Math.floor((0.02 + Math.random() * 0.25) * 1e7 * (1 + i * 0.3));
      const netRxDelta = Math.floor(10_000 + Math.random() * 300_000);
      const netTxDelta = Math.floor(5_000 + Math.random() * 100_000);
      const memBase = (256 + i * 384) * 1024 * 1024;
      const sample: ContainerStatSample = {
        id: c.id,
        cpu_total: (prev?.cpu_total ?? 5e7) + cpuDelta,
        system_cpu: (prev?.system_cpu ?? 1.6e8) + 160_000_000,
        online_cpus: 8,
        mem_usage: Math.floor(memBase * (0.85 + Math.random() * 0.3)),
        mem_limit: 8 * 1024 * 1024 * 1024,
        mem_percent: 0,
        net_rx: (prev?.net_rx ?? 5e6) + netRxDelta,
        net_tx: (prev?.net_tx ?? 2e6) + netTxDelta,
      };
      sample.mem_percent = (sample.mem_usage / sample.mem_limit) * 100;
      containerCounters[c.id] = sample;
      return sample;
    });
}

export const demoSystemDf: SystemDfDto = {
  images_size: demoImages.reduce((a, i) => a + i.size, 0),
  images_count: demoImages.length,
  containers_size: 1_240_000_000,
  containers_count: demoContainers.length,
  volumes_size: demoVolumes.reduce((a, v) => a + v.size, 0),
  volumes_count: demoVolumes.length,
  build_cache_size: 166_210_000,
  build_cache: [
    { id: "cache-1", typ: "regular", description: "fonts-cache: latest", size: 88_500_000, created_at: new Date((now - 86400 * 2) * 1000).toISOString(), in_use: false, shared: false, usage_count: 3 },
    { id: "cache-2", typ: "source", description: "node-modules: myapp-stack", size: 77_710_000, created_at: new Date((now - 86400 * 5) * 1000).toISOString(), in_use: false, shared: false, usage_count: 1 },
  ],
  containers: demoContainers.map((c) => ({ name: c.name, size: 30_000_000 + c.name.length * 1_000_000 })),
  images: demoImages.filter((i) => i.tags.length > 0).map((i) => ({ name: i.tags[0], size: i.size })),
  volumes: demoVolumes.map((v) => ({ name: v.name, size: v.size })),
};

export const demoDiskUsage: DiskUsageDto = {
  dangling_images: { count: 1, size: 88_500_000 },
  unused_images: { count: 5, size: 679_800_000 },
  stopped_containers: { count: 2, size: 0 },
  unused_volumes: { count: 2, size: 214_400_000 },
  build_cache: { count: 2, size: 166_210_000 },
  total_reclaimable: 679_800_000 + 214_400_000 + 166_210_000,
};

/** 从示例容器实时聚合 compose 项目（与真实后端「容器标签识别」口径一致） */
export function demoComposeProjects(): ComposeProjectDto[] {
  const byProject = new Map<string, ComposeProjectDto>();
  for (const c of demoContainers) {
    if (!c.compose_project) continue;
    if (!byProject.has(c.compose_project)) {
      byProject.set(c.compose_project, {
        name: c.compose_project,
        working_dir: `/home/user/${c.compose_project}`,
        config_files: [`/home/user/${c.compose_project}/compose.yaml`],
        services: [],
        running_count: 0,
        total_count: 0,
        source: "containers",
      });
    }
    const p = byProject.get(c.compose_project)!;
    p.services.push({
      name: c.compose_service ?? c.name,
      container_id: c.id,
      state: c.state,
      status: c.status,
      image: c.image,
      ports: c.ports,
    });
    p.total_count++;
    if (c.state === "running") p.running_count++;
  }
  return [...byProject.values()].sort((a, b) => a.name.localeCompare(b.name));
}

// ---------------------------------------------------------------------------
// api.ts 回落入口聚合：与 api 方法一一对应的只读取值
// ---------------------------------------------------------------------------

export const demo = {
  dockerInfo: demoDockerInfo,
  hostStats: demoHostStats,
  containersStats: demoContainersStats,
  systemDf: demoSystemDf,
  listContainers: demoContainers,
  listImages: demoImages,
  listVolumes: demoVolumes,
  listNetworks: demoNetworks,
  diskUsage: demoDiskUsage,
  listComposeProjects: demoComposeProjects,
};
