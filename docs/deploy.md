# Atoms MVP · 部署与运维手册

> 适用版本：v0.8（ADR-007 全栈生成物 + 每应用 Docker 沙箱；T1–T18 全量）。目标读者：负责这台云服务器的你。
> 原则：所有密钥只在服务器 `.env` 或用户浏览器；所有操作可回滚、可验证。

---

## 1. 运行拓扑

| 服务 | 镜像 / 构建 | 对外端口 | 说明 |
|---|---|---|---|
| `caddy` | `apps/web/Dockerfile`（构建 SPA → caddy 镜像） | `80`（`HTTP_PORT` 可改） | 平台入口：静态站点 + `/healthz` + `/api/*` + `/p/*`；启用 HTTPS 后加 `443` |
| `api` | `apps/api/Dockerfile`（Node 22 非 root） | 不映射 | Fastify API：访客 Cookie、项目/版本/发布、生成调度 + SSE、BYOK 透传、沙箱编排（挂 `docker.sock`）；v0.9.2 起已移除 Git 推送 |
| `postgres` | `postgres:16-alpine` | `127.0.0.1:5432` | 数据存储（8 张业务表 + 每应用 schema `app_*`；v0.9.2 已删除 `git_pushes`）；仅本机回环，供排障/备份用 |
| `atoms-app-runtime`（按需） | `apps/app-runtime/Dockerfile` 构建 `atoms-app-runtime:latest` | 由 api 编排，**每应用一个容器**，映射宿主端口 `18100+` | 生成物全栈运行时：node:20-alpine + express@4 + pg@8，USER 1000:1000 |

- 代码目录：`/opt/atoms-mvp`；环境变量：`/opt/atoms-mvp/.env`（600，不入库）。
- 数据卷：`pgdata`（数据库）、`caddy_data` / `caddy_config`。
- 沙箱源码目录：`/opt/atoms-sandbox`（属主 `1000:1000`，与 api 容器内同路径挂载）。
- 备份目录：`/opt/atoms-backups`（`atoms-YYYYMMDD-HHMMSS.sql.gz`，默认保留 7 天）。
- 沙箱网络：`atoms-apps`（普通 bridge；api 与 postgres 由 api 启动时自动接入）。

---

## 2. 首次部署（新机器）

```bash
# 1) 基础环境：Docker + Compose（脚本以 CentOS Stream 8 为例）
dnf config-manager --add-repo https://download.docker.com/linux/centos/docker-ce.repo
dnf -y install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
systemctl enable --now docker
# 国内网络若拉不动 Docker Hub，配置 /etc/docker/daemon.json registry-mirrors 后重启 docker

# 2) 放代码与配置
mkdir -p /opt/atoms-mvp && tar xzf atoms-mvp.tgz -C /opt/atoms-mvp && cd /opt/atoms-mvp
cp .env.example .env && chmod 600 .env
# 编辑 .env：POSTGRES_PASSWORD、DATABASE_URL（与密码一致）、SESSION_SECRET（openssl rand -hex 32）、
#           APP_BASE_URL、HTTP_PORT=80（BYOK 的 Base URL 不设域名白名单，旧 .env 里的 BYOK_ALLOWED_HOSTS 会被忽略）
# 可选：TRIAL_ACCESS_CODE（试用访问码）；旧 .env 里的 GIT_* 变量会被忽略
# 沙箱（v0.8）：SANDBOX_ENABLED=true、SANDBOX_NETWORK=atoms-apps、SANDBOX_NETWORK_INTERNAL=false、
#   SANDBOX_PORT_BASE=18100、SANDBOX_HOST_PATH=/opt/atoms-sandbox、SANDBOX_DB_HOST=postgres、
#   DOCKER_SOCKET_GID=$(stat -c %g /var/run/docker.sock)（取实际输出值）

# 2.5) 沙箱前置（v0.8）：安全组放行 18100-20000；建目录并归属 api 容器用户；构建应用运行时镜像
mkdir -p /opt/atoms-sandbox && chown 1000:1000 /opt/atoms-sandbox && chmod 755 /opt/atoms-sandbox
cd /opt/atoms-mvp/apps/app-runtime && docker build -t atoms-app-runtime:latest . && cd /opt/atoms-mvp

# 3) 构建并启动（api 入口会先自动执行数据库迁移）
docker compose up -d --build
docker compose ps
docker compose logs api --tail 20 | grep -E '沙箱|joinedNetwork'   # 期望：沙箱已就绪 … joinedNetwork: true

# 4) 验收
curl -s http://127.0.0.1/healthz      # {"ok":true,...,"checks":{"db":"up"}}
bash scripts/smoke-t1.sh              # 首页 / SPA fallback / 404 契约
BASE_URL=http://<公网IP> node .workbuddy/tools/e2e-byok.mjs   # 可选：BYOK 前置校验与错误路径

# 5) 安装运维定时任务（每日备份 + 每 5 分钟健康检查）
bash scripts/install-ops.sh
```

