# DockPilot Android 手机端 v2.0.0 实施计划

## Context

DockPilot 目前是 Tauri 2 桌面应用（Rust 后端 + React 19/Tailwind 4 前端）。本次目标是新增 **Android 手机端**，版本规划为 **v2.0.0**，与桌面端共享同一代码库与发布流程。已确认范围：

- **仅 Android**；手机端**只做远程 Docker 连接**（SSH / TLS / TCP），不做本机 Docker，不部署服务端。
- **首版功能全量对齐**；桌面专属能力（托盘/关闭行为/daemon.json 镜像加速/应用自更新安装/本机连接）在 Android 隐藏或替换为移动端等价形态。
- 接受 **Android 前台服务常驻通知**，用于后台持续监控与容器异常告警。
- **编排功能仅 SSH 连接支持完整操作**（远端执行 compose CLI）；TLS/TCP 可查看由容器标签识别的项目，但启停/构建/编辑/扫描提示需 SSH 连接。
- 发布渠道：**GitHub Release 签名 APK**（不做 Google Play）。
- 最低版本：**Android 8.0 / API 26**；WebView 基线按 Tailwind 4 要求（Chromium/System WebView 111+，运行时检测并提示）。
- 版本号统一升至 **2.0.0**，桌面端与 Android 同步发布。

## 现状关键结论（必须优先处理）

1. `src-tauri/src/lib.rs:125` 的 `#[cfg_attr(mobile, tauri::mobile_entry_point)]` 挂在 `install_crypto_provider()` 上，需移到 `run()`（`lib.rs:135`），否则 Android 启动不会进入 Tauri。
2. 桌面专属代码未门控：`single-instance` 在 Android 上整个 crate 为空、`tauri::tray` 仅 desktop 存在，`lib.rs:191/238` 会编译失败；`on_window_event` 关闭拦截/`apply_close_action`/托盘重建也需 `#[cfg(desktop)]`。
3. 安全存储硬阻塞：`keyring` 在 Android 落到内存 mock（不持久化）；`machine-uid` 无 Android 实现导致编译失败。需 Android Keystore 包装主密钥 + 复用现有 AES-GCM `secrets.bin` 格式。
4. 文件访问硬阻塞：Android 系统文件选择器返回 `content://` URI；当前所有文件流直接交给 `std::fs`/`tokio::fs`，会全部失败。可用 `tauri-plugin-fs` 的 `FilePath::Url` + `app.fs().open()` 处理单文件；目录选择/树操作需自定义 Kotlin SAF 插件。
5. `reqwest` 0.13 的 `rustls` 特性会启用 `rustls-platform-verifier`，Android 需 Kotlin 组件 + JNI 初始化否则 panic；应改用 `rustls-no-provider` + ring + webpki 根证书的预配置 `ClientConfig`。
6. 本地连接/compose/daemon/update 仍按桌面 Unix/Linux 分支编译：`settings.rs` 强制注入 `local`、`conn.rs` 的 `cfg(unix)` 本地 socket、`compose.rs` 本机 CLI、`daemon_config.rs` 的 pkexec、`app_update.rs` 的 deb 分支都需 Android 分支/隐藏。
7. 前端是桌面优先布局：仅 24 处响应式断点、90 处 `hover:`、11 处 `group-hover:opacity-100` 操作区、固定多列网格（容器 6 列 / 镜像 7 列 / 编排 4–5 列）、880px 双栏设置弹窗、无导航栈；已有卡片视图（容器/镜像/编排）可复用为移动端默认视图。
8. Tauri 2.11.5 内置 Android 返回键监听 `@tauri-apps/api/app` 的 `onBackButtonPress`；`WindowEvent::Suspended/Resumed` 与 `RunEvent::Resumed` 可用于生命周期；`openPath` 在 Android 不可用，需 FileProvider/分享或改为导出。
9. `tauri-plugin-log` 的 `LogDir` 在 Android 落到应用内部 `files/logs`，可直接使用；`tauri-plugin-notification` 支持 Android 权限请求与通知渠道，但无前台服务能力，需自定义 Kotlin 插件。

## 总体方案

