//! 镜像仓库凭据管理：元数据（名称/地址/用户名）存 settings.json，
//! 密码存 secret_store（系统钥匙串，回退机器绑定加密文件）。
//!
//! 阿里云 ACR 与 Harbor 均为 Docker Registry v2 兼容协议：
//! 测试连接按 `/v2/` 探测 + WWW-Authenticate 分派（Bearer token 流 / Basic）。
//! 地址填官方源别名 docker.io 时自动路由到实际 API 主机 registry-1.docker.io。

use serde::{Deserialize, Serialize};
use std::time::Instant;

use crate::docker::conn::CmdResult;
use crate::secret_store::{self, SecretBackend};
use crate::settings::{self, AppSettings, RegistryProfile};

/// 官方源的引用别名（镜像引用里无域名前缀 = docker.io）
pub const DOCKERHUB_HOST: &str = "docker.io";
/// 官方源实际的 Registry v2 API 主机（docker.io 本身不提供 /v2/ 端点）
const DOCKERHUB_API_HOST: &str = "registry-1.docker.io";

/// 凭据档案地址 → 实际探测/认证的 API 主机（官方源别名 docker.io 归一到 registry-1.docker.io）
fn api_host(registry: &str) -> &str {
    if registry == DOCKERHUB_HOST {
        DOCKERHUB_API_HOST
    } else {
        registry
    }
}

/// 发给前端的凭据档案（脱敏，不含密码）
#[derive(Debug, Clone, Serialize)]
pub struct RegistryDto {
    pub id: String,
    pub name: String,
    /// "aliyun" | "harbor" | "generic"
    pub kind: String,
    pub registry: String,
    pub username: String,
    /// 密钥实际存储位置："keyring" | "file"
    pub secret_backend: String,
    /// 测试连接时跳过 TLS 证书校验（自签名 Harbor 用）
    pub skip_tls_verify: bool,
    /// 推送目标默认命名空间（可空；推送弹窗预填仓库名用）
    pub default_namespace: String,
    pub created_at: i64,
}

impl From<&RegistryProfile> for RegistryDto {
    fn from(p: &RegistryProfile) -> Self {
        Self {
            id: p.id.clone(),
            name: p.name.clone(),
            kind: p.kind.clone(),
            registry: p.registry.clone(),
            username: p.username.clone(),
            secret_backend: p.secret_backend.clone(),
            skip_tls_verify: p.skip_tls_verify,
            default_namespace: p.default_namespace.clone(),
            created_at: p.created_at,
        }
    }
}

/// 前端提交的保存规格；id 为 Some 且已存在时为编辑，否则新建。
/// password 为空串/None 表示"不修改密码"（编辑时）。
#[derive(Debug, Clone, Deserialize)]
pub struct RegistrySpec {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    pub kind: String,
    pub registry: String,
    pub username: String,
    #[serde(default)]
    pub password: Option<String>,
    #[serde(default)]
    pub skip_tls_verify: bool,
    /// 推送目标默认命名空间（可空；serde default 兼容旧前端调用）
    #[serde(default)]
    pub default_namespace: String,
}

/// 测试连接结果（同 ConnectionTestResult 风格：结构化返回而非抛错）
#[derive(Debug, Clone, Serialize)]
pub struct RegistryTestResult {
    pub ok: bool,
    pub latency_ms: u64,
    pub error: Option<String>,
    /// 经 HTTP（非 HTTPS）访问成功：推送前需在 daemon.json 配置 insecure-registries
    pub via_http: bool,
}

/// 密钥库中的条目 id（档案 id → 密钥键）
pub fn secret_key(profile_id: &str) -> String {
    format!("registry/{profile_id}")
}

fn find_profile<'a>(s: &'a AppSettings, id: &str) -> Result<&'a RegistryProfile, String> {
    s.registries
        .iter()
        .find(|r| r.id == id)
        .ok_or_else(|| crate::i18n::t("err.registryNotFound").to_string())
}

#[tauri::command]
pub async fn list_registries(app: tauri::AppHandle) -> CmdResult<Vec<RegistryDto>> {
    let s = settings::load(&app);
    Ok(s.registries.iter().map(RegistryDto::from).collect())
}