验证备份与恢复演练（装完立即做一次）：

```bash
bash scripts/backup-db.sh
ls -lh /opt/atoms-backups/
bash scripts/restore-db.sh "$(ls -1t /opt/atoms-backups/atoms-*.sql.gz | head -1)"   # 默认演练：恢复到临时库校验后删除
```

---

## 3. 日常升级与回滚

**升级**（本机打包 → 上传 → 解压 → 重建）：

```bash
# 本机
git archive --format=tar.gz -o .workbuddy/tools/atoms-mvp.tgz HEAD
scp -i <部署私钥> .workbuddy/tools/atoms-mvp.tgz <用户>@<服务器地址>:/tmp/
# 服务器
cd /opt/atoms-mvp && tar xzf /tmp/atoms-mvp.tgz && chmod +x apps/api/docker-entrypoint.sh scripts/*.sh
docker compose up -d --build && docker compose ps
curl -s http://127.0.0.1/healthz
```

- 迁移随 `api` 容器启动自动执行（`docker-entrypoint.sh` 先 `drizzle` 迁移再起服务），幂等可重复执行。
- 只改了前端或后端时 `--build` 只会重建变化层（有缓存，通常 < 1 分钟）。
- 沙箱：升级代码时**不要删** `/opt/atoms-sandbox`（保留各应用源码与数据 schema）；api 重建后会自动重新接入 `atoms-apps` 网络。若同时改了 `apps/app-runtime/Dockerfile`，需重新 `docker build -t atoms-app-runtime:latest .`；已在运行的应用容器需在工作台点「重新启动」或在下次生成时重建。

**回滚（两种）**：

1. **代码回滚**：`git checkout <上一个提交>` → 打包上传 → `docker compose up -d --build`。注意数据库迁移不会自动回退；有破坏性迁移时需用备份恢复（见 §4）。
2. **镜像回滚（更快）**：每次升级前给镜像打 tag，出问题切回上一 tag：

```bash
# 发布前
docker tag atoms-mvp-api:latest atoms-mvp-api:prev && docker tag atoms-mvp-caddy:latest atoms-mvp-caddy:prev
# 出问题回滚（compose 用固定 tag 时）或直接回退代码重建
```

建议每次发版都在仓库打 git tag（如 `v0.7.0`）并记录当前镜像 id：`docker images | grep atoms-mvp`。

---

## 4. 备份与恢复

