use serde::{Deserialize, Serialize};
use std::path::PathBuf;

use crate::docker::conn::CmdResult;
use crate::secret_store::SecretBackend;

/// Docker 连接配置。kind 决定其余字段的语义：
/// - local: socket_path（空 = 默认 /var/run/docker.sock）
/// - tcp:   host（host:port，明文 HTTP）
/// - tls:   host（host:port）+ cert_path（证书目录，含 ca.pem / cert.pem / key.pem）
/// - ssh:   host（user@host[:port]）+ auth（认证方式）
///   + 可选 key_path + 可选 remote_socket（rootless 等非默认路径）
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct ConnectionProfile {
    pub id: String,
    pub name: String,
    /// "local" | "tcp" | "tls" | "ssh"
    pub kind: String,
    pub socket_path: String,
    pub host: String,
    pub cert_path: String,
    pub key_path: String,
    /// ssh 类型：钥匙串私钥条目 id（空 = 不用钥匙串）。非空时连接时从
    /// secret_store 的 sshkeypem/{key_id} 读 PEM 内存解码，不再读 key_path；
    /// 随云同步跨设备可用（引用的条目见 ssh_keys）
    pub key_id: String,
    /// ssh 类型：SSH 身份条目 id（空 = 不用身份）。非空时连接的用户名与认证
    /// 完全由身份决定（host 的 user 段被覆盖，可省略），key_id/key_path/密码暂不参与
    pub identity_id: String,
    /// ssh 类型：远程 docker socket 路径，空 = /var/run/docker.sock
    pub remote_socket: String,
    /// ssh 类型：认证方式 "key"（私钥/agent，默认）| "password"（密码存 secret_store）。
    /// 连接一律由内置 russh 引擎承载（历史上曾有的 system 回退已移除）
    pub auth: String,
    /// ssh 类型：密码/私钥口令实际存储位置（"keyring" | "file"），空 = 尚未保存过密钥。
    /// 仅是提示性落点：读取时按此优先、另一后端兜底（见 secret_store::load_secret_any）
    pub secret_backend: String,
}

impl ConnectionProfile {
    /// 兜底本地连接（默认 socket）
    pub fn default_local() -> Self {
        Self {
            id: "local".into(),
            name: "本地".into(),
            kind: "local".into(),
            socket_path: String::new(),
            host: String::new(),
            cert_path: String::new(),
            key_path: String::new(),
            key_id: String::new(),
            identity_id: String::new(),
            remote_socket: String::new(),
            auth: String::new(),
            secret_backend: String::new(),
        }
    }

    /// 展示地址（连接 URL 形式，供系统概览与侧栏显示）
    pub fn display_url(&self) -> String {
        match self.kind.as_str() {
            "local" => format!(
                "unix://{}",
                if self.socket_path.is_empty() {
                    "/var/run/docker.sock"
                } else {
                    &self.socket_path
                }
            ),
            "tcp" => format!("tcp://{}", self.host),
            "tls" => format!("https://{}", self.host),
            "ssh" => format!("ssh://{}", self.host),
            _ => self.host.clone(),
        }
    }
}

/// 镜像仓库凭据档案（推送用）。密码等敏感信息不落 settings.json，
/// 由 secret_store 存入系统钥匙串或机器绑定加密文件，secret_backend 记录实际落点。
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct RegistryProfile {
    pub id: String,
    pub name: String,
    /// "aliyun" | "harbor" | "generic"（决定域名预设与错误提示文案）
    pub kind: String,
    /// registry 地址：域名[:端口]，无 scheme（如 registry.cn-hangzhou.aliyuncs.com）
    pub registry: String,
    pub username: String,
    /// 密钥实际存储位置："keyring" | "file"
    pub secret_backend: String,
    /// 测试连接时跳过 TLS 证书校验（自签名 Harbor 用；仅作用于应用侧探测，
    /// 推送侧证书校验由 Docker daemon 决定）
    pub skip_tls_verify: bool,
    /// 推送目标默认命名空间（可空）：阿里云/Harbor 的 `namespace/repo` 前缀，
    /// 推送弹窗预填仓库名用；空 = 不预填
    pub default_namespace: String,
    /// 创建时间（unix 秒）
    pub created_at: i64,
}

/// 编排跟踪记录：让 down 后（容器全删）或从未 up 的 compose 项目仍可见可操作。
/// 路径是所属连接视角的文件系统路径，因此按 connection_id 绑定连接（本地固定 "local"，
/// SSH 各自独立），不参与云同步。
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct TrackedComposeProject {
    pub id: String,
    pub connection_id: String,
    /// compose 项目名（重建 CLI 命令时的 -p 参数值）
    pub name: String,
    pub working_dir: String,
    pub config_files: Vec<String>,
    /// "remembered"（容器标签自动记忆）| "registered"（手动添加）| "scanned"（目录扫描发现）
    pub source: String,
    /// 创建时间（unix 秒）
    pub added_at: i64,
}

/// 编排扫描目录：扫描其中的 compose 文件（仅手动触发），同样按连接绑定
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct ComposeScanDir {
    pub id: String,
    pub connection_id: String,
    pub path: String,
}

/// SSH 钥匙串条目：跨连接复用的导入式私钥（元数据；PEM 与口令存 secret_store，
/// key_id 见 ssh_secrets::keychain_pem_key / keychain_passphrase_key）
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct SshKeyEntry {
    pub id: String,
    pub label: String,
    /// 公钥指纹（OpenSSH `SHA256:xxx` 格式，导入时由 PEM 计算；旧迁移条目可为空）
    pub fingerprint: String,
    /// OpenSSH 公钥全文（导入时由 PEM 推导，可复制到服务器 authorized_keys）
    pub public_key: String,
    /// 创建时间（unix 秒）
    pub created_at: i64,
}

/// SSH 身份：跨连接复用的登录身份（用户名 + 密码 + 可选关联钥匙串私钥）。
/// 密码存 secret_store 的 sshidpass/{id}；被连接的 identity_id 引用后，
/// 连接的用户名与认证完全由身份决定。
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct SshIdentity {
    pub id: String,
    pub label: String,
    pub username: String,
    /// 可选关联的钥匙串私钥条目 id（空 = 密码认证）
    pub key_id: String,
    /// 创建时间（unix 秒）
    pub created_at: i64,
}

