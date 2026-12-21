//! 统一 reqwest 客户端构造：所有出站 HTTPS 请求共用同一 TLS 基线。
//!
//! reqwest 0.13 改用 `rustls-no-provider`（平台 verifier 在 Android 需 Kotlin
//! 组件 + JNI，缺失即 panic），TLS provider 由进程启动时安装的 ring 承担；
//! 根证书统一预配 webpki 目录（桌面曾依赖 rustls-platform-verifier 读系统
//! CA，Android 无该组件，两端统一走内置根证书，行为一致且免平台差异）。
//!
//! GitHub API / Releases、镜像源测速、registry 探测全部经此构造。

use std::sync::OnceLock;

use rustls::crypto::ring::default_provider;
use rustls::{ClientConfig, RootCertStore};

/// 预配 webpki 根证书的 rustls ClientConfig（进程内共享，构造一次）
fn tls_config(danger_accept_invalid: bool) -> Result<ClientConfig, String> {
    let provider = default_provider();
    let builder = ClientConfig::builder_with_provider(provider.into())
        .with_safe_default_protocol_versions()
        .map_err(|e| crate::i18n::tr("err.tlsConfigFailed", &[("err", &e.to_string())]))?;
    if danger_accept_invalid {
        Ok(builder
            .dangerous()
            .with_custom_certificate_verifier(std::sync::Arc::new(danger::NoVerifier))
            .with_no_client_auth())
    } else {
        let mut roots = RootCertStore::empty();
        roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
        Ok(builder.with_root_certificates(roots).with_no_client_auth())
    }
}

/// 跳过证书校验的 verifier（registry 自签名 HTTPS 探测专用）
mod danger {
    use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
    use rustls::pki_types::{CertificateDer, ServerName, UnixTime};

    /// 完全跳过服务端证书校验（与 reqwest 的 danger_accept_invalid_certs 等价，
    /// 仅用于用户显式开启的 registry 探测）
    #[derive(Debug)]
    pub struct NoVerifier;

    impl ServerCertVerifier for NoVerifier {
        fn verify_server_cert(
            &self,
            _end_entity: &CertificateDer<'_>,
            _intermediates: &[CertificateDer<'_>],
            _server_name: &ServerName<'_>,
            _ocsp_response: &[u8],
            _now: UnixTime,
        ) -> Result<ServerCertVerified, rustls::Error> {
            Ok(ServerCertVerified::assertion())
        }

        fn verify_tls12_signature(
            &self,
            _message: &[u8],
            _cert: &CertificateDer<'_>,
            _dss: &rustls::DigitallySignedStruct,
        ) -> Result<HandshakeSignatureValid, rustls::Error> {
            Ok(HandshakeSignatureValid::assertion())
        }

        fn verify_tls13_signature(
            &self,
            _message: &[u8],
            _cert: &CertificateDer<'_>,
            _dss: &rustls::DigitallySignedStruct,
        ) -> Result<HandshakeSignatureValid, rustls::Error> {
            Ok(HandshakeSignatureValid::assertion())
        }

        fn supported_verify_schemes(&self) -> Vec<rustls::SignatureScheme> {
            rustls::crypto::ring::default_provider()
                .signature_verification_algorithms
                .supported_schemes()
        }
    }
}

/// 供调用方自带超时策略的 builder 使用（如大文件下载的连接/读超时）：
/// 仅提供统一 TLS 配置，其余参数由调用方自行设置（Android 无下载更新，
/// 该路径仅桌面编译）
#[cfg(not(target_os = "android"))]
pub fn tls_config_for(danger_accept_invalid: bool) -> ClientConfig {
    tls_config(danger_accept_invalid).expect("构建 TLS 配置失败")
}

/// 基线客户端：webpki 根证书 + 进程 ring provider。
/// `timeout` 为整体请求超时（None = 不超时，由调用方自行控制）
pub fn build(timeout: Option<std::time::Duration>) -> Result<reqwest::Client, String> {
    build_with(timeout, None, false)
}

/// 完整参数客户端：可附带 User-Agent 与跳过证书校验
pub fn build_with(
    timeout: Option<std::time::Duration>,
    user_agent: Option<&str>,
    danger_accept_invalid: bool,
) -> Result<reqwest::Client, String> {
    let config = tls_config(danger_accept_invalid)?;
    let mut b = reqwest::Client::builder().tls_backend_preconfigured(config);
    if let Some(t) = timeout {
        b = b.timeout(t);
    }
    if let Some(ua) = user_agent {
        b = b.user_agent(ua);
    }
    b.build()
        .map_err(|e| crate::i18n::tr("err.httpClientCreateFailed", &[("err", &e.to_string())]))
}

/// 进程级共享基线客户端（15s 超时）：github_sync / app_update 检查更新共用
pub fn shared() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        build(Some(std::time::Duration::from_secs(15))).expect("构建共享 HTTP 客户端失败")
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn build_baseline_client_ok() {
        let c = build(Some(std::time::Duration::from_secs(5)));
        assert!(c.is_ok(), "基线客户端构造失败: {c:?}");
    }

    #[test]
    fn build_danger_client_ok() {
        let c = build_with(None, Some("DockPilot-test"), true);
        assert!(c.is_ok(), "跳过校验客户端构造失败: {c:?}");
    }
}