| 项 | 做法 |
|---|---|
| 自动备份 | `install-ops.sh` 写入 `/etc/cron.d/atoms-ops`：每日 03:30 执行 `scripts/backup-db.sh`，gzip 后存 `/opt/atoms-backups`，保留 7 天，写 `backup.log` |
| 手动备份 | `cd /opt/atoms-mvp && bash scripts/backup-db.sh` |
| 备份校验 | 脚本内置：非空 + `gzip -t`；恢复演练再验证一次可完整导入 |
| 异地备份 | 在 `/etc/cron.d/atoms-ops` 的备份命令前加 `OFFSITE_TARGET=user@host:/path/`（需配置 SSH 免密与 rsync）；未配置时仅本机保留，**同机磁盘损坏会同时丢** |
| 恢复演练（推荐每月一次） | `bash scripts/restore-db.sh <备份文件>`：恢复到临时库 `atoms_restore_check`，打印关键表行数与迁移数后自动删除，不碰生产库 |
| 生产恢复（谨慎） | `bash scripts/restore-db.sh <备份文件> --production --yes`：先自动做一次保底备份 → 停 `api` → 重建 `public` schema → 导入 → 启 `api` |

> `.env`、用户浏览器里的模型 Key 与 Git Token 不在数据库备份范围内；`.env` 请另行离线保管（密码管理器）。

---

## 5. 监控与告警

- **容器自愈**：三个服务均 `restart: unless-stopped`；`api` / `postgres` 带 healthcheck，`caddy` 等 `api` healthy 后才启动。
- **本机探活**：`scripts/healthcheck.sh` 每 5 分钟由 cron 执行，请求 `http://127.0.0.1/healthz`，校验 `ok=true` 且 `db=up`；失败写 `/var/log/atoms-health.log`，设置 `HEALTH_ALERT_WEBHOOK` 后 POST `{"text":"..."}`（企业微信/钉钉机器人可在脚本中调整 payload 字段）。
- **外部探活（强烈建议）**：用任意第三方拨测（或另一台机器 cron）定时请求 `http://<公网IP或域名>/healthz`，200 且 `"db":"up"` 为正常。服务器整机宕机时，本机 cron 无法告警，必须外部探活。
- **日志**：`docker compose logs api --tail 100`；日志有大小限制（10MB × 3）；pino 已脱敏 `cookie / authorization / x-byok-key / x-git-token`。
- **磁盘水位**：`df -h /`，> 80% 时清理旧备份或扩容；`docker system df` 查看镜像/卷占用。

---

## 6. 安全清单（上线后逐项确认）

- [ ] 服务器登录已改用强密码 / 仅密钥登录；更稳妥：`sshd_config` 设 `PasswordAuthentication no`，只留密钥登录（**先确认部署密钥能登录并备份好**）。
- [ ] 云厂商安全组放行 `22 / 80`（启用 HTTPS 后加 `443`）**以及应用沙箱端口段 `18100–20000`（ADR-007 独立端口预览，线上已放行）**；`5432`、`3000` 不对外。
      > 预览端口属公网暴露（无平台鉴权，仅靠不可枚举的容器端口；单人自用可接受）。若后续多人使用，需在应用容器前加访问控制。
- [ ] 沙箱安全边界确认：`SANDBOX_NETWORK_INTERNAL=false`（Docker internal 网络不支持端口发布，见 ADR-007 §8）；生成物容器可出网、与平台共用 DB 用户 `atoms`（schema 隔离）——已记录为已知局限，多人使用前需加 egress 白名单与每应用独立 DB 角色。
- [ ] `/opt/atoms-sandbox` 属主 `1000:1000`；`atoms-app-runtime:latest` 已构建且 `docker run --rm --read-only --user 1000:1000 --tmpfs /tmp atoms-app-runtime:latest node -e "require('express');require('pg');console.log('ok')"` 输出 ok。
- [ ] `/opt/atoms-mvp/.env` 权限 600、属主 root；`.env` 不在 Git 中。
- [ ] `/opt/atoms-backups` 权限 700，备份文件 600。
- [ ] 若担心被刷，设置 `TRIAL_ACCESS_CODE`，并把每 IP 每小时次数 `IP_HOURLY_RATE_LIMIT` 调到预算可承受范围。
- [ ] 定期 `dnf update -y` 更新系统与 Docker；升级前先备份。
- [ ] 确认 `docker compose logs api` 中没有出现任何 `X-Byok-Key` / `X-Git-Token` 明文。