/// 应用设置：持久化到 app_config_dir()/settings.json。
/// 反序列化带 #[serde(default)]，旧文件缺字段自动补默认值，
/// 文件缺失或损坏时整体回落默认值。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct AppSettings {
    /// "system" | "light" | "dark"
    pub theme: String,
    /// 界面语言："system" 跟随系统（后端默认按中文，前端解析后经 set_ui_language 上报）| "zh" | "en"
    pub language: String,
    /// 旧版自定义 socket 字段：仅用于迁移为 local 连接，迁移后不再使用
    pub docker_socket: String,
    /// 连接配置列表，始终保证至少一个本地连接
    pub connections: Vec<ConnectionProfile>,
    /// SSH 钥匙串：跨连接复用的导入式私钥条目（PEM 在 secret_store，此处仅元数据）
    pub ssh_keys: Vec<SshKeyEntry>,
    /// SSH 身份：跨连接复用的登录身份（密码在 secret_store，此处仅元数据）
    pub ssh_identities: Vec<SshIdentity>,
    /// 当前激活的连接 id
    pub active_connection_id: String,
    /// 容器列表轮询间隔（秒）
    pub containers_refresh_secs: u32,
    /// 镜像列表轮询间隔（秒）
    pub images_refresh_secs: u32,
    /// 日志页默认回看行数
    pub logs_default_tail: u32,
    /// 日志页默认显示时间戳
    pub logs_timestamps: bool,
    /// 终端默认 shell："bash" | "sh" | "ash"
    pub terminal_shell: String,
    /// 终端字号（px；重开终端会话后生效）
    pub terminal_font_size: f32,
    /// 终端回滚行数（重开终端会话后生效）
    pub terminal_scrollback: u32,
    /// 容器异常（非零退出/OOM/健康检查失败）时发送系统通知
    pub notifications_enabled: bool,
    /// 容器列表页默认视图："list" | "cards"（页头手动切换存本地会话覆盖）
    pub containers_default_view: String,
    /// 编排列表页默认视图："list" | "cards"
    pub compose_default_view: String,
    /// 镜像列表页默认视图："list" | "cards"
    pub images_default_view: String,
    /// 启动时自动检查更新（仅提醒，不自动下载；手动「检查更新」不受此开关限制）
    pub auto_check_updates: bool,
    /// 云同步是否携带 SSH 凭证（登录密码 / 口令 / 导入的私钥；明文进同步载荷，
    /// 由同步密码信封加密保护）
    pub sync_credentials: bool,
    /// 关闭窗口行为："ask" 关闭时前端弹窗询问（默认）| "minimize" 最小化到托盘后台 | "exit" 完全退出
    pub close_action: String,
    /// 调试日志：开启后运行日志级别降为 Debug（立即生效，用于排查问题）
    pub debug_logging: bool,
    /// 使用日志保留天数（0 = 永久保留；历史会话日志超期后启动/定时清理）
    pub log_retention_days: u32,
    /// 镜像仓库凭据列表（密码不在此处，见 secret_store）
    pub registries: Vec<RegistryProfile>,
    /// 编排跟踪记录（未运行的 compose 项目仍可见，按连接绑定）
    pub compose_projects: Vec<TrackedComposeProject>,
    /// 编排扫描目录（按连接绑定）
    pub compose_scan_dirs: Vec<ComposeScanDir>,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            theme: "system".into(),
            language: "system".into(),
            docker_socket: String::new(),
            // 反序列化旧配置时以本 Default 为底：留空让 migrate() 统一补本地连接，
            // 避免旧配置被误判为"已有连接列表"而跳过迁移
            connections: Vec::new(),
            ssh_keys: Vec::new(),
            ssh_identities: Vec::new(),
            active_connection_id: String::new(),
            containers_refresh_secs: 10,
            images_refresh_secs: 20,
            logs_default_tail: 1000,
            logs_timestamps: false,
            terminal_shell: "bash".into(),
            terminal_font_size: 12.5,
            terminal_scrollback: 1000,
            notifications_enabled: true,
            containers_default_view: "list".into(),
            compose_default_view: "list".into(),
            images_default_view: "list".into(),
            auto_check_updates: true,
            sync_credentials: true,
            close_action: "ask".into(),
            debug_logging: false,
            log_retention_days: 14,
            registries: Vec::new(),
            compose_projects: Vec::new(),
            compose_scan_dirs: Vec::new(),
        }
    }
}

/// 当前 unix 秒（时间戳字段统一取值入口）
pub fn now_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// 运行平台参数：migrate/sanitize 的平台相关分支据此分流（纯函数便于单测）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Platform {
    /// Unix 桌面（Linux / macOS）：支持本机 Docker socket（本地连接）
    Desktop,
    /// Windows 桌面：无本机 Docker socket，仅远程连接（SSH / TLS / TCP）
    Windows,
    /// Android：无本机 Docker，仅远程连接
    Android,
}

impl Platform {
    /// 当前编译目标的平台（运行时唯一会传入的值；测试可传另一变体覆盖分支）
    pub fn current() -> Self {
        if cfg!(target_os = "android") {
            Platform::Android
        } else if cfg!(target_os = "windows") {
            Platform::Windows
        } else {
            Platform::Desktop
        }
    }

    /// 是否支持「本地连接」（本机 /var/run/docker.sock）：仅 Unix 桌面。
    /// Windows / Android 无本机 Docker socket，连接列表不注入也不保留 local。
    pub fn supports_local(self) -> bool {
        matches!(self, Platform::Desktop)
    }
}

/// 旧配置迁移：仅有 docker_socket 时转为"本地"连接；
/// 并保证连接列表非空、始终存在本地连接、active_id 指向真实存在的配置。
/// load/set_settings 时都会执行，幂等。
/// 不支持本地连接的平台（Android / Windows）不注入 local，active_id 回落首个远程连接或空。
pub fn migrate(s: AppSettings) -> AppSettings {
    migrate_for(s, Platform::current())
}

/// migrate 的平台参数化纯函数（单测覆盖各平台分支用）
pub fn migrate_for(mut s: AppSettings, platform: Platform) -> AppSettings {
    // 旧 docker_socket 字段的 local 迁移与 local 兜底仅支持本地连接的平台
    // （Android / Windows 无 local 连接，该字段直接随下方 clear() 丢弃）
    if platform.supports_local() && s.connections.is_empty() && !s.docker_socket.trim().is_empty() {
        s.connections.push(ConnectionProfile {
            socket_path: s.docker_socket.trim().to_string(),
            ..ConnectionProfile::default_local()
        });
    }
    if platform.supports_local() && !s.connections.iter().any(|c| c.kind == "local") {
        s.connections.push(ConnectionProfile::default_local());
    }
    if s.active_connection_id.is_empty()
        || !s.connections.iter().any(|c| c.id == s.active_connection_id)
    {
        s.active_connection_id = s
            .connections
            .first()
            .map(|c| c.id.clone())
            .unwrap_or_default();
    }
    // 旧字段已完成迁移，清空避免残留歧义
    s.docker_socket.clear();
    s
}

