# DockPilot Android 手机端

DockPilot 的 Android 发行形态：与桌面端共享同一代码库与 Docker 传输层（bollard / russh / reqwest），界面为触屏重构的移动 Shell。

## 系统要求

- Android 8.0（API 26）及以上，arm64-v8a 设备
- WebView：Android System WebView ≥ 111（近几年的系统更新基本都满足；版本过低时应用启动会提示升级）

## 安装

从 [GitHub Releases](https://github.com/WuYiLingOps/dockpilot/releases) 下载 `DockPilot_<版本>_android_arm64.apk`，直接安装（系统提示「未知来源 / 未知应用」时允许本次安装即可）。请勿从非官方渠道获取；若该版本的 Release 说明标注为 debug 签名，覆盖安装前需先卸载旧版（签名不同无法直接升级）。

## 连接与使用

手机端**仅支持远程连接**（SSH / TLS / 明文 TCP），不支持本机 Docker——应用内连接管理不含「本地」项。

- **SSH（推荐）**：与桌面端相同，内置 russh 引擎自动建立加密隧道，远端零部署。支持密码、导入的私钥（含口令）与身份；私钥在「设置 → SSH 凭证」导入（支持从系统文件选择器选取或粘贴 PEM 文本）。路径型私钥（key_path）在移动端不可用，请改用导入式私钥或密码/身份认证
- **TLS**：需导入证书三件套（ca.pem / cert.pem / key.pem）。连接编辑页在 Android 上以三个文件选择按钮替代目录输入，证书复制进应用私有目录并随连接删除自动清理
- **明文 TCP**：与桌面端一致

多台设备的连接配置可通过「设置 → 同步与云」跨设备同步（含 SSH 凭证，由同步密码信封加密）。桌面端钥匙串中的凭据不自动迁移到 Android——Android 使用独立的 Keystore 加密体系。

## 后台监控与通知

首次建立连接后应用会启动**前台服务**（通知栏常驻「DockPilot」低优先级通知，显示当前连接名，点击回前台）。该服务让容器异常监控（非零退出 / OOM / 健康检查失败）在应用退到后台后仍可推送告警通知。

- 通知权限（Android 13+ 的 POST_NOTIFICATIONS）首次启动时申请，拒绝后可在系统设置中补开
- 挂起「后台监控」通知不影响告警通知；关闭应用的容器异常通知开关（设置 → 应用 → 容器异常桌面通知）后前台服务仍保留，但不再推送告警
- 长时间后台后系统可能冻结应用的网络线程，回到前台时应用会自动重建连接并刷新数据

## 文件访问（SAF）

系统文件选择器返回的 `content://` 地址已全链路适配：SSH 私钥导入、TLS 证书导入、镜像导入导出、容器文件上传下载、日志与诊断包导出均可直接使用。目录上传/下载经由 SAF 树授权（选择目录后应用会请求持久化访问权，跨会话有效）。

导出类操作（镜像导出、日志导出、诊断包）落应用缓存后**经系统分享面板交付**——选择保存到网盘 / 文件管理器 / 直接发送。

## 编排（Compose）限制

- **SSH 连接**：完整功能（远端执行 docker compose CLI：启停 / 构建 / 编辑 / 目录扫描）
- **TLS / TCP 连接**：仅可查看由容器标签识别的项目；启停、构建、编辑、扫描提示需改用 SSH 连接

## 已知限制

- 无应用内自更新：检查更新结果引导前往 GitHub Releases 下载新 APK
- 「镜像加速」（daemon.json 编辑）为 Linux 本机特性，Android 不提供
- 应用卸载或清除数据后，Keystore 包装密钥一并销毁，已保存的密码 / 私钥口令不可恢复（需重新录入）
- 返回键逐级返回（详情 → 列表 → 根页面）；在根页面按返回键直接退出应用

## 本地开发与构建

```bash
# 环境：JDK 17 + Android SDK（platform-tools / build-tools 34+ / NDK 27.2+）
#      + Rust targets（aarch64-linux-android 等，见 ci.yml android-check job）

# 生成 / 更新 Android 工程（首次或 tauri 配置变更后）
npm run tauri android init

# 调试 APK（arm64 真机 / x86_64 模拟器）
npm run tauri android build -- --debug --apk --target aarch64
npm run tauri android build -- --debug --apk --target x86_64
# 产物：src-tauri/gen/android/app/build/outputs/apk/universal/debug/

# 浏览器预览移动端 UI（无需编译 Android）
npm run dev
# 浏览器打开 http://localhost:1420/?platform=android 并用 DevTools 设备模拟切换手机视口

# 发布签名 APK：keystore 经环境变量注入（见 .github/workflows/release.yml
# 的「配置 Android 签名」步骤），Secrets 为 ANDROID_KEYSTORE_BASE64 /
# ANDROID_KEYSTORE_PASSWORD / ANDROID_KEY_ALIAS / ANDROID_KEY_PASSWORD
npm run tauri android build -- --apk --target aarch64
```

模拟器验证（Android Studio 以外的命令行路径）：`sdkmanager` 安装 `emulator` 与 `system-images;android-35;default;x86_64`，`avdmanager create avd` 建模拟器，安装 [AEHD](https://dl.google.com/android/repository/aehd-windows_v2.2.zip) 硬件加速驱动后 `emulator -avd <名>` 启动，`adb install <apk>` 验证。

## 故障排查

| 现象 | 处理 |
|---|---|
| 启动即提示 WebView 版本过低 | 系统设置 → 应用 → Android System WebView → 更新（Play 商店或系统更新） |
| SSH 连接失败「仅远程连接」提示 | Android 无本机 Docker，属预期；配置 SSH / TLS / TCP 远程连接 |
| 后台收不到异常通知 | 检查系统通知权限 + 通知渠道（「容器异常告警」）是否被用户关闭；省电策略激进的品牌（小米 / 华为等）需在电池设置中允许 DockPilot 后台运行 |
| 文件导出后找不到文件 | 导出经系统分享面板交付，选择「保存到文件」或直接发送；不落在固定下载目录 |
| 升级后凭据失效 | 正常升级保留数据不会失效；仅卸载重装或「清除数据」会销毁 Keystore 密钥，需重新录入密码 |