- 复用现有 Rust 传输层（bollard/russh/reqwest/tokio）与 React UI；平台判断沿用 `platform()` 返回 `"android"`，新增 `useIsAndroid()` / `useIsPlatform()`。
- 新增本地 Android 桥接插件（Kotlin + Rust 注册），提供四类能力：**Keystore 主密钥包装/解包**、**SAF 目录树读写/分享**、**前台服务与通知渠道**、**FileProvider 分享**；单文件读写优先复用 `tauri-plugin-fs`。
- 新增 `host_file` Rust 抽象：桌面按本地路径处理；Android 对 `content://` 走 `app.fs()`，对目录上传/下载用 SAF 树暂存到应用缓存目录后复用现有逻辑。
- 移动端采用新 Shell（顶部栏 + 底部导航 + 更多面板）与全屏/底部 Sheet 弹窗；设置、连接管理、日志查看器在 Android 为全屏页；导航改为带栈状态，接入系统返回键。
- 桌面与 Android 通过 `#[cfg(desktop)]` / `#[cfg(target_os = "android")]` 及前端 `platform-mobile` class 隔离，确保桌面 2.0.0 行为不变。

## 任务清单

### P0 工程基线与编译打通（约 1–2 周）

- [ ] **P0-1 初始化 Android 工程**：执行 `tauri android init` 生成并提交 `src-tauri/gen/android`；配置 `tauri.conf.json` 的 `bundle.android`（`minSdkVersion: 26`、`versionCode: 2000000`）、应用名/图标/自适应图标；确认 `tauri.android.conf.json`（如需覆盖窗口配置）；保留现有 `tauri.windows.conf.json`。
- [ ] **P0-2 修正移动入口**：将 `#[cfg_attr(mobile, tauri::mobile_entry_point)]` 从 `install_crypto_provider()` 移到 `run()`（`src-tauri/src/lib.rs:125-135`）。
- [ ] **P0-3 桌面代码门控**：`lib.rs` 中 tray 导入与构建、single-instance 插件、DWM 圆角、`on_window_event` 关闭拦截、`apply_close_action` 用 `#[cfg(desktop)]` 包裹；`Cargo.toml` 将 `tauri-plugin-single-instance` 等桌面依赖按目标门控；`i18n.rs`/`settings.rs` 的托盘菜单重建仅桌面执行。
- [ ] **P0-4 拆分 capabilities**：`capabilities/default.json` 增加 `"platforms": ["macOS","windows","linux"]`；新增 `capabilities/android.json`（`"platforms": ["android"]`），包含 `core:default`、`opener:default`、`dialog:default`、`notification:default`、`log:default`、`fs:default`、`process:allow-exit` 及自定义插件权限。
- [ ] **P0-5 依赖与 TLS 基线**：新增 `tauri-plugin-fs`、`tauri-plugin-process` 并在 `lib.rs` 注册；`reqwest` 改为 `rustls-no-provider` + ring + webpki 根证书预配置客户端（统一 `http_client` 构造，覆盖 `github_sync.rs`、`app_update.rs`、`registries.rs`、`daemon_config.rs` 的 `test_mirror`）；`keyring`/`machine-uid` 按桌面目标门控，先解决 Android 编译错误。
- [ ] **P0-6 Android 编译/启动验证**：安装 Android SDK/NDK/JDK 与 Rust targets（`aarch64-linux-android`、`armv7-linux-androideabi`、`x86_64-linux-android`）；`cargo check --target aarch64-linux-android`；构建 debug APK 启动，确认 `platform()` 返回 `"android"`、WebView 加载、日志落盘。
- [ ] **P0-7 CI 预检**：在 `.github/workflows/ci.yml` 增加 Android 编译检查 job（SDK/NDK/JDK、Rust targets、`cargo check --target aarch64-linux-android`、`npm run build`）。

### P1 Android 平台能力（约 4–6 周）

- [ ] **P1-1 本地 Android 桥接插件**：新增 Kotlin 插件（Rust `register_android_plugin` 注册、JS wrapper `src/lib/android.ts`）：
  - Keystore：生成/持有 AES 密钥，`wrapMasterKey` / `unwrapMasterKey`；
  - SAF：`pickDirectoryTree`（`ACTION_OPEN_DOCUMENT_TREE`）、`copyTreeToCache`、`copyCacheDirToTree`、`deleteTree`；
  - 前台服务：`start/stop/updateMonitoringService`、通知渠道创建、点击通知回前台；
  - 分享：FileProvider `shareFile(uri/path, mime)` / `shareText`。