/// 连接地址归一化：去 scheme 与首尾空白/斜杠，tcp/tls 缺端口时补默认（2375/2376）。
/// ssh 的 user@host 保留原样（端口由用户显式给出）。
pub fn normalize_conn_host(kind: &str, host: &str) -> String {
    let mut h = host.trim().trim_end_matches('/').to_string();
    for prefix in ["ssh://", "tcp://", "http://", "https://"] {
        if let Some(rest) = h.strip_prefix(prefix) {
            h = rest.to_string();
            break;
        }
    }
    let h = h.trim().to_string();
    match kind {
        "tcp" | "tls" if !h.is_empty() && !h.contains(':') => {
            format!("{h}:{}", if kind == "tls" { 2376 } else { 2375 })
        }
        _ => h,
    }
}

/// 清洗非法值：枚举回落默认、数值收敛到合理区间、列表去空去重
pub fn sanitize(s: AppSettings) -> AppSettings {
    sanitize_for(s, Platform::current())
}

/// sanitize 的平台参数化纯函数（单测覆盖 Android 分支用）
pub fn sanitize_for(mut s: AppSettings, platform: Platform) -> AppSettings {
    if !["system", "light", "dark"].contains(&s.theme.as_str()) {
        s.theme = "system".into();
    }
    if !["system", "zh", "en"].contains(&s.language.as_str()) {
        s.language = "system".into();
    }
    if !["ask", "exit", "minimize"].contains(&s.close_action.as_str()) {
        s.close_action = "ask".into();
    }
    if !["bash", "sh", "ash"].contains(&s.terminal_shell.as_str()) {
        s.terminal_shell = "bash".into();
    }
    // 列表页默认视图："list" | "cards"，非法值回落列表
    for view in [
        &mut s.containers_default_view,
        &mut s.compose_default_view,
        &mut s.images_default_view,
    ] {
        if !["list", "cards"].contains(&view.as_str()) {
            *view = "list".into();
        }
    }
    // f32 先挡 NaN/Inf（clamp 遇非有限值原样返回）
    if !s.terminal_font_size.is_finite() {
        s.terminal_font_size = 12.5;
    }
    s.terminal_font_size = s.terminal_font_size.clamp(10.0, 24.0);
    s.terminal_scrollback = s.terminal_scrollback.clamp(100, 10_000);
    s.containers_refresh_secs = s.containers_refresh_secs.clamp(2, 300);
    s.images_refresh_secs = s.images_refresh_secs.clamp(5, 600);
    s.logs_default_tail = s.logs_default_tail.clamp(50, 100_000);
    s.docker_socket = s.docker_socket.trim().to_string();

    // 连接配置：字段归一化 + 空 id 生成 + id 去重（保留首个，重复者换新 id）
    use std::collections::HashSet;
    let mut seen = HashSet::new();
    let keychain_ids: HashSet<String> = s.ssh_keys.iter().map(|k| k.id.clone()).collect();
    // 身份元数据修剪：label/去空白、关联钥匙串悬空清理；无用户名的身份无意义，剔除
    for i in &mut s.ssh_identities {
        i.label = i.label.trim().to_string();
        i.username = i.username.trim().to_string();
        if !i.key_id.is_empty() && !keychain_ids.contains(&i.key_id) {
            i.key_id.clear();
        }
    }
    s.ssh_identities.retain(|i| !i.username.is_empty());
    let identity_ids: HashSet<String> = s.ssh_identities.iter().map(|i| i.id.clone()).collect();
    for c in &mut s.connections {
        c.id = c.id.trim().to_string();
        c.name = c.name.trim().to_string();
        if c.name.is_empty() {
            c.name = "未命名连接".into();
        }
        if !matches!(c.kind.as_str(), "local" | "tcp" | "tls" | "ssh") {
            c.kind = "local".into();
        }
        // Android / Windows 仅远程连接：local 条目在 sanitize 阶段统一剔除
        if !platform.supports_local() && c.kind == "local" {
            continue;
        }
        c.socket_path = c.socket_path.trim().to_string();
        c.host = normalize_conn_host(&c.kind, &c.host);
        c.cert_path = c.cert_path.trim().to_string();
        c.key_path = c.key_path.trim().to_string();
        c.remote_socket = c.remote_socket.trim().to_string();
        if c.kind == "ssh" {
            // 认证方式：空/非法值回落 key
            if c.auth != "password" {
                c.auth = "key".into();
            }
            // 钥匙串引用仅对 key 认证有意义，且必须指向存在的条目（悬空引用清空，
            // 避免连接时才报"私钥不存在"）
            if c.auth != "key" || (!c.key_id.is_empty() && !keychain_ids.contains(&c.key_id)) {
                c.key_id.clear();
            }
            // 身份引用悬空清理（指向不存在的身份）
            if !c.identity_id.is_empty() && !identity_ids.contains(&c.identity_id) {
                c.identity_id.clear();
            }
            if SecretBackend::parse(&c.secret_backend).is_none() {
                c.secret_backend = String::new();
            }
        } else {
            c.auth.clear();
            c.secret_backend.clear();
            c.key_id.clear();
            c.identity_id.clear();
        }
        if c.id.is_empty() {
            c.id = uuid::Uuid::new_v4().to_string();
        }
        if !seen.insert(c.id.clone()) {
            c.id = uuid::Uuid::new_v4().to_string();
            seen.insert(c.id.clone());
        }
    }
    s.connections.retain(|c| {
        match c.kind.as_str() {
            // 不支持本地连接的平台（Android / Windows）剔除 local；Unix 桌面保留兜底
            "local" => platform.supports_local(),
            // 远程连接缺关键信息时丢弃，避免出现永远连不上的死配置
            "tcp" | "tls" => !c.host.is_empty(),
            "ssh" => !c.host.is_empty(),
            _ => false,
        }
    });

    // 镜像仓库凭据：字段归一化 + 空 id 生成 + id 去重（保留首个，重复者换新 id）
    let mut seen_registry = HashSet::new();
    for r in &mut s.registries {
        r.id = r.id.trim().to_string();
        r.name = r.name.trim().to_string();
        if r.name.is_empty() {
            r.name = "未命名仓库".into();
        }
        if !matches!(r.kind.as_str(), "aliyun" | "harbor" | "generic") {
            r.kind = "generic".into();
        }
        r.registry = normalize_registry_host(&r.registry);
        r.username = r.username.trim().to_string();
        // 默认命名空间：去首尾空白与斜杠（存纯命名空间，拼接时统一加 /）
        r.default_namespace = r.default_namespace.trim().trim_matches('/').to_string();
        if SecretBackend::parse(&r.secret_backend).is_none() {
            // Android 无钥匙串，凭据固定走加密文件后端；桌面默认钥匙串
            r.secret_backend = match platform {
                Platform::Android => SecretBackend::File.as_str().into(),
                Platform::Desktop | Platform::Windows => SecretBackend::Keyring.as_str().into(),
            };
        }
        if r.created_at <= 0 {
            r.created_at = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs() as i64)
                .unwrap_or(0);
        }
        if r.id.is_empty() {
            r.id = uuid::Uuid::new_v4().to_string();
        }
        if !seen_registry.insert(r.id.clone()) {
            r.id = uuid::Uuid::new_v4().to_string();
            seen_registry.insert(r.id.clone());
        }
    }
    // 缺地址或用户名的凭据无法使用，直接丢弃
    s.registries
        .retain(|r| !r.registry.is_empty() && !r.username.is_empty());

    // 编排跟踪记录：归一化 + 丢弃无效值（缺名称/配置文件、所属连接已删除）+ 双重去重。
    // 记录绑定连接（路径为连接视角），随连接删除一并清理
    let valid_conn: HashSet<String> = s.connections.iter().map(|c| c.id.clone()).collect();
    for t in &mut s.compose_projects {
        t.name = t.name.trim().to_string();
        t.connection_id = t.connection_id.trim().to_string();
        t.working_dir = t.working_dir.trim().to_string();
        t.config_files = t
            .config_files
            .iter()
            .map(|f| f.trim().to_string())
            .filter(|f| !f.is_empty())
            .collect();
        if !matches!(t.source.as_str(), "remembered" | "registered" | "scanned") {
            t.source = "remembered".into();
        }
        if t.added_at <= 0 {
            t.added_at = now_secs();
        }
        if t.id.is_empty() {
            t.id = uuid::Uuid::new_v4().to_string();
        }
    }
    s.compose_projects.retain(|t| {
        !t.name.is_empty() && !t.config_files.is_empty() && valid_conn.contains(&t.connection_id)
    });
    let mut seen_tracked = HashSet::new();
    s.compose_projects
        .retain(|t| seen_tracked.insert((t.connection_id.clone(), t.name.clone())));
    let mut seen_tracked_id = HashSet::new();
    s.compose_projects
        .retain(|t| seen_tracked_id.insert(t.id.clone()));

    // 编排扫描目录：归一化 + 丢弃空路径/孤儿 + (connection_id, path) 去重
    for d in &mut s.compose_scan_dirs {
        d.path = d.path.trim().trim_end_matches('/').to_string();
        if d.id.is_empty() {
            d.id = uuid::Uuid::new_v4().to_string();
        }
    }
    let mut seen_scan = HashSet::new();
    s.compose_scan_dirs.retain(|d| {
        !d.path.is_empty()
            && valid_conn.contains(&d.connection_id)
            && seen_scan.insert((d.connection_id.clone(), d.path.clone()))
    });
    s
}

