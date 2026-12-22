# Edgeless iOS App（PWA + 快捷指令 / Capacitor IPA）

Edgeless 在 iOS 上提供两种方案，均支持服务端热更新（前端升级无需重新打包）：

## 方案 A（日常推荐，永久免续签）：Safari 添加到主屏幕 + 快捷指令分享

1. 用 iPhone / iPad 的 **Safari** 打开你的 Edgeless 域名；
2. 点击底部「分享」→「**添加到主屏幕**」，桌面即生成独立图标、无地址栏全屏 App；
3. 在 Edgeless 的「设置 → API 令牌」创建一个令牌，按设置页的「**iOS 快捷指令（分享到中转站）**」示例创建一个快捷指令并勾选「在共享表单中显示」；
4. 之后在微信、相册、Safari 里点「分享 → 发送到 Edgeless」即可将文本、链接、图片或文件秒传到中转站。

## 方案 B（原生 IPA）：GitHub Actions macOS 云端编译

仓库已内置 [.github/workflows/ios-ipa.yml](../../.github/workflows/ios-ipa.yml)（仅 `workflow_dispatch` 手动触发）：

1. 在 GitHub 仓库进入 `Actions -> Build iOS IPA -> Run workflow`；
2. 填写你的 Edgeless HTTPS 地址（或在仓库 Secrets 配置 `EDGELESS_APP_URL` / `EDGELESS_IMG_DOMAIN`）；
3. 构建完成后在 Artifacts 下载 **`edgeless-ios-unsigned.ipa`**；
4. 通过 **SideStore / AltStore / Sideloadly**（免费 Apple ID 需每 7 天续签）、**TrollStore**（兼容系统永久免签）或个人苹果开发者证书签名安装到 iPhone / iPad。

> 在 macOS 本机安装 Xcode（Capacitor 8 默认使用 SwiftPM）后可直接构建：
> ```bash
> cd mobile/ios
> pnpm install --ignore-workspace --frozen-lockfile
> EDGELESS_APP_URL="https://note.example.com" pnpm run build:ipa
> ```
