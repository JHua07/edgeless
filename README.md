# Edgeless

**Edgeless** 是一款面向个人多设备场景的自托管无限画布笔记本应用，集成了类似 Apple 无边记的实时画布、网页内秒级文件/文本中转站（≤ 20 MiB），以及私有/公开一体图床，专为轻量单机（如 2 核 2G、1–3 Mbps 固定带宽、已有反代的 Linux 服务器）进行内存与带宽优化。

## 核心特性

### 1. 无限画布与多笔记本管理
- **多笔记本组织**：支持单层文件夹、置顶、标签筛选、回收站恢复与彻底删除。
- **实时多端同步**：基于 `tldraw@5.7.0` + 自托管 `@tldraw/sync-core` WebSocket 房间，多设备同开一个笔记本秒级同步；空闲自动释放房间内存，连续编辑带 30 秒最大落盘上限与定时历史快照。
- **六类原生扩展元素**（均支持画布内自由连线、导出与全文检索）：
  - **原生思维导图**：`Tab` 加子节点、`Enter` 加兄弟、折叠展开、`d3-hierarchy` 自动树状布局、复制粘贴独立重写树结构，且可与画布任意图片/便签/文件连线。
  - **PDF 客户端逐页批注**：按需懒加载 `pdfjs-dist` + 本地 Worker 与 CJK CMap（零外部 CDN），超 15 页支持页码范围选择，默认锁定防误拖，支持下载原 PDF 与 `pdf-lib` 按图层叠放顺序合成导出带批注 PDF。
  - **Markdown / 代码块**：`markdown-it`（禁用原始 HTML）+ 轻量 `highlight.js` 常用语言高亮 + 一键复制代码。
  - **链接卡片**：服务端 OpenGraph 抓取带严格 SSRF 防护（全量私有/保留 IPv4 & IPv6 拦截、固定 IP 防 DNS Rebinding、逐跳转校验、256 KB `<head>` 扫描上限、GBK/UTF-8 编码识别），海外不可达站点自动降级为可编辑书签卡片。
  - **轻量可编辑表格**：增删行列、拖拽列宽、直接粘贴 Excel / 飞书 TSV（上限 50×20），支持 SVG 自动换行导出。
  - **文件卡片**：直接拖入或粘贴 ≤ 20 MiB 文件上板，实时显示上传进度，支持下载与音视频/图片预览。
- **导出与历史回滚**：支持导出 PNG / SVG / 按需懒加载 `pdf-lib` 导出 PDF；支持手动/自动快照列表与安全回滚（回滚前自动生成 `pre-restore` 备份，单调递增同步时钟并跨端刷新）。

### 2. 内置中转站（Transfer Station）
- **网页内主动快传**：桌面端为可折叠右侧抽屉，移动端默认直接进入中转站；支持文本、图片与 ≤ 20 MiB 文件跨设备实时推送（`/ws/drops`），无需接管系统剪贴板。
- **小带宽友好**：客户端先算 SHA-256 秒传去重；文件开始上传即向其他设备乐观广播「上传中」卡片，接收端懒加载缩略图、点击再下载原文件。
- **画布双向互通**：中转站条目可零重传直接拖入/放入当前画布；画布选中元素可一键「发送到中转站」。
- **保留策略与引用保护**：默认保留最近 500 条或 30 天（置顶永久保留，设置页可调）；被画布、历史快照或公开图床引用的文件受引用计数保护，绝不误删。

### 3. 私有/公开一体图床
- **双子域名安全隔离**：主应用（`note.example.com`）与公开图床外链（`img.example.com`）严格隔离，防止上传文件触发同源 Cookie / XSS 风险；SVG 与非图片强制 `Content-Disposition: attachment` + `nosniff` + CSP Sandbox。
- **画质与带宽平衡**：`sharp`（单并发队列 + 36 MP 像素上限防 OOM）自动剥离 EXIF 并生成 WebP 预览图（≤ 1600 px）与缩略图（≤ 320 px），同时保留无损原图（`?raw=1` 取原图，GIF 保留原动图）。
- **外部工具对接**：提供独立可吊销的 Bearer Token 接口 `POST /api/v1/upload`，设置页内置 PicGo `web-uploader`、`curl` 与 Typora 自定义上传命令一键复制，并支持可选 Referer 白名单防盗链与一键切换公开/私有。