/// 新建或编辑凭据；密码仅在非空时更新（编辑留空 = 保留原密码）
#[tauri::command]
pub async fn save_registry(app: tauri::AppHandle, spec: RegistrySpec) -> CmdResult<RegistryDto> {
    let kind = spec.kind.trim().to_string();
    let registry = settings::normalize_registry_host(&spec.registry);
    if registry.is_empty() {
        return Err(crate::i18n::t("err.registryAddrRequired").into());
    }
    if registry.contains(char::is_whitespace) || registry.contains('/') {
        return Err(crate::i18n::t("err.registryAddrFormat").into());
    }
    let username = spec.username.trim().to_string();
    if username.is_empty() {
        return Err(crate::i18n::t("err.registryUserRequired").into());
    }

    let mut s = settings::load(&app);
    let existing = spec
        .id
        .as_deref()
        .and_then(|id| s.registries.iter().find(|r| r.id == id).cloned());
    log::info!(
        "{}",
        crate::i18n::tr(
            "log.registrySaved",
            &[
                (
                    "op",
                    if existing.is_some() {
                        crate::i18n::t("log.registryUpdate")
                    } else {
                        crate::i18n::t("log.registryAdd")
                    }
                ),
                ("name", spec.name.trim()),
                ("registry", &registry),
            ]
        )
    );

    let (mut profile, is_new) = match existing {
        Some(p) => (p, false),
        None => (
            RegistryProfile {
                id: uuid::Uuid::new_v4().to_string(),
                created_at: std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_secs() as i64)
                    .unwrap_or(0),
                ..Default::default()
            },
            true,
        ),
    };

    profile.name = spec.name.trim().to_string();
    profile.kind = kind;
    profile.registry = registry;
    profile.username = username;
    profile.skip_tls_verify = spec.skip_tls_verify;
    // 默认命名空间：去首尾空白与斜杠（与 sanitize 同规则）
    profile.default_namespace = spec
        .default_namespace
        .trim()
        .trim_matches('/')
        .to_string();

    // 密码：非空才写入密钥库；新建必须提供
    let password = spec.password.unwrap_or_default();
    if !password.is_empty() {
        let dir = secret_store::config_dir(&app)?;
        let backend = secret_store::save_secret(&dir, &secret_key(&profile.id), &password)?;
        profile.secret_backend = backend.as_str().to_string();
    } else if is_new {
        return Err(crate::i18n::t("err.registryPasswordRequired").into());
    }

    s.registries.retain(|r| r.id != profile.id);
    s.registries.push(profile.clone());
    settings::save(&app, &s)?;
    Ok(RegistryDto::from(&profile))
}

/// 删除凭据档案并尽力清理密钥；密钥清理失败时如实报错（档案已删除）
#[tauri::command]
pub async fn remove_registry(app: tauri::AppHandle, id: String) -> CmdResult<()> {
    let mut s = settings::load(&app);
    let profile = find_profile(&s, &id)?.clone();
    log::info!(
        "{}",
        crate::i18n::tr("log.registryDeleted", &[("name", &profile.name)])
    );
    s.registries.retain(|r| r.id != id);
    settings::save(&app, &s)?;

    let dir = secret_store::config_dir(&app)?;
    let backend = SecretBackend::parse(&profile.secret_backend).unwrap_or(SecretBackend::Keyring);
    if let Err(e) = secret_store::delete_secret_any(&dir, &secret_key(&id), backend) {
        return Err(crate::i18n::tr(
            "err.registryKeyCleanupFailed",
            &[("err", &e.to_string())],
        ));
    }
    Ok(())
}

/// 测试仓库连通性与凭据有效性（HTTPS 失败时自动尝试 HTTP 并标记 via_http）
#[tauri::command]
pub async fn test_registry(
    app: tauri::AppHandle,
    id: String,
    skip_tls_verify: Option<bool>,
) -> CmdResult<RegistryTestResult> {
    let s = settings::load(&app);
    let profile = find_profile(&s, &id)?.clone();

    let dir = secret_store::config_dir(&app)?;
    let backend = SecretBackend::parse(&profile.secret_backend).unwrap_or(SecretBackend::Keyring);
    let password = secret_store::load_secret_any(&dir, &secret_key(&id), backend)?
        .ok_or_else(|| crate::i18n::t("err.registryNoSavedPassword").to_string())?;

    // 未显式指定时使用凭据档案中保存的开关
    let skip_tls = skip_tls_verify.unwrap_or(profile.skip_tls_verify);
    let result = probe_registry(&profile.registry, &profile.username, &password, skip_tls).await;
    if result.ok {
        log::info!(
            "{}",
            crate::i18n::tr(
                "log.registryTestOk",
                &[
                    ("name", &profile.name),
                    ("ms", &result.latency_ms.to_string()),
                    (
                        "http",
                        if result.via_http {
                            crate::i18n::t("log.registryHttpFallback")
                        } else {
                            ""
                        }
                    ),
                ]
            )
        );
    } else {
        log::warn!(
            "{}",
            crate::i18n::tr(
                "log.registryTestFailed",
                &[
                    ("name", &profile.name),
                    (
                        "err",
                        result
                            .error
                            .as_deref()
                            .unwrap_or_else(|| crate::i18n::t("err.unknown"))
                    ),
                ]
            )
        );
    }
    Ok(result)
}

