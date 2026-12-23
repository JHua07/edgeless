# Edgeless Android App (Capacitor Shell)

基于 Capacitor 8 的独立 Android 原生外壳，内嵌系统 WebView 加载你的自托管 Edgeless HTTPS 服务：

- **通用免重编**：GitHub Releases 直接提供通用签名 APK，**首次打开输入你的自托管 HTTPS 服务器地址即可使用**（长按桌面 Edgeless 图标 →「切换服务器」，或在离线提示页点击「更换服务器地址」可随时更换）。
- **热更新**：前端升级后只需部署服务端，Android App 自动同步最新界面与功能，无需重装 APK。
- **国产安卓稳定全屏**：不依赖 Chrome / GMS，适配浅色暖纸张沉浸式状态栏、系统返回手势与软键盘自适应。
- **原生系统分享**：支持从微信、相册、浏览器、文件管理器直接「分享 → Edgeless」，内容安全导入中转站。
- **原生文件下载**：画布导出（PNG / SVG / PDF）与中转站/备份文件直接保存至手机 `下载/Edgeless/` 目录。

## 本地构建 APK

前置要求：Node.js `>=22`、pnpm、JDK 21、Android SDK（API 36 + Build-Tools 36.0.0）。

```bash
cd mobile/android
pnpm install --ignore-workspace --frozen-lockfile

# 1) 生成个人发布签名密钥（仅首次，妥善备份，不要提交到 Git）
mkdir -p keystore
keytool -genkeypair -v -keystore keystore/edgeless-release.jks \
  -alias edgeless -keyalg RSA -keysize 2048 -validity 10000

# 2) 构建通用签名版 Release APK（不传 EDGELESS_APP_URL，首次启动手动配置服务器地址）
EDGELESS_KEYSTORE_PATH="$(pwd)/keystore/edgeless-release.jks" \
EDGELESS_KEYSTORE_PASSWORD="your-store-password" \
EDGELESS_KEY_ALIAS="edgeless" \
EDGELESS_KEY_PASSWORD="your-key-password" \
pnpm run build:release

# （可选）如需构建绑定固定域名的专属版，额外传入 EDGELESS_APP_URL / EDGELESS_IMG_DOMAIN 即可
```

若仅需调试包，可直接运行：

```bash
EDGELESS_APP_URL="https://note.example.com" pnpm run build:debug
```

本地调试若使用 HTTP，请同时设置 `EDGELESS_ANDROID_DEBUG=1`。该选项也会开启 WebView 调试，Release 构建要求 HTTPS。

## GitHub Actions 云端手动构建

仓库已内置 [.github/workflows/android-apk.yml](../../.github/workflows/android-apk.yml)（仅 `workflow_dispatch` 手动触发，不打扰日常提交）：

1. 在 GitHub 仓库 `Settings -> Secrets and variables -> Actions` 可选配置：
   - `EDGELESS_APP_URL`：你的 Edgeless HTTPS 地址（也可在每次手动触发时填写）
   - `EDGELESS_IMG_DOMAIN`：图床域名（可选）
   - `ANDROID_KEYSTORE_BASE64`、`ANDROID_KEYSTORE_PASSWORD`、`ANDROID_KEY_ALIAS`、`ANDROID_KEY_PASSWORD`（可选，配置后自动签出 Release APK）
2. 进入 `Actions -> Build Android APK -> Run workflow`，构建完成后在 Artifacts 下载 `.apk`。