- [ ] **P1-2 Android Keystore 安全存储**：改造 `src-tauri/src/secret_store.rs`：Android 上禁用 keyring（`save_keyring` 返回 Err），用插件包装随机 32 字节主密钥存 `secrets.key`，复用现有 AES-256-GCM `secrets.bin` 读写与原子写；`machine_uid::get()` 仅桌面编译；`settings.rs` 的 `RegistryProfile.secret_backend` 在 Android 默认 `"file"`；`registries.rs`/`images.rs`/`push.rs`/`github_sync.rs` 的精确后端读取改为 `load_secret_any`/`delete_secret_any` 或规范化 `"keyring"` 历史值；前端 `secretBackendLabel`、`RegistrySettings`、`SyncSettings` 在 Android 显示“Android Keystore 保护的本机加密存储”；补充单测（注入 mock 主密钥提供者）。
- [ ] **P1-3 文件 URI/SAF 适配**：新增 `src-tauri/src/host_file.rs`（`open_read`、`open_write`、`read_text_limited`、`remove_file`、`file_name`；桌面走现有 fs，Android 对 `content://` 用 `app.fs().open(FilePath::Url(...))`）；改造：
  - `docker/files.rs`（单文件上传/下载走 host_file；目录上传用 SAF 暂存到缓存后复用 `append_dir_all`，目录下载写缓存后 `copyCacheDirToTree`）；
  - `docker/images.rs`（导入/导出单文件流）、`docker/logs.rs`（日志导出）、`diagnostics.rs`（诊断包导出/复制）、`ssh_secrets.rs`（`read_private_key_file` 支持 content URI）、`AppLogViewer` 导出；
  - 新增 `src/lib/fileDialog.ts` 统一封装：单/多文件 `open`/`save` 用 `plugin-dialog`，目录选择用 Android SAF 插件；目录上传/下载按平台分支；
  - TLS 证书导入：新增命令 `import_tls_cert(profile_id, kind, uri)`，校验并复制到 `app_config_dir()/certs/{profile_id}/{ca,cert,key}.pem`，`ConnectionSettings` Android 用 3 个文件选择按钮替代目录输入，连接删除时清理证书目录；Android 隐藏 `key_path` 路径型私钥输入，改用 `key_id`/密码/身份；
  - 诊断设置 Android 隐藏“打开日志目录”（`openPath` 不可用），改为导出/分享诊断包。
- [ ] **P1-4 连接模型远程化**：`settings.rs` 的 `migrate`/`sanitize` 增加平台参数（纯函数便于测试）：Android 不注入/不保留 `local` 连接，`active_connection_id` 回落首个远程连接或空；`conn.rs` Android 的 `local` 返回本地化“Android 仅支持远程连接”错误；Android SSH 隧道端点改用 `127.0.0.1` 随机端口（与 Windows 分支一致），`cli_env` 仅桌面本地 CLI 使用；`lib.rs` 启动时无远程连接不调用 `init_active(default_local)`；`events.rs` 无活跃连接时等待而非每 3 秒重试 local；`ssh_client.rs` Android 禁用 agent/default-key/key_path，仅允许已导入 PEM（`key_id`）或密码/身份认证。
- [ ] **P1-5 桌面专属功能门控**：`app_update.rs` Android 分支：保留 `check_update` 检查版本，禁用 `download_app_update`/`install_app_update`/`open_downloaded_update`；前端 `useAppUpdate`/About 在 Android 展示版本 + “前往 GitHub Releases” (`openUrl`)；`daemon_config.rs` 在 Android 返回不支持，`SettingsDialog` 按平台隐藏 `mirror`（当前仅判断 Windows）；`lib.rs` setup 跳过 `cleanup_updates_dir` 与托盘相关逻辑；`lib.rs` 的 `close_action`/`apply_close_action`/`window close` 仅桌面。
- [ ] **P1-6 前台服务与通知**：实现 Kotlin `DockPilotMonitorService`：通知渠道（监控常驻低优先级 + 容器异常告警默认/高优先级）、`startForeground` 使用 `specialUse` 类型（Manifest：`FOREGROUND_SERVICE`、`FOREGROUND_SERVICE_SPECIAL_USE`、`<property android:name="android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE" .../>`、`POST_NOTIFICATIONS`、`ACCESS_NETWORK_STATE`）；常驻通知显示当前连接名，点击回前台；应用在前台时在连接建立/通知开启时启动服务（满足 Android 12+ 后台启动限制），连接切换更新通知，断开连接/关闭通知/应用退出时停止；通过 `tauri-plugin-notification` 请求 `POST_NOTIFICATIONS` 并创建渠道；`events.rs` 容器异常通知在 FGS 下验证后台可达。
- [ ] **P1-7 生命周期与网络恢复**：监听 Rust `RunEvent::WindowEvent` 的 `Suspended`/`Resumed`（及前端 `visibilitychange`）：恢复时重建当前连接（`switch_connection(active.id)`）、重启事件监听、emit 事件让前端 invalidate React Query 并重订阅流；监听 `online`/网络变化触发重连；后台暂停统计/轮询类前端查询；应用退出/暂停按需停止服务与回收 SSH 隧道。
- [ ] **P1-8 返回键导航**：引入 `@tauri-apps/api/app` 的 `onBackButtonPress`；前端实现导航栈（页面 → 详情/设置/连接管理/日志查看器/弹窗/抽屉逐级返回），根页面调用 `tauri-plugin-process` `exit(0)`；桌面保持现有行为。
- [ ] **P1-9 Android 清单与合规**：配置 `AndroidManifest.xml`（权限、service、FileProvider、`windowSoftInputMode="adjustResize"`、应用标签/图标、`versionName`/`versionCode`）；确认 `compileSdk/targetSdk`（模板 36/35+）、AGP/NDK r27+ 与 `useLegacyPackaging=false` 满足 16KB page size，使用 `readelf`/`zipalign` 校验；Proguard 保留自定义插件与 Jackson 规则；WebView 版本检测（<111 给出提示）。