/// 统一加速源写法：去空白、去末尾斜杠、无 scheme 时补 https://
pub fn normalize_mirror(url: &str) -> String {
    let u = url.trim().trim_end_matches('/');
    if u.is_empty() {
        return String::new();
    }
    if u.starts_with("http://") || u.starts_with("https://") {
        u.to_string()
    } else {
        format!("https://{u}")
    }
}

/// registry 地址归一化：去 scheme 与首尾空白/斜杠，转小写（docker 引用要求小写域名）
pub fn normalize_registry_host(host: &str) -> String {
    let mut h = host.trim().to_lowercase();
    for prefix in ["https://", "http://"] {
        if let Some(rest) = h.strip_prefix(prefix) {
            h = rest.to_string();
            break;
        }
    }
    h.trim().trim_end_matches('/').to_string()
}

/// 从 JSON 文本解析（缺失/损坏均回落默认值），供测试与 load 复用
pub fn parse_settings(text: &str) -> AppSettings {
    serde_json::from_str(text).unwrap_or_default()
}

fn config_file(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager;
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| crate::i18n::tr("err.config_dir_failed", &[("err", &e.to_string())]))?;
    Ok(dir.join("settings.json"))
}

pub fn load(app: &tauri::AppHandle) -> AppSettings {
    let path = match config_file(app) {
        Ok(p) => p,
        Err(_) => return AppSettings::default(),
    };
    match std::fs::read_to_string(&path) {
        Ok(text) => migrate(sanitize(parse_settings(&text))),
        Err(_) => AppSettings::default(),
    }
}

/// load 的目录参数化变体：供无 AppHandle 的模块（如 ssh_client 的身份解析）
/// 读取设置，与 load 口径一致（migrate + sanitize）。
pub fn load_from_dir(dir: &std::path::Path) -> AppSettings {
    let path = dir.join("settings.json");
    match std::fs::read_to_string(&path) {
        Ok(text) => migrate(sanitize(parse_settings(&text))),
        Err(_) => AppSettings::default(),
    }
}

/// tmp + rename 原子写入，避免半截文件
pub fn save(app: &tauri::AppHandle, s: &AppSettings) -> Result<(), String> {
    let path = config_file(app)?;
    let dir = path
        .parent()
        .ok_or_else(|| crate::i18n::t("err.config_path_invalid").to_string())?;
    std::fs::create_dir_all(dir)
        .map_err(|e| crate::i18n::tr("err.config_mkdir_failed", &[("err", &e.to_string())]))?;
    let text = serde_json::to_string_pretty(s).map_err(|e| {
        crate::i18n::tr("err.settings_serialize_failed", &[("err", &e.to_string())])
    })?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, text)
        .map_err(|e| crate::i18n::tr("err.settings_write_failed", &[("err", &e.to_string())]))?;
    std::fs::rename(&tmp, &path)
        .map_err(|e| crate::i18n::tr("err.settings_save_failed", &[("err", &e.to_string())]))?;
    Ok(())
}

// ------------------------------------------------------------------
// 运行时连接访问：切换连接时由 conn.rs 维护，设置文件始终为持久化真相
// ------------------------------------------------------------------

/// 按 id 查找连接配置
pub fn find_connection<'a>(s: &'a AppSettings, id: &str) -> Option<&'a ConnectionProfile> {
    s.connections.iter().find(|c| c.id == id)
}

#[tauri::command]
pub async fn get_settings(app: tauri::AppHandle) -> CmdResult<AppSettings> {
    Ok(load(&app))
}

#[tauri::command]
pub async fn set_settings(app: tauri::AppHandle, settings: AppSettings) -> CmdResult<AppSettings> {
    let old = load(&app);
    let s = migrate(sanitize(settings));
    log_setting_changes(&old, &s);
    save(&app, &s)?;
    // 保存成功后清理已删除 SSH 连接的孤儿密钥（失败仅记日志，不影响保存结果）
    crate::ssh_secrets::cleanup_removed(&app, &old, &s);
    // 界面语言显式变化：同步进程级语言并重建托盘菜单。"system" 的具体解析由
    // 前端经 set_ui_language 上报，此处不处理，避免后端误判系统语言
    if old.language != s.language {
        match s.language.as_str() {
            "zh" | "en" => crate::i18n::set_global(crate::i18n::Lang::from_setting(&s.language)),
            _ => {}
        }
        // 托盘仅桌面存在（Android 无托盘，语言仅影响界面与通知文案）
        #[cfg(desktop)]
        crate::i18n::rebuild_tray_menu(&app);
    }
    Ok(s)
}