/// 按标准 Docker Registry v2 探测：/v2/ 未认证请求 → 按 WWW-Authenticate 分派验证
async fn probe_registry(
    registry: &str,
    username: &str,
    password: &str,
    skip_tls_verify: bool,
) -> RegistryTestResult {
    let start = Instant::now();
    let (result, via_http) =
        for_https_then_http(registry, username, password, skip_tls_verify).await;

    RegistryTestResult {
        ok: result.is_ok(),
        latency_ms: start.elapsed().as_millis() as u64,
        error: result.err().map(|e| {
            if let Some(hint) = crate::docker::push::push_error_hint(&e) {
                format!(
                    "{e}{}",
                    crate::i18n::tr("log.hintPrefix", &[("hint", &hint)])
                )
            } else {
                e
            }
        }),
        via_http,
    }
}

/// 传输层失败（连接不上/TLS 异常）错误的前缀；据此决定是否回退 HTTP 重试
fn transport_err_prefix() -> String {
    crate::i18n::t("err.registryTransport").to_string()
}

fn build_client(skip_tls_verify: bool) -> Result<reqwest::Client, String> {
    // 统一 TLS 基线（rustls-no-provider + ring + webpki 根证书）；
    // skip_tls_verify 用自实现的 NoVerifier（见 http_client::tls_config）
    crate::http_client::build_with(
        Some(std::time::Duration::from_secs(8)),
        None,
        skip_tls_verify,
    )
}

async fn for_https_then_http(
    registry: &str,
    username: &str,
    password: &str,
    skip_tls_verify: bool,
) -> (Result<(), String>, bool) {
    let mut last_err = String::new();
    let host = api_host(registry);
    for (scheme, via_http) in [("https", false), ("http", true)] {
        let base = format!("{scheme}://{host}");
        match probe_base(&base, username, password, skip_tls_verify).await {
            Ok(()) => return (Ok(()), via_http),
            Err(e) => {
                last_err = e;
                // 仅传输层错误才值得再试 HTTP；认证失败等应用层错误直接返回
                if !last_err.starts_with(&transport_err_prefix()) {
                    return (Err(last_err), false);
                }
            }
        }
    }
    (Err(last_err), false)
}

async fn probe_base(
    base: &str,
    username: &str,
    password: &str,
    skip_tls_verify: bool,
) -> Result<(), String> {
    let client = build_client(skip_tls_verify)?;
    let resp = client
        .get(format!("{base}/v2/"))
        .send()
        .await
        .map_err(|e| crate::i18n::tr("err.registryProbeFailed", &[("err", &e.to_string())]))?;

    match resp.status() {
        reqwest::StatusCode::OK => Ok(()),
        reqwest::StatusCode::UNAUTHORIZED => {
            let www_auth = resp
                .headers()
                .get(reqwest::header::WWW_AUTHENTICATE)
                .and_then(|v| v.to_str().ok())
                .unwrap_or("")
                .to_string();
            verify_with_challenge(&client, base, username, password, &www_auth).await
        }
        status => Err(crate::i18n::tr(
            "err.registryBadStatus",
            &[("status", &status.to_string())],
        )),
    }
}

