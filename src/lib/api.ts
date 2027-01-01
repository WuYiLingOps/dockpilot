import { invoke, Channel } from "@tauri-apps/api/core";
import { applog } from "./applog";
import { t } from "./i18n";
import type {
  ContainerDto,
  ContainerHealthDto,
  ContainerSpec,
  ContainerStatSample,
  ContainerTop,
  ContainerUpdateSpec,
  DockerEventDto,
  DockerInfoDto,
  ExecFrame,
  ExportProgress,
  FileEntry,
  HostStatsDto,
  ImageDto,
  LogChunk,
  NetworkDto,
  NetworkSpec,
  PullProgress,
  PushProgress,
  StatsTick,
  SystemDfDto,
  VolumeDto,
  VolumeSpec,
} from "../types/docker";
import type {
  AppSettings,
  CloseAction,
  ConnectionProfile,
  ConnectionTestResult,
  RegistryProfile,
  RegistrySpec,
  RegistryTestResult,
} from "../types/settings";
import type {
  CleanupResultDto,
  DaemonConfigDto,
  DaemonValidationDto,
  DiskUsageDto,
} from "../types/daemon";
import type {
  ComposeCliInfoDto,
  ComposeOutput,
  ComposeProjectDto,
  ScanComposeResultDto,
} from "../types/compose";
import type {
  AppLogCleanupResult,
  AppLogPage,
  LastCrashInfo,
  LogFileMeta,
} from "../types/diagnostics";
import type { AppUpdateInfo, DownloadProgress } from "../types/appUpdate";
import type { SshCredentialSync } from "../types/sync";
import type { SshIdentity, SshKeyEntry } from "../types/settings";

type Unsubscribe = () => void;

/** 将 Channel 回调注册封装成 Promise<取消函数> 的模式；onError 承接 invoke 本身的失败（如命令同步返回 Err） */
function withCancel(sidPromise: Promise<string>, onError?: (e: string) => void): Unsubscribe {
  if (onError) sidPromise.catch((e) => onError(String(e)));
  return () => {
    void sidPromise
      .then((sid) => invoke("cancel_stream", { streamId: sid }))
      .catch((e) => applog.errorOf(t("log.cancelStreamFailed"), e));
  };
}

// ---------------------------------------------------------------------------
// 示例数据回落（调试辅助）：引擎不可用时只读查询返回示例数据，让列表/详情/
// 图表有内容可看，方便走查 UI（见 demoData.ts）。触发范围刻意收窄：
// - Android 未配置任何连接（无 local 兜底，全部查询必然失败）
// - Windows 桌面活动连接为 local（Windows 不支持本地 Docker，必然失败）
// Linux local / 远程连接失败不回落——报真实错误让用户重试，避免假数据掩盖
// 网络问题。写操作不回落——失败提示即"这是示例环境"的自然反馈。
// ---------------------------------------------------------------------------

import { demo } from "./demoData";

/** 判定结果缓存（10s TTL）：短缓存避免并发查询触发探测风暴，又能在
 *  配置连接/Docker 恢复后 10s 内自动回到真实数据 */
let demoCache: { value: boolean; at: number } | null = null;
const DEMO_TTL_MS = 10_000;

/** 判定示例模式：无连接配置（Android）或 Windows+local（必然不可达） */
async function demoMode(): Promise<boolean> {
  if (demoCache && Date.now() - demoCache.at < DEMO_TTL_MS) return demoCache.value;
  let value = false;
  try {
    const settings = await invoke<AppSettings>("get_settings");
    // await 异步平台值（platformSync 首次调用可能尚未解析完成，返回空串会误判）
    const { resolvedPlatform } = await import("./platform");
    const p = await resolvedPlatform();
    if (p === "android") {
      value = (settings.connections?.length ?? 0) === 0;
    } else if (p === "windows") {
      // Windows 无 local 能力（conn.rs 对 local 直接报不支持），有且仅有 local 时
      // 全部查询必然失败——用示例数据兜底；远程连接失败走真实报错
      const active = settings.connections.find(
        (c) => c.id === settings.active_connection_id,
      ) ?? settings.connections[0];
      value = !!active && active.kind === "local";
    }
  } catch {
    value = false;
  }
  demoCache = { value, at: Date.now() };
  return value;
}

