//! 主机文件读写抽象（P1-3）：桌面按本地路径直接处理；Android 对
//! `content://` URI 走 tauri-plugin-fs 的 `app.fs().open(FilePath::Url)`，
//! 普通路径仍走 std::fs。目录树的 SAF 复制由 android_bridge 承担，
//! 本模块只处理"单文件流"。

#![allow(dead_code)] // P1-3 接入各模块后逐步消化

use std::io::{Read, Write};
use std::path::Path;
#[cfg(target_os = "android")]
use tauri::Manager;

/// 是否 content:// URI（Android 系统文件选择器返回形态）
pub fn is_content_uri(path: &str) -> bool {
    path.starts_with("content://")
}

/// 读全部字节（上限保护：超过 max_bytes 返回错误，防止把大文件读进内存）
pub fn read_limited(path: &str, max_bytes: u64) -> Result<Vec<u8>, String> {
    if is_content_uri(path) {
        read_uri_limited(path, max_bytes)
    } else {
        let f = std::fs::File::open(path).map_err(|e| {
            crate::i18n::tr(
                "err.hostFileOpenFailed",
                &[("path", path), ("err", &e.to_string())],
            )
        })?;
        let meta = f.metadata().map_err(|e| {
            crate::i18n::tr(
                "err.hostFileOpenFailed",
                &[("path", path), ("err", &e.to_string())],
            )
        })?;
        if meta.len() > max_bytes {
            return Err(crate::i18n::t("err.hostFileTooLarge").to_string());
        }
        let mut buf = Vec::with_capacity(meta.len() as usize);
        (&f).take(max_bytes).read_to_end(&mut buf).map_err(|e| {
            crate::i18n::tr(
                "err.hostFileReadFailed",
                &[("path", path), ("err", &e.to_string())],
            )
        })?;
        Ok(buf)
    }
}

/// 读文本（UTF-8 校验）
pub fn read_text_limited(path: &str, max_bytes: u64) -> Result<String, String> {
    let bytes = read_limited(path, max_bytes)?;
    String::from_utf8(bytes)
        .map_err(|e| crate::i18n::tr("err.hostFileNotUtf8", &[("err", &e.to_string())]))
}

/// 写全部字节（content:// 走 fs 插件；桌面路径 tmp+rename 原子写由调用方决定，
/// 本函数直接写——调用方多为"导出到用户选择的目标"，无需原子语义）
pub fn write_all(path: &str, data: &[u8]) -> Result<(), String> {
    if is_content_uri(path) {
        write_uri(path, data)
    } else {
        std::fs::write(path, data).map_err(|e| {
            crate::i18n::tr(
                "err.hostFileWriteFailed",
                &[("path", path), ("err", &e.to_string())],
            )
        })
    }
}

/// 追加写入（流式导出用）
pub fn append(path: &str, data: &[u8]) -> Result<(), String> {
    if is_content_uri(path) {
        append_uri(path, data)
    } else {
        let mut f = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
            .map_err(|e| {
                crate::i18n::tr(
                    "err.hostFileOpenFailed",
                    &[("path", path), ("err", &e.to_string())],
                )
            })?;
        f.write_all(data).map_err(|e| {
            crate::i18n::tr(
                "err.hostFileWriteFailed",
                &[("path", path), ("err", &e.to_string())],
            )
        })
    }
}

/// 删除文件（尽力而为）
pub fn remove_file(path: &str) -> Result<(), String> {
    if is_content_uri(path) {
        // content:// 删除经 DocumentsContract（Kotlin 侧更可靠；Rust 侧用 fs 插件
        // 的 remove 也走同一通道）。暂不支持：调用方在 Android 上避免删除 URI 文件
        Err(crate::i18n::t("err.hostFileDeleteUnsupported").to_string())
    } else {
        std::fs::remove_file(path).map_err(|e| {
            crate::i18n::tr(
                "err.hostFileRemoveFailed",
                &[("path", path), ("err", &e.to_string())],
            )
        })
    }
}

/// 文件名（content:// 取 document 段解码后的最后一段；路径取 file_name）
pub fn file_name(path: &str) -> String {
    if is_content_uri(path) {
        // content://…/document/primary%3ADownload%2Fx.tar → 解码 → 取末段
        // （document 参数为 tree/document id，解码后形如 primary:Download/x.tar）
        let last = path.rsplit('/').next().unwrap_or(path);
        let decoded = percent_decode(last);
        decoded
            .rsplit(&['/', ':'][..])
            .next()
            .unwrap_or(&decoded)
            .to_string()
    } else {
        Path::new(path)
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| path.to_string())
    }
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

// ---------------------------------------------------------------------------
// content:// 实现：经 tauri-plugin-fs（Android feature 下提供 open 接口）
// ---------------------------------------------------------------------------

#[cfg(target_os = "android")]
fn resolve_fs_path(uri: &str) -> Result<tauri_plugin_fs::FilePath, String> {
    use tauri_plugin_fs::FilePath;
    // url crate 经 tauri-plugin-fs 传递可用（FilePath::Url 的字段类型）
    let url: url::Url = uri.parse().map_err(|e: url::ParseError| {
        crate::i18n::tr(
            "err.hostFileOpenFailed",
            &[("path", uri), ("err", &e.to_string())],
        )
    })?;
    Ok(FilePath::Url(url))
}