### P2 移动端 UI/交互重构（约 7–10 周）

- [ ] **P2-1 平台检测与全局移动态**：`src/lib/platform.ts` 增加 `useIsAndroid()`/`useIsPlatform()`；启动时给 `<html>` 加 `platform-mobile` class；`main.tsx` Android 跳过窗口圆角逻辑；`index.html` viewport 加 `viewport-fit=cover`；`index.css` 移动端样式：移除窗口 `clip-path`/圆角、安全区变量 `env(safe-area-inset-*)`、`100dvh`、`touch-action: manipulation`、去掉 tap highlight、`user-select` 控制、输入框 16px 防 iOS 缩放、hover 降级。
- [ ] **P2-2 移动端 Shell 与导航**：新增 `MobileShell`（顶部栏：标题/连接切换/刷新；底部导航：概览/容器/镜像/编排/更多；More Sheet：存储/清理/设置/连接切换/主题）；`App.tsx` Android 分支渲染移动 Shell，隐藏 `Sidebar`/`WindowControls`/`TitleBar` 拖拽区；设置/连接管理/日志查看器在 Android 全屏展示；接入 P1-8 导航栈；适配平板/横屏与安全区。
- [ ] **P2-3 基础控件触屏化**：改造 `src/components/ui.tsx`：Button/IconButton 触控热区 ≥44px；Input/Select/SearchInput 移动端高度 40–44px、字号 ≥16px；Switch/Checkbox 扩大点击区；SegmentedControl 横向滚动；`Modal` 在 Android 变为全屏页/底部 Sheet（吸顶标题、吸底 footer、内部滚动、键盘避让）；`PageHeader` 移动端取消拖拽区与 `mr-[8.25rem]` 预留并允许换行；Toaster 移动端底部安全区；新增 `.touch-actions` 等移动端工具类。
- [ ] **P2-4 hover 操作与触屏替代**：处理全部 11 处 `group-hover:opacity-100` 操作区（容器/镜像/编排列表、卷/网络列表、连接/仓库/SSH 凭证设置）在 Android 常显或收进“更多”菜单；审计 `title`-only 关键信息（容器状态/镜像/路径/进程单元格）提供可见文案或点击弹层；图表 `Treemap` 改 tap 显示提示；终端去掉右键依赖。
- [ ] **P2-5 页面适配（按页）**：
  - **概览**：卡片纵向堆叠、固定宽度行改响应式、图表/树图触摸交互。
  - **容器**：Android 默认卡片视图（`minmax(260px,1fr)`）；列表视图提供移动端行布局/操作菜单；页头筛选/搜索/操作换行；`ContainerCard` 操作条小屏重排。
  - **容器详情**：顶栏操作收进“更多”菜单；6 个 Tab 横向滚动；概览/进程/Inspect/日志/文件适配小屏；日志虚拟化或移动端限制行数；文件浏览器工具栏换行、触摸操作、接入文件桥；终端加键盘辅助键栏（Esc/Tab/Ctrl/Alt/方向/Ctrl+C/粘贴）、`visualViewport`+FitAddon、触摸复制粘贴。
  - **镜像**：默认卡片视图；页头换行；Pull/Push/BatchPush/Tag/Tags/引用弹窗改移动端 Sheet/全屏；导入/导出接入文件桥。
  - **编排**：默认卡片视图；`AddComposeModal`/`ScanDirsModal` 在 Android 仅 SSH 显示远端路径输入，TLS/TCP 显示“需 SSH 连接”提示并禁用操作；本地文件/目录选择器隐藏；`ComposeDetail` 顶栏操作收纳、服务行触摸化、输出面板与 YAML 编辑器全屏化。
  - **存储/清理**：卷/网络列表移动端行布局、操作常显；详情/创建弹窗全屏化；`UsageTab` 树图触摸；清理卡片与确认弹窗触屏适配。
  - **设置**：Android 全屏分类列表 → 详情（带返回）；隐藏 `mirror`（非 Linux）、关闭行为、自动更新安装项；`ConnectionSettings` 移动端单列表单（无 local、默认 SSH、TLS 证书导入、无 `key_path`）；`SshKeySettings` 文件导入支持 content URI/粘贴 PEM、操作常显；`RegistrySettings`/`SyncSettings`（Device Flow 打开浏览器+复制码）/`DiagnosticsSettings`（导出/分享，隐藏打开目录）/`About`（版本 + GitHub Releases）适配；`ConnectionDialog` 移动端全屏。
