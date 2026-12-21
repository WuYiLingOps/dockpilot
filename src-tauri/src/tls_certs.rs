//! TLS 证书导入（P1-3 Android）：把用户经 SAF 选择器的 ca/cert/key 三个 PEM
//! 复制进 `app_config_dir()/certs/{profile_id}/`，连接配置的 cert_path 指向该
//! 目录（conn.rs 的 tls 分支按 key.pem/cert.pem/ca.pem 布局读取，两端一致）。
//!
//! 桌面无此命令（用户直接填目录路径）；前端在 Android 用 3 个文件选择按钮替代
//! 目录输入。私钥按 0600 权限落盘（应用私有目录，其他应用不可读）。

use crate::docker::conn::CmdResult;

/// 校验 PEM 内容块头（私钥允许加密块，证书/CA 必须是 CERTIFICATE）
fn validate_pem(kind: &str, content: &str) -> Result<(), String> {
    match kind {
        "key" => {
            if !content.contains("-----BEGIN") {
                return Err(crate::i18n::t("err.notAPrivateKey").into());
            }
        }
        "cert" | "ca" => {
            if !content.contains("-----BEGIN CERTIFICATE-----") {
                return Err(crate::i18n::t("err.tlsCertNotCertificate").into());
            }
        }
        _ => return Err(crate::i18n::tr("err.unknownTlsCertKind", &[("kind", kind)])),
    }
    Ok(())
}

/// 导入单个证书文件：kind ∈ "ca" | "cert" | "key"，映射为 ca.pem/cert.pem/key.pem。
/// source 可为本地路径（桌面测试）或 content:// URI（Android SAF）
#[tauri::command]
pub async fn import_tls_cert(
    app: tauri::AppHandle,
    profile_id: String,
    kind: String,
    source: String,
) -> CmdResult<String> {
    let profile_id = profile_id.trim().to_string();
    if profile_id.is_empty() || profile_id.contains("..") || profile_id.contains('/') {
        return Err(crate::i18n::t("err.invalidFilePath").into());
    }
    if !matches!(kind.as_str(), "ca" | "cert" | "key") {
        return Err(crate::i18n::tr(
            "err.unknownTlsCertKind",
            &[("kind", &kind)],
        ));
    }
    let dir = crate::secret_store::config_dir(&app)?
        .join("certs")
        .join(&profile_id);
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|e| crate::i18n::tr("err.config_mkdir_failed", &[("err", &e.to_string())]))?;

    let content = if crate::host_file::is_content_uri(&source) {
        crate::host_file::read_text_limited(&source, 1024 * 1024)?
    } else {
        tokio::fs::read_to_string(source.trim())
            .await
            .map_err(|e| {
                crate::i18n::tr(
                    "err.hostFileReadFailed",
                    &[("path", &source), ("err", &e.to_string())],
                )
            })?
    };
    validate_pem(&kind, &content)?;

    let dest = dir.join(format!("{kind}.pem"));
    #[cfg(unix)]
    {
        use std::io::Write;
        use std::os::unix::fs::OpenOptionsExt;
        let mut f = std::fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(0o600)
            .open(&dest)
            .map_err(|e| {
                crate::i18n::tr(
                    "err.hostFileWriteFailed",
                    &[
                        ("path", &dest.display().to_string()),
                        ("err", &e.to_string()),
                    ],
                )
            })?;
        f.write_all(content.as_bytes()).map_err(|e| {
            crate::i18n::tr(
                "err.hostFileWriteFailed",
                &[
                    ("path", &dest.display().to_string()),
                    ("err", &e.to_string()),
                ],
            )
        })?;
    }
    #[cfg(not(unix))]
    {
        tokio::fs::write(&dest, content.as_bytes())
            .await
            .map_err(|e| {
                crate::i18n::tr(
                    "err.hostFileWriteFailed",
                    &[
                        ("path", &dest.display().to_string()),
                        ("err", &e.to_string()),
                    ],
                )
            })?;
    }
    log::info!(
        "{}",
        crate::i18n::tr(
            "log.tlsCertImported",
            &[("kind", &kind), ("profile", &profile_id)],
        )
    );
    Ok(dir.to_string_lossy().into_owned())
}

/// 连接删除时清理其证书目录（尽力而为；注册进 set_settings 的清理链或由前端显式调用）
pub fn cleanup_certs_dir(app: &tauri::AppHandle, profile_id: &str) {
    if profile_id.is_empty() || profile_id.contains("..") || profile_id.contains('/') {
        return;
    }
    if let Ok(dir) = crate::secret_store::config_dir(app) {
        let dir = dir.join("certs").join(profile_id);
        if dir.exists() {
            let _ = std::fs::remove_dir_all(&dir);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pem_validation_by_kind() {
        assert!(validate_pem("key", "-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n").is_ok());
        assert!(validate_pem("key", "-----BEGIN RSA PRIVATE KEY-----\nabc\n").is_ok());
        assert!(validate_pem("key", "hello").is_err());
        assert!(validate_pem("cert", "-----BEGIN CERTIFICATE-----\nabc\n").is_ok());
        assert!(validate_pem("ca", "-----BEGIN CERTIFICATE-----\nabc\n").is_ok());
        // 私钥块不能当证书用
        assert!(validate_pem("cert", "-----BEGIN PRIVATE KEY-----\nabc\n").is_err());
        assert!(validate_pem("other", "x").is_err());
    }
}