/** 供 UI 读取：当前是否处于示例模式（显示"示例数据"提示、隐藏断连遮罩） */
export function isDemoMode(): boolean {
  return demoCache?.value ?? false;
}

/** 示例模式回落包装：命中判定返回 demo 数据（查询不报错），否则走真实 IPC */
function maybeDemo<T>(demoValue: T | (() => T), real: () => Promise<T>): Promise<T> {
  return demoMode().then((on) =>
    on ? Promise.resolve(typeof demoValue === "function" ? (demoValue as () => T)() : demoValue) : real(),
  );
}

export const api = {
  dockerInfo: () => maybeDemo(demo.dockerInfo, () => invoke<DockerInfoDto>("docker_info")),

  /** 全部运行中容器的一次性资源采样聚合（累计值，速率由调用方差分） */
  hostStats: () => maybeDemo(demo.hostStats(), () => invoke<HostStatsDto>("host_stats")),

  /** 逐个运行中容器的资源采样（累计值，CPU%/速率由调用方差分；容器页卡片视图用） */
  containersStats: () => maybeDemo(demo.containersStats(), () => invoke<ContainerStatSample[]>("containers_stats")),

  /** docker system df：总量 + 树图明细 */
  systemDf: () => maybeDemo(demo.systemDf, () => invoke<SystemDfDto>("system_df")),

  listContainers: (all = true) => maybeDemo(demo.listContainers, () => invoke<ContainerDto[]>("list_containers", { all })),

  containerAction: (id: string, action: string, force = false) =>
    invoke<void>("container_action", { id, action, force }),

  /** 创建并启动容器；镜像不存在时返回明确错误（可先 pullImage） */
  createContainer: (spec: ContainerSpec) =>
    invoke<string>("create_container", { spec }),

  /** 容器内进程列表（docker top，默认 ps -ef） */
  containerTop: (id: string, psArgs?: string) =>
    invoke<ContainerTop>("container_top", { id, psArgs: psArgs ?? null }),

  /** 原始 inspect JSON：kind ∈ container | image | network | volume */
  inspectDocker: (kind: string, id: string) =>
    invoke<Record<string, unknown>>("inspect_docker", { kind, id }),

  /** 在线更新运行中容器配置（docker update）；null 字段保持不变 */
  updateContainerConfig: (id: string, spec: ContainerUpdateSpec) =>
    invoke<void>("update_container_config", { id, spec }),

  /** inspect 现有容器反解析为创建规格（克隆容器用） */
  containerSpec: (id: string) => invoke<ContainerSpec>("container_spec", { id }),

  /** 解析 docker run 命令为创建规格（允许带 "docker run" 前缀整条粘贴） */
  parseDockerRun: (cmd: string) =>
    invoke<ContainerSpec>("parse_docker_run", { cmd }),

  // ---- 容器文件管理（列表/删除需容器运行中；上传下载走 archive API） ----

  /** 列出容器内目录（ls -la 解析） */
  containerListFiles: (id: string, path: string) =>
    invoke<FileEntry[]>("container_list_files", { id, path }),

  /**
   * 下载容器内文件/目录到宿主 dest（目录为 docker cp 语义：dest 下生成同名子目录）。
   * 进度经 Channel 推送，返回取消函数。
   */
  containerDownloadFile: (
    id: string,
    src: string,
    dest: string,
    onProgress: (p: ExportProgress) => void,
  ): Unsubscribe => {
    const ch = new Channel<ExportProgress>();
    ch.onmessage = onProgress;
    return withCancel(
      invoke<string>("container_download_file", { id, src, dest, onProgress: ch }),
    );
  },

  /** 上传宿主文件/目录到容器 container_dir（每项以其 basename 落盘）；返回取消函数 */
  containerUploadFile: (
    id: string,
    containerDir: string,
    localPaths: string[],
    onProgress: (p: ExportProgress) => void,
  ): Unsubscribe => {
    const ch = new Channel<ExportProgress>();
    ch.onmessage = onProgress;
    return withCancel(
      invoke<string>("container_upload_file", {
        id,
        containerDir,
        localPaths,
        onProgress: ch,
      }),
    );
  },

  /** 删除容器内文件/目录（exec rm） */
  containerDeleteFile: (id: string, path: string, recursive: boolean) =>
    invoke<void>("container_delete_file", { id, path, recursive }),

  listNetworks: () => maybeDemo(demo.listNetworks, () => invoke<NetworkDto[]>("list_networks")),

  createNetwork: (spec: NetworkSpec) => invoke<string>("create_network", { spec }),

  removeNetwork: (name: string) => invoke<void>("remove_network", { name }),

  connectNetwork: (network: string, container: string) =>
    invoke<void>("connect_network", { network, container }),

  disconnectNetwork: (network: string, container: string, force = false) =>
    invoke<void>("disconnect_network", { network, container, force }),

  listVolumes: () => maybeDemo(demo.listVolumes, () => invoke<VolumeDto[]>("list_volumes")),

  createVolume: (spec: VolumeSpec) => invoke<void>("create_volume", { spec }),

  removeVolume: (name: string, force = false) =>
    invoke<void>("remove_volume", { name, force }),

  listImages: () => maybeDemo(demo.listImages, () => invoke<ImageDto[]>("list_images")),

  removeImage: (id: string, force = false) =>
    invoke<void>("remove_image", { id, force }),

  pullImage: (image: string, onProgress: (p: PullProgress) => void): Unsubscribe => {
    const ch = new Channel<PullProgress>();
    ch.onmessage = onProgress;
    return withCancel(invoke<string>("pull_image", { image, onProgress: ch }));
  },

  /** 导出镜像为 tar（docker save；单/批量共用，共享层去重），written 为已写入字节数 */
  exportImages: (refs: string[], path: string, onProgress: (p: ExportProgress) => void): Unsubscribe => {
    const ch = new Channel<ExportProgress>();
    ch.onmessage = onProgress;
    return withCancel(invoke<string>("export_images", { refs, path, onProgress: ch }));
  },

  /** 导入镜像归档（docker load；daemon 自动解压 gzip/bzip2/xz/zstd，归档内可含多个镜像），进度复用拉取的消息结构 */
  importImage: (path: string, onProgress: (p: PullProgress) => void): Unsubscribe => {
    const ch = new Channel<PullProgress>();
    ch.onmessage = onProgress;
    return withCancel(invoke<string>("import_image", { path, onProgress: ch }));
  },

  /** 为镜像打新标签（docker tag），引用缺 tag 时后端补 latest */
  tagImage: (id: string, reference: string) =>
    invoke<void>("tag_image", { id, reference }),

  /** 移除镜像的某一个标签；返回是否连带删除了镜像（该标签是最后一个引用） */
  untagImage: (reference: string) => invoke<boolean>("untag_image", { reference }),

  /** 推送镜像到 registry（凭据经请求头传给 daemon，不落远端盘）；返回取消函数 */
  pushImage: (
    imageRef: string,
    registryId: string,
    repository: string,
    tag: string,
    onProgress: (p: PushProgress) => void,
  ): Unsubscribe => {
    const ch = new Channel<PushProgress>();
    ch.onmessage = onProgress;
    return withCancel(
      invoke<string>("push_image", {
        imageRef,
        registryId,
        repository,
        tag,
        onProgress: ch,
      }),
    );
  },

  // ---- 镜像仓库凭据 ----

  listRegistries: () => invoke<RegistryProfile[]>("list_registries"),

  /** 新建或编辑凭据；password 为空串表示保留原密码 */
  saveRegistry: (spec: RegistrySpec) =>
    invoke<RegistryProfile>("save_registry", { spec }),

  removeRegistry: (id: string) => invoke<void>("remove_registry", { id }),

  /** 测试仓库连通性与凭据有效性（skipTlsVerify 仅作用于应用侧探测） */
  testRegistry: (id: string, skipTlsVerify?: boolean) =>
    invoke<RegistryTestResult>("test_registry", { id, skipTlsVerify }),


  streamLogs: (
    id: string,
    follow: boolean,
    tail: string,
    timestamps: boolean,
    onChunk: (c: LogChunk) => void,
  ): Unsubscribe => {
    const ch = new Channel<LogChunk>();
    ch.onmessage = onChunk;
    return withCancel(
      invoke<string>("stream_logs", { id, follow, tail, timestamps, onChunk: ch }),
    );
  },

  /** 健康检查详情（inspect 的 State.Health；未配置 healthcheck 时 status 为 "none"） */
  containerHealth: (id: string) =>
    invoke<ContainerHealthDto>("container_health", { id }),

  /** 导出容器日志到指定文件（系统保存对话框取得路径），返回写入字节数 */
  exportLogs: (id: string, tail: string, timestamps: boolean, path: string) =>
    invoke<number>("export_container_logs", { id, tail, timestamps, path }),

  streamStats: (id: string, onTick: (t: StatsTick) => void): Unsubscribe => {
    const ch = new Channel<StatsTick>();
    ch.onmessage = onTick;
    return withCancel(invoke<string>("stream_stats", { id, onTick: ch }));
  },

  subscribeEvents: (onEvent: (e: DockerEventDto) => void): Unsubscribe => {
    const ch = new Channel<DockerEventDto>();
    ch.onmessage = onEvent;
    void invoke("subscribe_events", { onEvent: ch }).catch((e) =>
      applog.errorOf(t("log.subscribeEventsFailed"), e),
    );
    return () => {};
  },

  execCreate: (id: string, shell: string) =>
    invoke<string>("exec_create", { id, shell }),

  execAttach: (execId: string, onFrame: (f: ExecFrame) => void): Unsubscribe => {
    const ch = new Channel<ExecFrame>();
    ch.onmessage = onFrame;
    return withCancel(invoke<string>("exec_attach", { execId, onChunk: ch }));
  },

  // 输入/尺寸调整的错误由调用方处理：会话已结束时用于更新断开状态（正常竞态）
  execInput: (execId: string, data: string) =>
    invoke<void>("exec_input", { execId, data }),

  execResize: (execId: string, width: number, height: number) =>
    invoke<void>("exec_resize", { execId, width, height }),

  // ---- 设置 / 镜像加速 / 空间清理 ----

  getSettings: () => invoke<AppSettings>("get_settings"),

  setSettings: (settings: AppSettings) =>
    invoke<AppSettings>("set_settings", { settings }),

  /** 上报前端解析后的界面语言（"system" 的解析结果仅前端可知；后端错误消息/托盘/通知文案使用） */
  setUiLanguage: (language: string) => invoke<void>("set_ui_language", { language }),

  /** 关闭询问弹窗的回传：action 决定本次行为，remember 时持久化到设置 */
  applyCloseAction: (action: CloseAction, remember: boolean) =>
    invoke<void>("apply_close_action", { action, remember }),

  /** 切换活跃连接：后端验证可达后替换连接并重启事件监听（不可达时抛错并保持原连接） */
  switchConnection: (id: string) => invoke<ConnectionProfile>("switch_connection", { id }),

  /**
   * 测试连接配置（不落盘、不影响当前连接）；ssh 类型会临时建立隧道再回收。
   * sshPassword/keyPassphrase 为瞬态参数（仅内存），支持测试尚未保存的密码连接；
   * 空值回落已保存的密钥。
   */
  testConnection: (profile: ConnectionProfile, sshPassword?: string, keyPassphrase?: string) =>
    invoke<ConnectionTestResult>("test_connection", {
      profile,
      sshPassword: sshPassword || null,
      keyPassphrase: keyPassphrase || null,
    }),

  /** 保存/清除连接侧 SSH 密钥（kind: "password" = 登录密码，"key_passphrase" = 路径型私钥口令）；secret 空 = 清除 */
  setSshSecret: (profileId: string, kind: "password" | "key_passphrase", secret: string) =>
    invoke<void>("set_ssh_secret", { profileId, kind, secret }),

  /** 保存钥匙串私钥条目（导入/更新 PEM/重命名）：返回含公钥指纹的条目 */
  saveSshKeyEntry: (
    id: string | null,
    label: string,
    pem: string | null,
    passphrase: string | null,
  ) =>
    invoke<SshKeyEntry>("save_ssh_key_entry", {
      id: id || null,
      label,
      pem: pem || null,
      passphrase: passphrase || null,
    }),

  /** 删除钥匙串私钥条目（被连接引用时后端拒绝） */
  deleteSshKeyEntry: (id: string) => invoke<void>("delete_ssh_key_entry", { id }),

  /** 保存 SSH 身份（新建/重命名/改用户名/改密码/关联私钥）：返回含创建时间的条目 */
  saveSshIdentity: (
    id: string | null,
    label: string,
    username: string,
    password: string | null,
    keyId: string | null,
  ) =>
    invoke<SshIdentity>("save_ssh_identity", {
      id: id || null,
      label,
      username,
      password: password || null,
      keyId: keyId || null,
    }),

  /** 删除 SSH 身份（被连接引用时后端拒绝） */
  deleteSshIdentity: (id: string) => invoke<void>("delete_ssh_identity", { id }),

  /** 云同步导出 SSH 凭证：连接侧密码/口令与钥匙串 PEM/口令（非空者） */
  exportSshSecrets: () => invoke<SshCredentialSync[]>("export_ssh_secrets"),

  /** 云同步导入 SSH 凭证：写入本机 secret_store（upsert，不清除未提及条目） */
  importSshSecrets: (entries: SshCredentialSync[]) =>
    invoke<void>("import_ssh_secrets", { entries }),

  /** 读取私钥文件内容（钥匙串导入用）：校验 PEM 头并拒绝 .pub */
  readPrivateKeyFile: (path: string) => invoke<string>("read_private_key_file", { path }),

  /** 用户确认后接受主机的新指纹（覆盖 TOFU 记录） */
  acceptHostKey: (dest: string, fingerprint: string, algo: string) =>
    invoke<void>("accept_host_key", { dest, fingerprint, algo }),

  readDaemonConfig: () => invoke<DaemonConfigDto>("read_daemon_config"),

  /** 编辑器实时校验：语法 + 语义 + 尽力 dockerd 深度校验 */
  validateDaemonJson: (content: string) =>
    invoke<DaemonValidationDto>("validate_daemon_json", { content }),

  /** 整体写入 daemon.json（后端写入前会再次校验并自动备份） */
  writeDaemonJson: (content: string) => invoke<void>("write_daemon_json", { content }),

  restartDocker: () => invoke<void>("restart_docker"),

  /** pkexec 不可用时的回退：生成手动执行的终端命令（先写临时文件，经 dockerd 校验后替换） */
  generateDaemonCommand: (content: string) =>
    invoke<string>("generate_daemon_command", { content }),

  /** 测速：GET {url}/v2/，返回毫秒；不可达时抛错 */
  testMirror: (url: string) => invoke<number>("test_mirror", { url }),

  diskUsage: () => maybeDemo(demo.diskUsage, () => invoke<DiskUsageDto>("disk_usage")),

  cleanup: (kinds: string[]) => invoke<CleanupResultDto>("cleanup", { kinds }),

  // ---- 诊断 / 应用使用日志 ----

  /** 上次异常退出信息（后端启动时检测并缓存；正常退出/首次运行为 null） */
  getLastCrash: () => invoke<LastCrashInfo | null>("get_last_crash"),

  getLogDir: () => invoke<string>("get_log_dir"),

  listLogFiles: () => invoke<LogFileMeta[]>("list_log_files"),

  /** 读取应用日志：offset 为空读整个文件尾部（首屏），否则从该字节增量读取 */
  readAppLog: (file: string | null, offset: number | null, limit?: number) =>
    invoke<AppLogPage>("read_app_log", { file, offset, limit }),

  /** 调试日志开关：后端即时切换级别并持久化 */
  setDebugLogging: (enabled: boolean) =>
    invoke<void>("set_debug_logging", { enabled }),

  /** 导出诊断包（tar：日志 + panic 报告 + 系统信息），path 为保存对话框返回的完整路径 */
  exportDiagnostics: (path: string) => invoke<string>("export_diagnostics", { path }),

  /** 把某个日志文件复制到用户选择的路径，返回字节数 */
  exportAppLogFile: (file: string, dest: string) =>
    invoke<number>("copy_log_file", { file, dest }),

  /** 按当前设置的保留天数立即清理过期日志 */
  cleanupAppLogs: () => invoke<AppLogCleanupResult>("cleanup_app_logs"),

  // ---- 编排（docker compose）----

  listComposeProjects: () => maybeDemo(demo.listComposeProjects, () => invoke<ComposeProjectDto[]>("list_compose_projects")),

  composeCliInfo: () => invoke<ComposeCliInfoDto>("compose_cli_info"),

  /** 对项目执行操作，输出经 Channel 流式推送；返回取消函数（会 kill 子进程）。onError 承接起进程前的同步失败 */
  composeAction: (
    project: string,
    action: string,
    opts: { removeVolumes?: boolean; removeImages?: boolean; services?: string[] },
    onOutput: (o: ComposeOutput) => void,
    onError?: (e: string) => void,
  ): Unsubscribe => {
    const ch = new Channel<ComposeOutput>();
    ch.onmessage = onOutput;
    return withCancel(
      invoke<string>("compose_action", {
        project,
        action,
        removeVolumes: opts.removeVolumes ?? false,
        removeImages: opts.removeImages ?? false,
        services: opts.services ?? [],
        onOutput: ch,
      }),
      onError,
    );
  },

  /** 只读查看 compose 文件内容 */
  readComposeFile: (path: string) =>
    invoke<string>("read_compose_file", { path }),

  /** 保存 compose 文件（保存前做语法预检并自动备份原文件为 .bak） */
  writeComposeFile: (path: string, content: string) =>
    invoke<void>("write_compose_file", { path, content }),

  /** 手动注册编排：读取 compose 文件推导项目名（name 缺省时）并写入本地跟踪 */
  addTrackedComposeProject: (path: string, name?: string) =>
    invoke<void>("add_tracked_compose_project", { path, name: name || null }),

  /** 移除当前连接下指定项目的本地跟踪记录 */
  removeTrackedComposeProject: (name: string) =>
    invoke<void>("remove_tracked_compose_project", { name }),

  /** 扫描当前连接配置的目录，发现 compose 文件并写入跟踪记录 */
  scanComposeDirs: () => invoke<ScanComposeResultDto>("scan_compose_dirs"),

  // ---- 应用更新 ----

  /** 查询 GitHub 最新 release 并与当前版本比较（节流与防重入由前端 store 负责） */
  checkAppUpdate: () => invoke<AppUpdateInfo>("check_update"),

  /** 下载当前平台更新包（进度经 Channel 推送），返回落盘路径 */
  downloadAppUpdate: (url: string, onProgress: (p: DownloadProgress) => void) => {
    const ch = new Channel<DownloadProgress>();
    ch.onmessage = onProgress;
    return invoke<string>("download_app_update", { url, onProgress: ch });
  },

  /** 自动应用已下载的更新包（按发行形态：NSIS 被动安装 / 便携版原位替换 / deb 提权安装） */
  installAppUpdate: (path: string) => invoke<void>("install_app_update", { path }),

  /** 以系统安装器打开更新包（自动更新失败时的兜底；便携版返回手动替换指引） */
  openDownloadedUpdate: (path: string) => invoke<void>("open_downloaded_update", { path }),
};