- [ ] **P2-6 文案与 i18n**：中英文补充移动端文案：远程连接引导、Android Keystore 存储说明、前台服务通知/通知权限说明、SAF/目录导入导出错误、编排仅 SSH 提示、GitHub Releases 更新提示、文件权限/分享文案；保持 `i18n/index.test.ts` 键一致。
- [ ] **P2-7 浏览器预览与 mock**：`public/tauri-mock.js` 增加 `platform`（支持 `?platform=android` 或 localStorage 切换）、Keystore/文件桥/前台服务/process 等新命令的 mock；用 360×640、390×844、412×915、768×1024 视口走查全部页面与弹窗。

### P3 功能对齐与验收（约 2–3 周）

- [ ] **P3-1 全功能核对**：逐项验证容器（创建/克隆/更新配置/操作/日志/终端/进程/文件/Inspect）、镜像（拉取/删除/标签/导入导出/推送/批量推送/引用）、编排（SSH 全功能；TLS/TCP 查看+提示）、存储/清理、连接管理（SSH 密码/密钥/身份/主机指纹、TLS 证书导入、TCP）、SSH 凭证、仓库凭据、云同步、诊断、设置、通知、前台服务后台监控。
- [ ] **P3-2 真机与场景测试**：Android 模拟器 + 真机（覆盖 API 26/29/33/35）；测试 SSH 密码/密钥/口令/主机指纹变更、TLS 证书、TCP、文件上传下载（单文件/目录）、镜像导入导出、日志/诊断导出、旋转、软键盘、返回键/手势、Wi-Fi↔蜂窝切换、后台 10+ 分钟通知、进程被杀恢复、权限拒绝、大文件/大日志、低内存、耗电。
- [ ] **P3-3 桌面回归与单测**：更新 `settings.rs`/`conn.rs`/`secret_store.rs`/`compose.rs` 等平台相关单测（用平台参数纯函数覆盖 Android 分支，不改变桌面断言）；`cargo test`、`cargo clippy -- -D warnings`、`cargo fmt --check`、`npm test`、`npx tsc --noEmit`、桌面 deb/Windows check 全部通过；验证 `#[cfg(desktop)]` 门控未影响桌面功能。
- [ ] **P3-4 安全与性能**：确认 secret 不明文落盘/不进日志、Keystore 主密钥无法导出、`settings.json` 无凭据、TLS 校验生效、FileProvider 仅暴露必要目录；APK 体积（ABI 拆分/通用包）、启动耗时、FGS 耗电、日志渲染性能达标。

### P4 发布 v2.0.0（约 2 周）