#[cfg(target_os = "android")]
fn read_uri_limited(uri: &str, max_bytes: u64) -> Result<Vec<u8>, String> {
    read_uri_limited_with_app(app_handle_static()?, uri, max_bytes)
}

// tauri-plugin-fs 的 open 需要 AppHandle；模块级函数签名统一带 app，
// 上面的便捷包装用于无 app 上下文的调用点（P1-3 接入时改为显式传参）
#[cfg(target_os = "android")]
static APP_HANDLE: std::sync::OnceLock<tauri::AppHandle> = std::sync::OnceLock::new();

#[cfg(target_os = "android")]
fn app_handle_static() -> Result<&'static tauri::AppHandle, String> {
    APP_HANDLE
        .get()
        .ok_or_else(|| crate::i18n::t("err.hostFileAppNotInit").to_string())
}

/// setup 时缓存 AppHandle（content:// 流操作需要）
#[cfg(target_os = "android")]
pub fn init_app_handle(app: &tauri::AppHandle) {
    let _ = APP_HANDLE.set(app.clone());
}

#[cfg(target_os = "android")]
fn read_uri_limited_with_app(
    app: &tauri::AppHandle,
    uri: &str,
    max_bytes: u64,
) -> Result<Vec<u8>, String> {
    let fs = app.state::<tauri_plugin_fs::Fs<tauri::Wry>>();
    let path = resolve_fs_path(uri)?;
    let f = fs
        .open(
            path,
            tauri_plugin_fs::OpenOptions::new().read(true).to_owned(),
        )
        .map_err(|e: std::io::Error| {
            crate::i18n::tr(
                "err.hostFileOpenFailed",
                &[("path", uri), ("err", &e.to_string())],
            )
        })?;
    let mut buf = Vec::new();
    f.take(max_bytes).read_to_end(&mut buf).map_err(|e| {
        crate::i18n::tr(
            "err.hostFileReadFailed",
            &[("path", uri), ("err", &e.to_string())],
        )
    })?;
    if buf.len() as u64 >= max_bytes {
        return Err(crate::i18n::t("err.hostFileTooLarge").to_string());
    }
    Ok(buf)
}

#[cfg(target_os = "android")]
fn write_uri(uri: &str, data: &[u8]) -> Result<(), String> {
    let app = app_handle_static()?;
    use std::io::Write;
    let fs = app.state::<tauri_plugin_fs::Fs<tauri::Wry>>();
    let path = resolve_fs_path(uri)?;
    let mut f = fs
        .open(
            path,
            tauri_plugin_fs::OpenOptions::new()
                .write(true)
                .truncate(true)
                .to_owned(),
        )
        .map_err(|e| {
            crate::i18n::tr(
                "err.hostFileOpenFailed",
                &[("path", uri), ("err", &e.to_string())],
            )
        })?;
    f.write_all(data).map_err(|e| {
        crate::i18n::tr(
            "err.hostFileWriteFailed",
            &[("path", uri), ("err", &e.to_string())],
        )
    })
}

#[cfg(target_os = "android")]
fn append_uri(uri: &str, data: &[u8]) -> Result<(), String> {
    // SAF 的 content:// 不支持追加语义（truncate 模式），按整写处理
    write_uri(uri, data)
}

#[cfg(not(target_os = "android"))]
fn read_uri_limited(_uri: &str, _max: u64) -> Result<Vec<u8>, String> {
    unreachable!("content:// 仅存在于 Android")
}

#[cfg(not(target_os = "android"))]
fn write_uri(_uri: &str, _data: &[u8]) -> Result<(), String> {
    unreachable!("content:// 仅存在于 Android")
}

#[cfg(not(target_os = "android"))]
fn append_uri(_uri: &str, _data: &[u8]) -> Result<(), String> {
    unreachable!("content:// 仅存在于 Android")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn content_uri_detection() {
        assert!(is_content_uri(
            "content://com.android.providers.downloads/x"
        ));
        assert!(!is_content_uri("/home/user/a.tar"));
        assert!(!is_content_uri("C:\\Users\\a.tar"));
    }

    #[test]
    fn file_name_extraction() {
        assert_eq!(file_name("/tmp/a.tar"), "a.tar");
        assert_eq!(
            file_name("content://x/document/primary%3ADownload%2Fb.tar"),
            "b.tar"
        );
    }

    // Windows 风格路径仅在 Windows 上按 Path::file_name 取末段；
    // 非 Windows 下反斜杠是合法文件名字符，整串会被当作文件名返回
    #[test]
    #[cfg(windows)]
    fn file_name_extraction_windows_path() {
        assert_eq!(file_name("C:\\Users\\c.txt"), "c.txt");
    }

    #[test]
    fn read_write_roundtrip_local() {
        let dir =
            std::env::temp_dir().join(format!("dockpilot-hf-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("t.txt");
        let path = p.to_string_lossy().to_string();
        write_all(&path, b"hello").unwrap();
        assert_eq!(read_text_limited(&path, 100).unwrap(), "hello");
        append(&path, b" world").unwrap();
        assert_eq!(read_text_limited(&path, 100).unwrap(), "hello world");
        assert!(read_limited(&path, 3).is_err(), "超限应报错");
        remove_file(&path).unwrap();
        std::fs::remove_dir_all(&dir).ok();
    }
}