/// 按 WWW-Authenticate 挑战验证凭据：Bearer 走 token 流，Basic 直接重试
async fn verify_with_challenge(
    client: &reqwest::Client,
    base: &str,
    username: &str,
    password: &str,
    www_auth: &str,
) -> Result<(), String> {
    if let Some(realm) = parse_challenge_param(www_auth, "realm") {
        // Bearer token 流（阿里云 ACR / Harbor / distribution 均此流程）
        let mut url = reqwest::Url::parse(&realm)
            .map_err(|e| crate::i18n::tr("err.authRealmInvalid", &[("err", &e.to_string())]))?;
        if let Some(service) = parse_challenge_param(www_auth, "service") {
            url.query_pairs_mut().append_pair("service", &service);
        }
        url.query_pairs_mut().append_pair("account", username);

        let token_resp = client
            .get(url)
            .basic_auth(username, Some(password))
            .send()
            .await
            .map_err(|e| crate::i18n::tr("err.authRequestFailed", &[("err", &e.to_string())]))?;

        if token_resp.status() == reqwest::StatusCode::UNAUTHORIZED {
            return Err(crate::i18n::t("err.authUnauthorized401").into());
        }
        if !token_resp.status().is_success() {
            return Err(crate::i18n::tr(
                "err.authBadStatus",
                &[("status", &token_resp.status().to_string())],
            ));
        }
        #[derive(Deserialize)]
        struct TokenResp {
            #[serde(default)]
            token: Option<String>,
            #[serde(default)]
            access_token: Option<String>,
        }
        let tr: TokenResp = token_resp
            .json()
            .await
            .map_err(|e| crate::i18n::tr("err.authParseFailed", &[("err", &e.to_string())]))?;
        let token = tr
            .token
            .or(tr.access_token)
            .ok_or_else(|| crate::i18n::t("err.authNoToken").to_string())?;

        let ping = client
            .get(format!("{base}/v2/"))
            .bearer_auth(&token)
            .send()
            .await
            .map_err(|e| crate::i18n::tr("err.registryProbeFailed", &[("err", &e.to_string())]))?;
        if ping.status() == reqwest::StatusCode::OK {
            return Ok(());
        }
        return Err(crate::i18n::tr(
            "err.registryAuthRejected",
            &[("status", &ping.status().to_string())],
        ));
    }

    // Basic 认证或未知挑战：带凭据重试 /v2/
    let resp = client
        .get(format!("{base}/v2/"))
        .basic_auth(username, Some(password))
        .send()
        .await
        .map_err(|e| crate::i18n::tr("err.registryProbeFailed", &[("err", &e.to_string())]))?;
    match resp.status() {
        reqwest::StatusCode::OK => Ok(()),
        reqwest::StatusCode::UNAUTHORIZED => Err(crate::i18n::t("err.authUnauthorized401").into()),
        status => Err(crate::i18n::tr(
            "err.registryBadStatus",
            &[("status", &status.to_string())],
        )),
    }
}

/// 从 `Bearer realm="…",service="…"` 中取参数值（容忍单/双引号与参数顺序）。
/// 在小写副本中定位 key、回原串切片取值，保持值的大小写。
fn parse_challenge_param(www_auth: &str, key: &str) -> Option<String> {
    let lower = www_auth.to_lowercase();
    let key_prefix = format!("{key}=");
    let idx = lower.find(&key_prefix)?;
    let rest = www_auth[idx + key_prefix.len()..].trim_start();
    for q in ['"', '\''] {
        if let Some(inner) = rest.strip_prefix(q) {
            let end = inner.find(q)?;
            return Some(inner[..end].to_string());
        }
    }
    // 无引号：取到逗号或结尾
    let end = rest.find(',').unwrap_or(rest.len());
    Some(rest[..end].trim_end().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn challenge_param_parses_bearer_header() {
        let h = r#"Bearer realm="https://auth.example.com/token",service="registry.docker.io",scope="repository:foo/bar:pull""#;
        assert_eq!(
            parse_challenge_param(h, "realm").as_deref(),
            Some("https://auth.example.com/token")
        );
        assert_eq!(
            parse_challenge_param(h, "service").as_deref(),
            Some("registry.docker.io")
        );
        assert_eq!(
            parse_challenge_param(h, "scope").as_deref(),
            Some("repository:foo/bar:pull")
        );
        assert_eq!(parse_challenge_param(h, "missing"), None);
    }

    #[test]
    fn challenge_param_handles_single_quotes_and_order() {
        let h = "Bearer service='harbor.local', realm='https://harbor.local/service/token'";
        assert_eq!(
            parse_challenge_param(h, "realm").as_deref(),
            Some("https://harbor.local/service/token")
        );
        assert_eq!(
            parse_challenge_param(h, "service").as_deref(),
            Some("harbor.local")
        );
        // 无引号 + 逗号分隔
        let h2 = "Basic realm=restricted, charset=UTF-8";
        assert_eq!(
            parse_challenge_param(h2, "realm").as_deref(),
            Some("restricted")
        );
    }
    #[test]
    fn api_host_routes_dockerhub_to_registry_endpoint() {
        assert_eq!(api_host("docker.io"), "registry-1.docker.io");
        assert_eq!(api_host("harbor.local:8443"), "harbor.local:8443");
    }
}