- [ ] **P4-1 版本同步**：将 `package.json`、`package-lock.json`、`src-tauri/Cargo.toml`、`Cargo.lock`、`tauri.conf.json`、`bundle.android.versionCode`（2000000）/Gradle `versionName/versionCode` 同步到 `2.0.0`；更新 `management.sh`/`management.ps1` 的版本同步逻辑覆盖 Android 字段；`CHANGELOG.md` 增加 `[2.0.0]`（Android 手机端、远程连接、前台服务、桌面/移动端差异与已知限制：仅远程、编排 SSH-only、桌面加密凭据不可迁移）。
- [ ] **P4-2 Android 签名与构建**：生成 release keystore（本地/CI secrets 保管，不提交仓库）；配置 Gradle release `signingConfig` 从环境变量读取；构建签名 APK（arm64-v8a 为主，按需通用 APK）；校验 16KB page size 对齐与签名；产物命名 `DockPilot_2.0.0_android_*.apk`。
- [ ] **P4-3 CI/Release**：`release.yml` 增加 Android job（ubuntu-latest + Android SDK/NDK/JDK + Rust targets + 签名 secrets），构建 APK 并随桌面 deb/NSIS/portable 一并上传 GitHub Release；更新自动生成 release notes 文案；tag `v2.0.0` 时校验 `tauri.conf.json` 版本一致。
- [ ] **P4-4 文档**：更新 `README.md`/`README.en.md`（Android 下载安装、仅远程连接说明、通知/前台服务权限、文件访问、已知限制）；新增 `docs/android.md`（SSH/TLS 配置、证书/私钥导入、后台监控、常见问题）；更新 `docs/CONTRIBUTING.md` 构建说明与 `.gitignore`（keystore、local.properties 等敏感文件）。
- [ ] **P4-5 发布验收**：干净设备安装签名 APK 冒烟测试；确认 GitHub Release 资产完整；桌面端 2.0.0 回归构建并发布。

## 关键文件

- 后端入口与平台门控：`src-tauri/src/lib.rs`、`src-tauri/Cargo.toml`、`src-tauri/capabilities/default.json`（新增 `android.json`）、`src-tauri/tauri.conf.json`
- 安全存储：`src-tauri/src/secret_store.rs`、`src-tauri/src/ssh_secrets.rs`、`src-tauri/src/registries.rs`、`src-tauri/src/github_sync.rs`
- 文件与平台桥接：新增 `src-tauri/src/host_file.rs`、Android Kotlin 插件目录（Keystore/SAF/FGS/Share）、`src-tauri/src/docker/files.rs`、`src-tauri/src/docker/images.rs`、`src-tauri/src/docker/logs.rs`、`src-tauri/src/diagnostics.rs`、`src/lib/fileDialog.ts`
- 连接/生命周期：`src-tauri/src/settings.rs`、`src-tauri/src/docker/conn.rs`、`src-tauri/src/docker/ssh_client.rs`、`src-tauri/src/docker/events.rs`、`src-tauri/src/docker/compose.rs`、`src-tauri/src/app_update.rs`、`src-tauri/src/daemon_config.rs`、`src-tauri/src/i18n.rs`
- 前端：`src/lib/platform.ts`、`src/App.tsx`、`src/main.tsx`、`src/index.css`、`src/components/ui.tsx`、`src/components/Sidebar.tsx`、`src/components/TitleBar.tsx`、`src/components/detail/*`、`src/components/settings/*`、`src/pages/*`、`src/lib/i18n/{zh,en}.ts`、`public/tauri-mock.js`
- 版本与发布：`package.json`、`package-lock.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock`、`src-tauri/tauri.conf.json`、`management.sh`、`management.ps1`、`.github/workflows/ci.yml`、`.github/workflows/release.yml`、`CHANGELOG.md`、`README.md`、`README.en.md`、`docs/android.md`

## 验证

- **静态/单测**：`npx tsc --noEmit`、`npm test`（含 i18n 键一致、新增纯函数单测）、`cargo fmt --check`、`cargo clippy -- -D warnings`、`cargo test --lib -- --test-threads=1`、`cargo check --target aarch64-linux-android`；桌面 Linux/Windows 构建回归。
- **浏览器 mock 走查**：`npm run dev` + `?platform=android`，在 360/390/412 手机视口与 768/1024 平板视口检查导航、弹窗、表单、触控热区、安全区与 hover 替代。
- **Android 构建验证**：`tauri android build --debug --apk` 启动模拟器/真机，确认 `platform()`、日志目录、Keystore 读写、SAF 文件流、FGS 通知与返回键。
- **端到端真机测试**：至少一台真机 + 模拟器完成 P3-2 场景矩阵：SSH/TLS/TCP 连接、容器/镜像/编排（SSH）/存储/清理、文件与证书导入导出、云同步、后台 10+ 分钟异常通知、网络切换重连、重启后凭据保持、权限拒绝与恢复、旋转/软键盘、返回键/手势。
- **发布验证**：tag `v2.0.0` 触发 release workflow，确认 GitHub Release 同时包含桌面 deb/NSIS/portable 与签名 Android APK；干净设备安装 APK 冒烟通过。