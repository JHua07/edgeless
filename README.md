# Edgeless

Edgeless 是一个可自托管的笔记与画布应用。项目使用 pnpm 工作区，包含 Web 前端、Fastify 服务端和共享类型。生产环境由单个容器提供前端与 API，SQLite 数据库和上传文件保存在挂载的数据目录中。

## 本地开发

准备 Node.js 22.12 或更高版本和 pnpm 12.7.0，在仓库根目录运行以下命令。

```sh
npm install --global pnpm@12.7.0
pnpm install
```

### 生成管理员密码哈希

在 Bash 中运行以下命令，按提示输入密码。脚本通过标准输入读取密码并输出 Argon2id 哈希。

```bash
IFS= read -r -s -p '管理员密码：' admin_password
printf '\n'
printf '%s' "$admin_password" | pnpm --silent --filter @edgeless/server hash-password
unset admin_password
```

在 Windows PowerShell 中可以使用以下命令。密码以隐藏方式输入，并以 UTF-8 通过标准输入传给哈希脚本。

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

将输出的完整哈希粘贴到环境变量中，记录终端显示的前端访问地址。API 默认监听 3100 端口。

```sh
export ADMIN_PASSWORD_HASH='<paste-argon2id-hash>'
export HOST=127.0.0.1
pnpm dev
```

## Docker Compose 部署

在已有 Nginx、宝塔、1Panel 或 Caddy 的 Linux 主机上，将 `note.example.com` 和 `img.example.com` 的 DNS 指向 `<SERVER_IP>`。以下命令在仓库的 `deploy` 目录执行。

```sh
cp .env.example .env
chmod 600 .env
openssl rand -hex 32
```

编辑 `.env`，填入实际镜像地址、两个域名、管理员哈希和上一步生成的 `APP_SECRET`。哈希必须用单引号包裹，避免 Compose 把美元符号当作变量。私有镜像需要先执行 `docker login registry.cn-hangzhou.aliyuncs.com`。

```sh
mkdir -p data
sudo chown 1000:1000 data
docker compose pull
docker compose up -d
docker compose ps
curl -fsS http://127.0.0.1:3100/healthz
```

容器仅发布宿主机回环端口。修改 `HOST_PORT` 时，同时更新反代上游及上面的健康检查地址。升级时在同一目录重新执行 `docker compose pull` 和 `docker compose up -d`。

- **Nginx / 宝塔 / 1Panel**使用 [Nginx 示例](deploy/nginx.conf.example) 配置两个站点，在现有代理上为两者启用 HTTPS。把 `map` 放在 Nginx 的 `http` 上下文，并将代理规则合并到各自的 HTTPS 站点。执行 `nginx -t` 后重载。
- **Caddy**使用 [Caddy 示例](deploy/Caddyfile.example) 配置两个站点，要求 Caddy 2.10 或更高版本。验证并重载 Caddy 配置，由现有 Caddy 处理 HTTPS 和 WebSocket。

应用域名承载前端、API 和 WebSocket。图片域名只允许 `/i/*`，其他路径返回 404。反代上游使用宿主机回环地址，因此代理也需要能访问宿主机的回环网络。

Compose 默认通过 `TRUST_PROXY` 信任回环、链路本地和私有网络地址。可在 `.env` 中以逗号分隔的地址或网段指定实际的可信反代。

## GitHub Actions 发布到阿里云 ACR

在 ACR 创建 `edgeless` 镜像仓库。在 GitHub 仓库的 **Settings → Secrets and variables → Actions** 中添加以下仓库 Secrets。

| Secret | 内容 |
| --- | --- |
| `ACR_REGISTRY` | 镜像仓库主机名，例如 `registry.cn-hangzhou.aliyuncs.com`，省略协议和路径 |
| `ACR_NAMESPACE` | ACR 命名空间，例如 `<your-namespace>` |
| `ACR_USERNAME` | ACR 登录用户名 |
| `ACR_PASSWORD` | ACR 登录凭据 |
| `VITE_TLDRAW_LICENSE_KEY` | 生产 HTTPS 部署必需的 tldraw 前端许可证密钥。Vite 会将其写入浏览器可下载的前端产物 |

非商业项目可向 tldraw 申请免费的 Hobby License。本地通过 `http://localhost` 或其他 HTTP 回环地址开发时无需设置许可证密钥。自行构建镜像时，通过 Docker 构建参数传入 `VITE_TLDRAW_LICENSE_KEY`，并使用新镜像重新部署。生产 HTTPS 环境缺少密钥时，画布会在 5 秒后隐藏。

工作流在推送 `main`、推送 `v*` 标签或手动触发时发布 `linux/amd64` 镜像。类型检查和测试通过后，工作流构建候选镜像，并在推送前验证健康检查、前端首页、登录 Cookie 和图片域名隔离。每次发布都有提交标签，`main` 同时更新 `latest`，版本标签推送同时发布对应版本。部署时可通过 `EDGELESS_IMAGE` 指定版本。