---

## 7. 启用 HTTPS（拿到域名后）

当前为 `IP + 纯 HTTP`，模型 Key / Git Token 虽只在内存中使用，但会随 HTTP 明文经过公网，**有域名后应尽快启用 HTTPS**：

1. 域名 A 记录解析到服务器 IP；云厂商安全组放行 `443`。
2. `.env`：`APP_BASE_URL=https://你的域名`、`HTTP_PORT=80`（或改用 443 映射）。
3. `Caddyfile`：把顶部全局块改为 `{ admin off }`（去掉 `auto_https off`），站点地址由 `:8080` 改为 `你的域名`，并确保 `docker-compose.yml` 中 `caddy` 映射 `80:80` 与 `443:443`（容器内 Caddy 改监听 80/443）。
4. `docker compose up -d --build`，观察 `docker compose logs caddy` 证书签发成功；访问 `https://你的域名/healthz`。
5. 之后 Cookie 自动带 `Secure`（由 `APP_BASE_URL` 是否 https 决定），无需改代码。

> 国内地域服务器使用 80/443 对外提供 Web 服务需要 ICP 备案，请提前办理；未备案时域名可能被阻断。

---

## 8. 常见故障排查

| 现象 | 排查顺序 |
|---|---|
| 首页打不开 / 502 | `docker compose ps` → `docker compose logs caddy --tail 50` → `docker compose logs api --tail 50` |
| `/healthz` 返回 503 `db:down` | `docker compose ps postgres`；`docker compose logs postgres --tail 50`；检查 `.env` 中 `POSTGRES_PASSWORD` 与 `DATABASE_URL` 是否一致；磁盘是否已满 |
| `api` 启动即退出 | `docker compose logs api`：多为 `.env` 缺项或格式错（配置校验 fail-fast，如 `SESSION_SECRET` 过短、`DATABASE_URL` 非法） |
| 点生成提示「尚未填写大模型 API Key」 | 前端本机没有配置；到「设置 → 大模型 API Key」重新添加 |
| 设置页 Base URL 保存 / 测试连接失败 | v0.9 起不设域名白名单，任意公网 https 接口均可；若被拒绝，检查是否为 `https://`、是否用了 IP 字面量、是否含账号密码或查询串、域名是否能解析到公网地址 |
| 点生成提示「Base URL 不能直接使用 IP 地址 / 必须以 https:// 开头 / 指向内网地址」 | 属于 SSRF 防护：只能填写公网 https 域名，不能填 IP、http、带账号密码或指向内网 / 云元数据的地址 |
| 生成失败 `PROVIDER_*` | 到设置页「测试连接」；按错误码处理：401 Key 无效、429 限流、402 余额不足、404 多为 Base URL 路径不对（通常需要以 `/v1` 结尾）、网络不可达 |
| 生成后停在「等待确认方案」但刷新后无法确认 | 服务重启会丢失内存中的 Key（BYOK 不留存服务端），重新生成方案即可 |
| 发布页打不开 / 空白 | `curl -i http://<IP>/p/<slug>` 看状态：302 到 `http://<IP>:<port>/`（应用在跑，跟随后应 200）；200 休眠页（容器空闲回收，去工作台启动沙箱）；404（未发布或 slug 不存在）。旧快照模式带 `CSP sandbox`，属正常 |
| 工作台预览区显示「应用启动失败」 | 看面板上的 `lastError` 与生成日志里的 `sandbox:error`（带容器日志尾部）；常见：生成物 `server.js` 语法/运行时错误、`db/schema.sql` 用了保留字（如列名 `desc`→改 `description`）、`/api/health` 未实现。直接看容器日志：`docker logs <容器名> --tail 50` |
| 预览 iframe 空白 / 公网打不开 `18100+` | ① 安全组是否放行 `18100–20000`（`curl -m 5 http://<IP>:<port>/api/health` 应从外网 200）；② `docker ps --filter name=atoms-app` 看端口映射；③ 服务器本机 `curl http://127.0.0.1:<port>/api/health` 确认应用活着；④ `docker compose logs api \| grep 沙箱` 看是否 `joinedNetwork:true` |
| 应用内数据读写 500 / 表不存在 | 应用容器连不上库或 `search_path` 失效：确认 `atoms-apps` 网络中有 `postgres`（别名 `postgres`）；确认 `SANDBOX_NETWORK_INTERNAL=false`（internal 网络不支持端口发布）；`DATABASE_URL` 的 `options` 空格必须编码为 `%20`（代码已处理） |
| 沙箱容器起不来（Docker socket 权限） | `docker compose logs api` 出现 `EACCES /var/run/docker.sock`：确认 `.env` 的 `DOCKER_SOCKET_GID` 等于 `stat -c %g /var/run/docker.sock`（按实际输出填写），并确认 compose 里 `group_add` 与 socket 挂载存在；`docker compose up -d` 重建 api |
| 沙箱目录写不进去 / 挂载为空 | `/opt/atoms-sandbox` 需属主 `1000:1000`（`chown 1000:1000 /opt/atoms-sandbox`），且 compose 为同路径挂载 `${SANDBOX_HOST_PATH}:${SANDBOX_HOST_PATH}` |
| Git 提交失败 | 设置页「测试连接」验证 Token；常见为 401 Token 无效、403 无建仓权限、仓库重名冲突、分支保护；`docker compose logs api` 有脱敏后的原因 |
| 忘记访问码 / 要换访问码 | 改 `.env` 的 `TRIAL_ACCESS_CODE` → `docker compose up -d api`（访客需重新输入新码） |
| 网站能打开但 SSH 22 连不上（TCP 能通、收不到 banner 或超时） | 多数是 `sshd` 异常或云厂商对 22 的临时限制：先稍等重试；持续不通时用云厂商控制台 **重启实例 / VNC 登录**，执行 `systemctl restart sshd`。重启后 `docker`（已 enabled）与 `restart: unless-stopped` 的容器会自动恢复，`/healthz` 应回到 200；若仍不通，检查安全组是否放行当前来源 IP 的 22 端口 |