### 4. 全局检索、备份与 PWA
- **全局全文搜索（`Ctrl+K` / `⌘K`）**：基于 SQLite FTS5 + 中文子串混合检索，覆盖全部笔记本内容与中转站历史，查询词自动脱敏不落访问日志。
- **零额外容器备份**：内置每日 SQLite 在线快照（保留 30 天）、设置页一键流式下载全量备份（`.tar.gz`，含 `db/edgeless.sqlite` 与全部 `assets/`）与 24h 宽限期孤儿资产清理。
- **PWA 与低带宽分包**：首屏入口约 `153 kB` gzip，`tldraw`、`pdfjs-dist`、`pdf-lib` 全部按需拆包；内置极简静态缓存 Service Worker 与经前端确认的 Android 系统「分享到 Edgeless」入口（Web Share Target）。

---

## 技术栈与目录结构

- **Monorepo**：`pnpm@12.7.0` workspace + TypeScript ESM（Node.js `>= 22.12`）
- **前端（`apps/web`）**：React 19 + Vite + Tailwind CSS + Radix UI + Zustand + TanStack Query + `tldraw@5.7.0` + `@tldraw/sync@5.7.0` + `d3-hierarchy` + `markdown-it` + `highlight.js` + `pdfjs-dist` + `pdf-lib`
- **服务端（`apps/server`）**：Fastify 5 + `@fastify/websocket` + `@tldraw/sync-core@5.7.0` + SQLite（`better-sqlite3`，WAL + FTS5）+ Drizzle ORM + `sharp` + `argon2` + `tar-stream`
- **共享契约（`packages/shared`）**：前后端共享 Zod Schema、DTO 类型与自定义画布形状定义

```text
edgeless/
├── apps/
│   ├── web/              # React 前端、六类自定义画布形状、中转站、图库、搜索与 PWA
│   └── server/           # Fastify 服务端、认证、同步房间、图片流水线、SSRF Unfurl、搜索与备份
├── packages/
│   └── shared/           # 共享 Zod 契约与类型
├── deploy/               # docker-compose.yml、.env.example、Nginx 与 Caddy 反代模板
├── .github/workflows/    # GitHub Actions 测试、容器冒烟与阿里云 ACR 发布流
└── Dockerfile            # 多阶段构建单容器生产镜像（node:22-bookworm-slim）
```

---

## 本地开发

准备 **Node.js 22.12+** 和 **pnpm 12.7.0**，在仓库根目录安装依赖：

```sh
npm install --global pnpm@12.7.0
pnpm install
```

### 1. 生成管理员密码哈希

**Bash / macOS / Linux / Git Bash：**
```bash
IFS= read -r -s -p '管理员密码：' admin_password
printf '\n'
printf '%s' "$admin_password" | pnpm --silent --filter @edgeless/server hash-password
unset admin_password
```

**Windows PowerShell（pwsh）：**
```powershell
$adminPassword = Read-Host '管理员密码' -AsSecureString
$previousEncoding = $OutputEncoding
try {
    $OutputEncoding = [System.Text.UTF8Encoding]::new($false)
    [System.Net.NetworkCredential]::new('', $adminPassword).Password |
        pnpm --silent --filter @edgeless/server hash-password
} finally {
    $OutputEncoding = $previousEncoding
    $adminPassword.Dispose()
    Remove-Variable adminPassword, previousEncoding
}
```

### 2. 启动开发服务器

后端默认监听 `127.0.0.1:3100`，Vite 前端默认监听 `127.0.0.1:5173`（自动代理 `/api`、`/ws`、`/healthz`）。本地通过 `http://127.0.0.1` 或 `http://localhost` 开发时无需配置 tldraw 许可证。

```bash
export ADMIN_PASSWORD_HASH='<paste-argon2id-hash>'
export HOST=127.0.0.1
pnpm dev
```