/// 把发生变化的设置字段名写进使用日志（只记字段名，不记值，
/// 避免连接配置等敏感内容进入日志；云同步回填也会经过这里）
fn log_setting_changes(old: &AppSettings, new: &AppSettings) {
    let (Ok(a), Ok(b)) = (serde_json::to_value(old), serde_json::to_value(new)) else {
        return;
    };
    let (Some(a), Some(b)) = (a.as_object(), b.as_object()) else {
        return;
    };
    let changed: Vec<&str> = a
        .iter()
        .filter(|(k, v)| b.get(*k) != Some(*v))
        .map(|(k, _)| k.as_str())
        .collect();
    if !changed.is_empty() {
        log::info!(
            "{}",
            crate::i18n::tr("log.settingsUpdated", &[("keys", &changed.join(", "))])
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // ---- Android 平台分支（P1-4/P3-3）：migrate_for/sanitize_for 平台参数纯函数 ----

    #[test]
    fn android_migrate_does_not_inject_local() {
        // Android 不注入 local：空配置迁移后仍无 local，active_id 为空
        let s = migrate_for(AppSettings::default(), Platform::Android);
        assert!(
            !s.connections.iter().any(|c| c.kind == "local"),
            "Android 迁移不应注入 local 连接"
        );
        assert_eq!(s.active_connection_id, "");

        // 旧配置仅有 docker_socket：Android 上不生成 local 兜底
        let old = parse_settings(r#"{"docker_socket":"/var/run/docker.sock"}"#);
        let s = migrate_for(old, Platform::Android);
        assert!(s.connections.iter().all(|c| c.kind != "local"));
    }

    #[test]
    fn android_migrate_active_falls_back_to_first_remote() {
        // active_id 指向已删 local → 回落首个远程连接
        let s = parse_settings(
            r#"{"connections":[
                {"id":"r1","kind":"ssh","host":"user@10.0.0.5"},
                {"id":"r2","kind":"tcp","host":"10.0.0.6:2375"}
            ]}"#,
        );
        let s = migrate_for(s, Platform::Android);
        assert_eq!(s.active_connection_id, "r1");
        // 桌面行为对照：迁移会补 local；active_id 原为空 → 回落「首个连接」。
        // 注意 local 是迁移时追加在列表尾部，首项仍是已有的 r1
        let d = migrate_for(
            parse_settings(r#"{"connections":[{"id":"r1","kind":"ssh","host":"user@10.0.0.5"}]}"#),
            Platform::Desktop,
        );
        assert!(d.connections.iter().any(|c| c.kind == "local"));
        assert_eq!(d.active_connection_id, "r1");
        // 空连接列表的桌面迁移：local 是唯一项 → active 指向 local
        let d2 = migrate_for(AppSettings::default(), Platform::Desktop);
        assert_eq!(d2.connections.len(), 1);
        assert_eq!(d2.active_connection_id, "local");
    }

    #[test]
    fn android_sanitize_drops_local_connections() {
        // sanitize 阶段剔除 local（含已存在的），保留远程
        let s = parse_settings(
            r#"{"connections":[
                {"id":"local","kind":"local"},
                {"id":"r1","kind":"ssh","host":"user@10.0.0.5"},
                {"id":"bad","kind":"tcp"}
            ]}"#,
        );
        let s = sanitize_for(s, Platform::Android);
        assert!(
            s.connections.iter().all(|c| c.kind != "local"),
            "Android sanitize 应剔除 local"
        );
        let ids: Vec<&str> = s.connections.iter().map(|c| c.id.as_str()).collect();
        assert_eq!(ids, vec!["r1"], "缺 host 的 tcp 死配置应被丢弃");

        // 桌面对照：local 保留
        let d = sanitize_for(
            parse_settings(r#"{"connections":[{"id":"local","kind":"local"}]}"#),
            Platform::Desktop,
        );
        assert!(d.connections.iter().any(|c| c.kind == "local"));
    }

    #[test]
    fn windows_sanitize_drops_local_connections() {
        // Windows 无本机 Docker socket：sanitize 阶段剔除 local（含存量配置），保留远程
        let s = parse_settings(
            r#"{"connections":[
                {"id":"local","kind":"local"},
                {"id":"r1","kind":"ssh","host":"user@10.0.0.5"}
            ]}"#,
        );
        let s = sanitize_for(s, Platform::Windows);
        assert!(
            s.connections.iter().all(|c| c.kind != "local"),
            "Windows sanitize 应剔除 local"
        );
        let ids: Vec<&str> = s.connections.iter().map(|c| c.id.as_str()).collect();
        assert_eq!(ids, vec!["r1"]);

        // 仅 local 的旧配置清理后连接列表为空（不报错、不保留死配置）
        let d = sanitize_for(
            parse_settings(r#"{"connections":[{"id":"local","kind":"local"}]}"#),
            Platform::Windows,
        );
        assert!(d.connections.is_empty());
    }

    #[test]
    fn windows_registry_backend_defaults_to_keyring() {
        // Windows 桌面有系统钥匙串，与 Unix 桌面一致默认 keyring
        let mut d = AppSettings::default();
        d.registries.push(crate::settings::RegistryProfile {
            registry: "registry.example.com".into(),
            username: "u".into(),
            ..Default::default()
        });
        let d = sanitize_for(d, Platform::Windows);
        assert_eq!(d.registries[0].secret_backend, "keyring");
    }

    #[test]
    fn android_registry_backend_defaults_to_file() {
        // Android 凭据默认走加密文件后端（无钥匙串）；桌面默认 keyring
        let s = sanitize_for(AppSettings::default(), Platform::Android);
        // 默认无 registries，构造一条校验默认值
        let mut s2 = AppSettings::default();
        s2.registries.push(crate::settings::RegistryProfile {
            registry: "registry.example.com".into(),
            username: "u".into(),
            ..Default::default()
        });
        let s2 = sanitize_for(s2, Platform::Android);
        assert_eq!(s2.registries[0].secret_backend, "file");
        // 桌面对照用独立构造（secret_backend 已有合法值时 sanitize 不再改写默认）
        let mut d = AppSettings::default();
        d.registries.push(crate::settings::RegistryProfile {
            registry: "registry.example.com".into(),
            username: "u".into(),
            ..Default::default()
        });
        let d = sanitize_for(d, Platform::Desktop);
        assert_eq!(d.registries[0].secret_backend, "keyring");
        let _ = s;
    }

    #[test]
    fn sanitize_close_action_falls_back_to_ask() {
        // 非法值回落默认
        let s = sanitize(AppSettings {
            close_action: "tray".into(),
            ..Default::default()
        });
        assert_eq!(s.close_action, "ask");
        // 合法值保留
        for ok in ["ask", "minimize", "exit"] {
            let s = sanitize(AppSettings {
                close_action: ok.into(),
                ..Default::default()
            });
            assert_eq!(s.close_action, ok);
        }
        // 旧配置缺字段 → serde default 补默认值
        let old = parse_settings(r#"{"theme":"dark"}"#);
        assert_eq!(old.close_action, "ask");
    }

    #[test]
    fn default_view_falls_back_to_list() {
        // 非法值回落列表
        let s = sanitize(AppSettings {
            containers_default_view: "grid".into(),
            compose_default_view: "table".into(),
            images_default_view: "cards".into(),
            ..Default::default()
        });
        assert_eq!(s.containers_default_view, "list");
        assert_eq!(s.compose_default_view, "list");
        assert_eq!(s.images_default_view, "cards");
        // 旧配置缺字段 → serde default 补默认值
        let old = parse_settings(r#"{"theme":"dark"}"#);
        assert_eq!(old.containers_default_view, "list");
        assert_eq!(old.compose_default_view, "list");
        assert_eq!(old.images_default_view, "list");
    }

    #[test]
    fn sanitize_language_falls_back_to_system() {
        // 非法值回落默认
        let s = sanitize(AppSettings {
            language: "fr".into(),
            ..Default::default()
        });
        assert_eq!(s.language, "system");
        // 合法值保留
        for ok in ["system", "zh", "en"] {
            let s = sanitize(AppSettings {
                language: ok.into(),
                ..Default::default()
            });
            assert_eq!(s.language, ok);
        }
        // 旧配置缺字段 → serde default 补默认值
        let old = parse_settings(r#"{"theme":"dark"}"#);
        assert_eq!(old.language, "system");
    }

    #[test]
    fn parse_missing_and_corrupt_falls_back_to_default() {
        assert_eq!(parse_settings(""), AppSettings::default());
        assert_eq!(parse_settings("not json"), AppSettings::default());
    }

    #[test]
    fn parse_merges_missing_fields_with_default() {
        let s = parse_settings(r#"{"theme":"dark"}"#);
        assert_eq!(s.theme, "dark");
        assert_eq!(s.containers_refresh_secs, 10);
        assert_eq!(s.terminal_shell, "bash");
        assert_eq!(s.terminal_font_size, 12.5);
        assert_eq!(s.terminal_scrollback, 1000);
    }

    #[test]
    fn auto_check_updates_defaults_to_true() {
        assert!(AppSettings::default().auto_check_updates);
        // 旧配置缺字段 → serde default 补 true
        assert!(parse_settings(r#"{"theme":"dark"}"#).auto_check_updates);
    }

    #[test]
    fn sanitize_clears_dangling_identity_and_key_refs() {
        let mut s = AppSettings::default();
        // ssh 连接引用不存在的身份 → 清空
        s.connections.push(ConnectionProfile {
            id: "a".into(),
            kind: "ssh".into(),
            host: "ghost@h".into(),
            identity_id: "ghost-id".into(),
            key_id: "ghost-key".into(),
            ..Default::default()
        });
        // 身份关联不存在的钥匙串条目 → 清空其 key_id
        s.ssh_identities.push(SshIdentity {
            id: "i1".into(),
            label: "测试身份".into(),
            username: "root".into(),
            key_id: "ghost-key".into(),
            created_at: 1,
        });
        s.ssh_keys.push(SshKeyEntry {
            id: "k1".into(),
            label: "真实私钥".into(),
            fingerprint: String::new(),
            public_key: String::new(),
            created_at: 1,
        });

        let s = sanitize(s);

        assert_eq!(s.connections[0].identity_id, "");
        assert_eq!(s.connections[0].key_id, "");
        // 身份本身保留（有用户名），悬空 key_id 清空
        assert_eq!(s.ssh_identities[0].username, "root");
        assert_eq!(s.ssh_identities[0].key_id, "");
    }

    #[test]
    fn sync_credentials_defaults_to_true() {
        assert!(AppSettings::default().sync_credentials);
        // 旧配置缺字段 → serde default 补 true
        assert!(parse_settings(r#"{"theme":"dark"}"#).sync_credentials);
    }

    #[test]
    fn sanitize_clamps_and_normalizes() {
        let s = sanitize(AppSettings {
            theme: "hacker".into(),
            terminal_shell: "fish".into(),
            terminal_font_size: 99.0,
            terminal_scrollback: 0,
            containers_refresh_secs: 0,
            images_refresh_secs: 99999,
            logs_default_tail: 1,
            ..Default::default()
        });
        assert_eq!(s.theme, "system");
        assert_eq!(s.terminal_shell, "bash");
        assert_eq!(s.terminal_font_size, 24.0);
        assert_eq!(s.terminal_scrollback, 100);
        assert_eq!(s.containers_refresh_secs, 2);
        assert_eq!(s.images_refresh_secs, 600);
        assert_eq!(s.logs_default_tail, 50);
        // NaN/Inf 等非有限值回落默认
        let s = sanitize(AppSettings {
            terminal_font_size: f32::NAN,
            ..Default::default()
        });
        assert_eq!(s.terminal_font_size, 12.5);
    }

    #[test]
    fn normalize_mirror_adds_scheme_and_trims_slash() {
        assert_eq!(
            normalize_mirror(" docker.1ms.run "),
            "https://docker.1ms.run"
        );
        assert_eq!(normalize_mirror("https://a.com/"), "https://a.com");
        assert_eq!(
            normalize_mirror("http://insecure.local///"),
            "http://insecure.local"
        );
        assert_eq!(normalize_mirror("   "), "");
    }

    #[test]
    fn migrate_converts_legacy_socket_to_local_profile() {
        let s = migrate_for(
            sanitize_for(
                parse_settings(r#"{"theme":"dark","docker_socket":"/tmp/my.sock"}"#),
                Platform::Desktop,
            ),
            Platform::Desktop,
        );
        assert_eq!(s.docker_socket, "", "迁移后旧字段应清空");
        assert_eq!(s.connections.len(), 1);
        assert_eq!(s.connections[0].kind, "local");
        assert_eq!(s.connections[0].socket_path, "/tmp/my.sock");
        assert_eq!(s.active_connection_id, "local");
    }

    #[test]
    fn migrate_ensures_local_fallback_and_valid_active_id() {
        // 完全空配置 → 默认本地连接（Unix 桌面；Windows/Android 不注入 local 见各平台用例）
        let s = migrate_for(
            sanitize_for(parse_settings("{}"), Platform::Desktop),
            Platform::Desktop,
        );
        assert!(s.connections.iter().any(|c| c.kind == "local"));
        assert_eq!(s.active_connection_id, "local");

        // active_id 指向不存在的配置 → 回落 local
        let s2 = AppSettings {
            active_connection_id: "ghost".into(),
            ..AppSettings::default()
        };
        let s2 = migrate_for(sanitize_for(s2, Platform::Desktop), Platform::Desktop);
        assert_eq!(s2.active_connection_id, "local");
    }

    #[test]
    fn migrate_windows_does_not_inject_local() {
        // Windows 无本机 Docker socket：不注入 local，active_id 为空
        let s = migrate_for(AppSettings::default(), Platform::Windows);
        assert!(!s.connections.iter().any(|c| c.kind == "local"));
        assert_eq!(s.active_connection_id, "");

        // 旧配置仅有 docker_socket：Windows 上同样不生成 local 兜底
        let old = parse_settings(r#"{"docker_socket":"/var/run/docker.sock"}"#);
        let s = migrate_for(old, Platform::Windows);
        assert!(s.connections.iter().all(|c| c.kind != "local"));
    }

    #[test]
    fn migrate_windows_active_falls_back_to_first_remote() {
        // 迁移带入的 local 被清理后，active_id 回落首个远程连接
        let mut s = AppSettings::default();
        s.connections.push(ConnectionProfile::default_local());
        s.connections.push(ConnectionProfile {
            id: "r1".into(),
            name: "vps".into(),
            kind: "ssh".into(),
            host: "root@10.0.0.5".into(),
            ..Default::default()
        });
        s.active_connection_id = "local".into();
        let s = migrate_for(sanitize_for(s, Platform::Windows), Platform::Windows);
        assert!(s.connections.iter().all(|c| c.kind != "local"));
        assert_eq!(s.active_connection_id, "r1");
    }

    #[test]
    fn sanitize_connection_fields_and_ids() {
        let s = sanitize_for(
            AppSettings {
                connections: vec![
                    ConnectionProfile {
                        id: String::new(),
                        name: "  ".into(),
                        kind: "unknown".into(),
                        ..Default::default()
                    },
                    ConnectionProfile {
                        id: "dup".into(),
                        name: "a".into(),
                        kind: "tcp".into(),
                        host: "tcp://10.0.0.5".into(),
                        ..Default::default()
                    },
                    ConnectionProfile {
                        id: "dup".into(),
                        name: "b".into(),
                        kind: "tls".into(),
                        host: "https://10.0.0.5".into(),
                        ..Default::default()
                    },
                    // 缺 host 的远程连接应被丢弃
                    ConnectionProfile {
                        id: "dead".into(),
                        name: "c".into(),
                        kind: "ssh".into(),
                        ..Default::default()
                    },
                ],
                ..Default::default()
            },
            Platform::Desktop,
        );
        assert_eq!(s.connections.len(), 3);
        assert_eq!(s.connections[0].kind, "local");
        assert_eq!(s.connections[0].name, "未命名连接");
        assert_eq!(s.connections[1].host, "10.0.0.5:2375", "tcp 缺端口应补默认");
        assert_eq!(s.connections[2].host, "10.0.0.5:2376", "tls 缺端口应补默认");
        assert_ne!(
            s.connections[1].id, s.connections[2].id,
            "重复 id 应重新生成"
        );
    }

    #[test]
    fn normalize_conn_host_strips_scheme_and_fills_port() {
        assert_eq!(
            normalize_conn_host("tcp", " tcp://10.0.0.5 "),
            "10.0.0.5:2375"
        );
        assert_eq!(
            normalize_conn_host("tls", "https://10.0.0.5"),
            "10.0.0.5:2376"
        );
        assert_eq!(normalize_conn_host("tcp", "10.0.0.5:2377"), "10.0.0.5:2377");
        assert_eq!(
            normalize_conn_host("ssh", "ssh://root@10.0.0.5:2222"),
            "root@10.0.0.5:2222"
        );
        assert_eq!(normalize_conn_host("ssh", "root@10.0.0.5"), "root@10.0.0.5");
    }

    #[test]
    fn sanitize_ssh_auth() {
        let mk = |id: &str, auth: &str| ConnectionProfile {
            id: id.into(),
            name: "ssh".into(),
            kind: "ssh".into(),
            host: "root@10.0.0.5".into(),
            auth: auth.into(),
            ..Default::default()
        };
        let s = sanitize(AppSettings {
            connections: vec![
                mk("a", ""),    // 旧配置缺字段 → key
                mk("b", "key"), // 合法值保留
                mk("c", "password"),
                mk("d", "weird"), // 非法值回落 key
            ],
            ..Default::default()
        });
        assert_eq!(s.connections[0].auth, "key");
        assert_eq!(s.connections[1].auth, "key");
        assert_eq!(s.connections[2].auth, "password");
        assert_eq!(s.connections[3].auth, "key");

        // 非 ssh 连接的 ssh 专属字段应被清空
        let s = sanitize(AppSettings {
            connections: vec![ConnectionProfile {
                id: "t".into(),
                kind: "tcp".into(),
                host: "10.0.0.5:2375".into(),
                auth: "password".into(),
                secret_backend: "keyring".into(),
                ..Default::default()
            }],
            ..Default::default()
        });
        assert!(s.connections[0].auth.is_empty());
        assert!(s.connections[0].secret_backend.is_empty());
    }

    #[test]
    fn parse_old_profile_gains_ssh_defaults() {
        // 旧版本 settings.json 没有 auth 字段：serde default 补空串后 sanitize
        // 归一为 key；连接对象中的未知/废弃字段被 serde 忽略，不得影响解析
        let s = parse_settings(
            r#"{"connections":[{"id":"a","name":"vps","kind":"ssh","host":"root@10.0.0.5","legacy_a":1,"legacy_b":"x"}]}"#,
        );
        let s = sanitize(s);
        assert_eq!(s.connections[0].auth, "key");
        assert!(s.connections[0].secret_backend.is_empty());
    }

    #[test]
    fn display_url_reflects_kind() {
        assert_eq!(
            ConnectionProfile::default_local().display_url(),
            "unix:///var/run/docker.sock"
        );
        assert_eq!(
            ConnectionProfile {
                kind: "ssh".into(),
                host: "root@10.0.0.5".into(),
                ..Default::default()
            }
            .display_url(),
            "ssh://root@10.0.0.5"
        );
        assert_eq!(
            ConnectionProfile {
                kind: "tls".into(),
                host: "10.0.0.5:2376".into(),
                ..Default::default()
            }
            .display_url(),
            "https://10.0.0.5:2376"
        );
    }

    #[test]
    fn normalize_registry_host_strips_scheme_and_lowercases() {
        assert_eq!(
            normalize_registry_host(" registry.cn-hangzhou.aliyuncs.com "),
            "registry.cn-hangzhou.aliyuncs.com"
        );
        assert_eq!(
            normalize_registry_host("https://Harbor.Example.com/"),
            "harbor.example.com"
        );
        assert_eq!(
            normalize_registry_host("http://harbor.local:5000/"),
            "harbor.local:5000"
        );
        assert_eq!(normalize_registry_host("   "), "");
    }

    #[test]
    fn sanitize_registry_profiles_fields_and_ids() {
        let s = sanitize(AppSettings {
            registries: vec![
                RegistryProfile {
                    id: String::new(),
                    name: "  ".into(),
                    kind: "unknown".into(),
                    registry: " HTTPS://Aliyun.COM/ ".into(),
                    username: " user ".into(),
                    ..Default::default()
                },
                // 缺 registry 或 username 的凭据应被丢弃
                RegistryProfile {
                    id: "no-host".into(),
                    name: "a".into(),
                    kind: "harbor".into(),
                    username: "u".into(),
                    ..Default::default()
                },
                RegistryProfile {
                    id: "no-user".into(),
                    name: "b".into(),
                    kind: "harbor".into(),
                    registry: "h.local".into(),
                    ..Default::default()
                },
                // 重复 id 重新生成
                RegistryProfile {
                    id: "dup".into(),
                    name: "c".into(),
                    kind: "aliyun".into(),
                    registry: "r1.aliyuncs.com".into(),
                    username: "u1".into(),
                    ..Default::default()
                },
                RegistryProfile {
                    id: "dup".into(),
                    name: "d".into(),
                    kind: "aliyun".into(),
                    registry: "r2.aliyuncs.com".into(),
                    username: "u2".into(),
                    ..Default::default()
                },
            ],
            ..Default::default()
        });
        assert_eq!(s.registries.len(), 3);
        let first = &s.registries[0];
        assert_eq!(first.name, "未命名仓库");
        assert_eq!(first.kind, "generic", "未知 kind 应回落 generic");
        assert_eq!(first.registry, "aliyun.com");
        assert_eq!(first.username, "user");
        assert_eq!(
            first.secret_backend, "keyring",
            "非法 backend 应回落 keyring"
        );
        assert!(first.created_at > 0, "空 created_at 应回落当前时间");
        assert_ne!(s.registries[1].id, s.registries[2].id, "重复 id 应重新生成");
    }

    #[test]
    fn parse_keeps_registries_field_from_old_configs() {
        // 旧配置无 registries 字段 → serde default 补空列表；新配置可正常读回
        let old = parse_settings(r#"{"theme":"dark"}"#);
        assert!(old.registries.is_empty());
        let new = parse_settings(
            r#"{"registries":[{"id":"r1","name":"aliyun","kind":"aliyun","registry":"registry.cn-hangzhou.aliyuncs.com","username":"u","secret_backend":"keyring","created_at":100}]}"#,
        );
        assert_eq!(new.registries.len(), 1);
        assert_eq!(
            new.registries[0].registry,
            "registry.cn-hangzhou.aliyuncs.com"
        );
    }

    #[test]
    fn sanitize_compose_tracking_fields() {
        let mk_ssh = || ConnectionProfile {
            id: "ssh-1".into(),
            name: "vps".into(),
            kind: "ssh".into(),
            host: "root@10.0.0.5".into(),
            ..Default::default()
        };
        let s = sanitize_for(
            AppSettings {
                connections: vec![ConnectionProfile::default_local(), mk_ssh()],
                compose_projects: vec![
                    TrackedComposeProject {
                        connection_id: "local".into(),
                        name: "  app ".into(),
                        working_dir: " /tmp/app ".into(),
                        config_files: vec![" /tmp/app/compose.yaml ".into(), String::new()],
                        source: "weird".into(),
                        ..Default::default()
                    },
                    // 缺配置文件 → 丢弃
                    TrackedComposeProject {
                        connection_id: "local".into(),
                        name: "no-files".into(),
                        ..Default::default()
                    },
                    // 所属连接已删除 → 丢弃
                    TrackedComposeProject {
                        connection_id: "ghost".into(),
                        name: "orphan".into(),
                        config_files: vec!["/x/compose.yaml".into()],
                        ..Default::default()
                    },
                    // 同连接同名重复 → 保留首个
                    TrackedComposeProject {
                        connection_id: "local".into(),
                        name: "app".into(),
                        config_files: vec!["/y/compose.yaml".into()],
                        ..Default::default()
                    },
                ],
                compose_scan_dirs: vec![
                    ComposeScanDir {
                        connection_id: "local".into(),
                        path: " /tmp/stacks/ ".into(),
                        ..Default::default()
                    },
                    // 归一化后与上一条重复 → 丢弃
                    ComposeScanDir {
                        connection_id: "local".into(),
                        path: "/tmp/stacks".into(),
                        ..Default::default()
                    },
                    // 所属连接已删除 → 丢弃
                    ComposeScanDir {
                        connection_id: "ghost".into(),
                        path: "/x".into(),
                        ..Default::default()
                    },
                ],
                ..Default::default()
            },
            Platform::Desktop,
        );
        assert_eq!(s.compose_projects.len(), 1);
        let t = &s.compose_projects[0];
        assert_eq!(t.name, "app");
        assert_eq!(t.working_dir, "/tmp/app");
        assert_eq!(t.config_files, vec!["/tmp/app/compose.yaml"]);
        assert_eq!(t.source, "remembered", "非法 source 应回落 remembered");
        assert!(t.added_at > 0, "空 added_at 应回落当前时间");
        assert!(!t.id.is_empty(), "空 id 应回落自动生成");
        assert_eq!(s.compose_scan_dirs.len(), 1);
        assert_eq!(s.compose_scan_dirs[0].path, "/tmp/stacks");
        assert!(!s.compose_scan_dirs[0].id.is_empty());
    }
    #[test]
    fn parse_keeps_compose_tracking_from_old_configs() {
        // 旧配置无编排跟踪字段 → serde default 补空列表；新配置可正常读回
        let old = parse_settings(r#"{"theme":"dark"}"#);
        assert!(old.compose_projects.is_empty());
        assert!(old.compose_scan_dirs.is_empty());
        let new = parse_settings(
            r#"{"compose_projects":[{"connection_id":"local","name":"app","config_files":["/a/compose.yaml"],"source":"registered"}]}"#,
        );
        assert_eq!(new.compose_projects.len(), 1);
        assert_eq!(new.compose_projects[0].source, "registered");
    }
}