---

## 9. 容量与扩容触发条件

- 当前单机（示例规格：2 vCPU / 4G 级内存）线程内调度：`MAX_CONCURRENT_RUNS=3`，适合客户试用（DAU ≤ 百级 `[估算]`，取决于用户自带 Key 的模型速度）。
- **沙箱资源**：每应用容器默认 `256MB / 0.5 CPU / 128 pids`；`SANDBOX_MAX_APPS=8` 时上限约 `8 × 256MB = 2GB` 额外内存（`[估算]`，不含内核页缓存），4G 级内存机器建议把 `SANDBOX_MAX_APPS` 控制在 `4–6` 或按需扩容。空闲超过 `SANDBOX_IDLE_MINUTES`（默认 10）的容器会被自动停止释放资源。
- **先加资源**：内存升到 8G+、或 `MAX_CONCURRENT_RUNS` 调到 4–5（注意模型调用是 IO 等待，CPU 不是主要瓶颈，内存与连接数才是）。
- **需要扩容的信号**：并发槽长期打满、API 内存持续 > 80%、沙箱容器数常触及 `SANDBOX_MAX_APPS`、需要零停机发版 → 把 `api` 拆成多副本 + 把进程内队列换成外部队列（如 Redis/BullMQ），并把发布页/生成事件通过共享存储同步（M2，见方案 ADR-005）；沙箱侧可迁移到独立节点或 microVM 沙箱平台。