### 3. 常用验证命令

```sh
pnpm typecheck   # 全量 TypeScript 类型检查
pnpm build       # 构建 shared / server / web 生产产物
pnpm test        # 运行服务端与前端全量单元测试与集成测试
```

---

## 生产部署（单容器 Docker Compose + 宿主机现有反代）

架构默认面向**宿主机已有 Nginx / 宝塔 / 1Panel / Caddy 占用 80/443 端口**的 Linux 服务器，容器仅监听回环地址 `127.0.0.1:3100`，零额外数据库或辅助容器。

### 1. 配置 DNS 与环境变量

将两个已备案子域名（例如 `note.example.com` 与 `img.example.com`）解析至 `<SERVER_IP>`，在服务器目录（如 `/opt/edgeless`）放入 [deploy/docker-compose.yml](deploy/docker-compose.yml) 与 [deploy/.env.example](deploy/.env.example)：

```sh
cp .env.example .env
chmod 600 .env
openssl rand -hex 32
```

编辑 `.env`，填写：
- `EDGELESS_IMAGE`：容器镜像地址（如阿里云 ACR 个人版镜像）
- `APP_DOMAIN` / `IMG_DOMAIN`：两个互不相同的子域名主机名（生产环境必填）
- `ADMIN_PASSWORD_HASH`：Argon2id 哈希，**必须用单引号包裹**以防 Docker Compose 展开 `$`
- `APP_SECRET`：32 字节以上随机十六进制密钥（轮换会使现有登录会话全部失效）
- `TRUST_PROXY`：默认 `loopback,linklocal,uniquelocal`，可按实际反代网络调整

### 2. 启动容器

```sh
mkdir -p data
sudo chown 1000:1000 data
docker compose pull
docker compose up -d
docker compose ps
curl -fsS http://127.0.0.1:3100/healthz
```

### 3. 配置宿主机 HTTPS 反向代理

- **Nginx / 宝塔 / 1Panel**：参考 [deploy/nginx.conf.example](deploy/nginx.conf.example) 分别为 `note.example.com`（开启 `client_max_body_size 25m`、WebSocket `Upgrade` 与 `proxy_buffering off`）和 `img.example.com`（仅代理 `/i/`，其余路径返回 `404`）配置两个 HTTPS 站点。
- **Caddy（2.10+）**：参考 [deploy/Caddyfile.example](deploy/Caddyfile.example)。

> [!IMPORTANT]
> **关于 tldraw 生产环境许可证**：通过 HTTPS 正式部署时，必须在构建镜像阶段传入 `VITE_TLDRAW_LICENSE_KEY`（非商业个人项目可在 tldraw 官网申请免费的 Hobby License，画布保留 `"made with tldraw"` 水印）。若生产 HTTPS 环境未配置有效密钥，tldraw 会在加载 5 秒后隐藏画布。

---

## GitHub Actions 自动构建并推送阿里云 ACR

工作流位于 [.github/workflows/release.yml](.github/workflows/release.yml)。在 GitHub 仓库的 **Settings → Secrets and variables → Actions** 中配置：

| Secret | 说明 |
| --- | --- |
| `ACR_REGISTRY` | ACR 仓库主机名，如 `registry.cn-hangzhou.aliyuncs.com` |
| `ACR_NAMESPACE` | ACR 命名空间 |
| `ACR_USERNAME` | ACR 登录用户名 |
| `ACR_PASSWORD` | ACR 登录凭据 |
| `VITE_TLDRAW_LICENSE_KEY` | 生产 HTTPS 必需的 tldraw Hobby License 密钥 |

推送 `v*` 版本标签或通过 `workflow_dispatch` 手动触发后，工作流会依次执行全量 `typecheck` 与测试、构建 `linux/amd64` 镜像，再完成健康检查、首页、登录和双域名隔离四项冒烟测试。验证通过后推送镜像至阿里云 ACR。

每次发布都会生成 `sha-*` 镜像标签。基于 Git 版本标签运行时，镜像也会带上对应版本标签（如 `v1.0.0`）。在 `main` 分支手动运行时会更新 `latest`。

## 移动端

移动端外壳与 PWA 均直接连接你自托管的 Edgeless HTTPS 服务，**前端升级后只需更新服务端即可热生效，无需重新安装 App**。

### iOS 端（两种使用方式）

#### 方式一（日常推荐，永久免续签）：Safari「添加到主屏幕」+ 快捷指令分享

无需电脑、无需证书续签，适合日常长期主力使用：

1. 在 iPhone / iPad 上使用系统 **Safari** 打开你的 Edgeless HTTPS 域名并登录；
2. 点击底部「分享」按钮 → 选择「**添加到主屏幕**」，桌面即生成独立图标、无地址栏的全屏 App；
3. 如需在微信、相册、Safari 等其他 App 中直接分享内容到中转站：
   - 进入 Edgeless「**设置 → API 令牌**」，新建一个权限为「**仅中转站写入（`drops:write`）**」的令牌；
   - 按设置页内的「**iOS 快捷指令（分享到中转站）**」示例在系统「快捷指令」App 中创建对应指令，并在指令详情里开启「**在共享表单中显示**」；
4. 之后在任意 App 中点击「分享 → 发送到 Edgeless」，即可将文本、链接、图片或 ≤ 20 MiB 文件秒传至中转站。

#### 方式二（原生外壳 `.ipa` 侧载）：GitHub Actions 云端编译 / macOS 本地构建

如果你希望以原生 iOS App（Capacitor 8）形式安装，仓库已内置 [.github/workflows/ios-ipa.yml](.github/workflows/ios-ipa.yml)：

1. **云端编译（无需 Mac）**：
   - 在 GitHub 仓库进入 `Actions → Build iOS IPA → Run workflow`；
   - 填写你的 Edgeless HTTPS 地址（或在仓库 `Settings → Secrets and variables → Actions` 预先配置 `EDGELESS_APP_URL` 与可选的 `EDGELESS_IMG_DOMAIN`）；
   - 等待 `macos-latest` 构建完成后，在运行页面的 Artifacts 中下载未签名安装包 **`edgeless-ios-unsigned.ipa`**。
2. **macOS 本地编译**（需已安装 Xcode）：
   ```bash
   cd mobile/ios
   pnpm install --ignore-workspace --frozen-lockfile
   EDGELESS_APP_URL="https://note.example.com" pnpm run build:ipa
   ```
3. **安装到 iPhone / iPad**：
   - 使用 **SideStore / AltStore / Sideloadly**（免费个人 Apple ID 需每 7 天续签）；
   - 或在兼容系统上通过 **TrollStore（巨魔商店）** 永久免签安装，或使用个人苹果开发者证书签名安装。

更多细节见 [mobile/ios/README.md](mobile/ios/README.md)。

### Android 端（Capacitor APK）

基于 Capacitor 8 的独立 Android 原生外壳，支持暖纸沉浸式状态栏、系统返回手势、系统「分享 → Edgeless」导入中转站及原文件直接下载至 `下载/Edgeless/`：

1. **直接下载通用签名包（推荐）**：前往 [GitHub Releases](https://github.com/JHua07/edgeless/releases) 下载最新通用版 APK（如 `edgeless-v1.0.3-android.apk`），安装后**首次打开输入你的自托管 Edgeless HTTPS 地址**即可自动检测连通性并保存；
2. **随时切换服务器**：长按桌面 Edgeless 图标选择「**切换服务器**」，或在离线提示页点击「**更换服务器地址**」即可重新配置；
3. **自行编译**：本地构建与 GitHub Actions 云端打包步骤见 [mobile/android/README.md](mobile/android/README.md)。

## 备份与恢复

- 服务每天自动在 `/data/backups/` 生成一致的 SQLite 在线快照（保留最近 30 份）。
- 在网页「设置 → 数据备份与容灾」可随时点击「立即备份」或「一键下载全量备份（`.tar.gz`）」，归档内含 `db/edgeless.sqlite` 与全部 `assets/` 文件；恢复时停止容器、解压覆盖挂载的 `data/` 目录并确保属主为 `1000:1000` 后重启容器即可。
