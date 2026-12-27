# Atoms MVP

> 参考 [atoms.dev](https://atoms.dev/) 的 AI 应用构建器 · MVP。
> 当前进度：**T1–T18 已全部实现并部署到云服务器**（`http://<服务器IP>`，纯 HTTP 暂未启用 HTTPS）。
> **v0.8 模型策略不变**：不设平台额度、平台不持有任何模型 Key；用户必须填写自己的大模型 API Key（OpenAI 兼容服务商），可在设置页配置**多份 Key / 模型**并在工作台随时切换；Key 只存浏览器本机，随单次请求经服务端内存转发，不落库、不写日志。
> **v0.9.1（不设 token 上限）**：输入（想法 / 迭代指令）不设字数上限，输出不传 `max_tokens`（由模型/服务商决定最大输出）；服务端保留对 `finish_reason=length` 的识别与一次精简重试作为兜底。
> **v0.9（BYOK 调整）**：Base URL **不设域名白名单**（`BYOK_ALLOWED_HOSTS` 已移除），任意公网 https 的 OpenAI 兼容接口均可配置（如百炼专属地址 `https://llm-xxx.cn-beijing.maas.aliyuncs.com/compatible-mode/v1`）；服务端保留 https / 禁 IP / DNS 解析禁内网 / 禁重定向的 SSRF 防护。
> **v0.8 生成物升级（ADR-007）**：从三文件纯静态升级为**七文件全栈应用**（前台 + 独立后台 CMS + Node/Express `server.js` + Postgres `db/schema.sql`）；每个项目拉起**独立 Docker 容器 + 独立宿主端口（18100+）+ 独立 Postgres schema**，预览即真实运行，后台 CMS 有独立登录。
> 方案文档见 `docs/atoms-mvp-plan.md`，沙箱架构见 `docs/adr-007-app-sandbox.md`，**完整技术文档见 `docs/technical-doc.md`**，部署运维见 `docs/deploy.md`。

---

## 这是什么

一个「说一句话就生成可发布 Web 应用（含前后端 + 后台 CMS）」的平台骨架：

- 前端：`apps/web` —— React 19 + Vite + TypeScript + Tailwind CSS
- 后端：`apps/api` —— Fastify + TypeScript + Drizzle ORM + PostgreSQL 16
- 入口：`caddy` 容器 —— 纯 HTTP 反向代理（`/api/*`、`/healthz` → api）+ 托管前端静态文件
- 共享契约：`packages/shared` —— 错误码、`APP_FILES`、API 路径、DTO、事件类型
- 生成物运行时：`apps/app-runtime` —— `atoms-app-runtime:latest`（node:20-alpine + express@4 + pg@8 全局包）

功能闭环：**想法 → 方案卡确认（Emma）→ 架构计划（Bob）→ 七文件流式编码（Alex）→ 静态校验修复 → 真实启动沙箱探活（失败带日志回修）→ 独立端口沙箱预览 / 后台 CMS 登录 / 对话迭代 / 版本回滚 → 发布 `/p/{slug}`（302 到沙箱独立端口） / 导出 ZIP / 提交到 Git（内置 `git_mcp`）**。模型调用一律使用用户自带 API Key（BYOK，必填，可配置多份并切换）。

## 目录结构

```
.
├─ apps/
│  ├─ web/                 # React SPA（5 个页面）
│  │  ├─ Dockerfile        # 多阶段：构建 web → caddy 镜像
│  │  └─ src/
│  │     ├─ app/pages/     # Home / Projects / Workspace / Settings / Published
│  │     └─ lib/           # api.ts / settings.ts / preview.ts
│  ├─ app-runtime/         # 生成物运行时镜像（atoms-app-runtime:latest）
│  │  └─ Dockerfile        # node:20-alpine + express@4 + pg@8，USER 1000:1000
│  └─ api/                 # Fastify API
│     ├─ Dockerfile        # 多阶段：构建 api → 运行镜像（非 root，预装 git）
│     ├─ docker-entrypoint.sh  # 先跑迁移，再起服务
│     ├─ drizzle.config.ts
│     ├─ drizzle/          # 迁移 SQL（版本化入库，共 6 条）
│     ├─ src/
│     │  ├─ app.ts         # buildApp 工厂、错误处理、日志脱敏配置
│     │  ├─ server.ts      # 入口：配置校验 → 建 DB → 恢复 → 沙箱自检 → 监听
│     │  ├─ lib/           # config / sandbox / dockerClient / secretBox / modelResolver …
│     │  ├─ routes/        # health / session / projects / runs / versions / publish / settings / git / sandbox
│     │  ├─ engine/        # spec/plan/七文件/iterate/validators（含 MockProvider）
│     │  ├─ jobs/runService.ts  # 调度、状态机、SSE 广播、沙箱启动回修
│     │  ├─ mcp/git/       # 内置 git_mcp
│     │  └─ db/            # client.ts / schema.ts / migrate.ts
│     └─ test/             # vitest 单测（54 个）
├─ packages/shared/        # 前后端共用类型与常量（APP_FILES / SandboxInfo / BuildEvent）
├─ scripts/                # smoke-t1 / backup-db / restore-db / healthcheck / install-ops
├─ docker-compose.yml      # caddy / api（挂 docker.sock）/ postgres
├─ Caddyfile               # 反向代理与安全响应头
└─ .env.example            # 环境变量示例（复制为 .env，含 SANDBOX_* 段）
```

---

## 快速开始（Docker，本地纯 HTTP）

前置：本机有 Docker 与 Compose v2；`8080` 端口空闲（被占用就改 `.env` 的 `HTTP_PORT`）。

```bash
# 1. 准备环境变量
cp .env.example .env

# 2. 改 4 个值（.env 已被 .gitignore 忽略，不会入库）
#    POSTGRES_PASSWORD      强随机密码，例：openssl rand -hex 16
#    DATABASE_URL           把里面的密码同步改成上面的 POSTGRES_PASSWORD
#    SESSION_SECRET         至少 32 字符，例：openssl rand -hex 32
#    APP_BASE_URL           本地保持 http://localhost:8080

# 3. 构建并启动（首次要拉镜像 + 装依赖，可能几分钟）
docker compose up -d --build

# 4. 看状态：三个服务都应是 running (healthy)
docker compose ps

# 5. 验收探活
curl http://localhost:8080/healthz
# 期望：{"ok":true,"version":"0.1.0","uptimeMs":...,"checks":{"db":"up"},"ts":"..."}

# 6. 浏览器打开
#    http://localhost:8080        → 首页显示「服务正常」
```

一键冒烟（首页 + 探活 + SPA fallback + 404 契约 + 端口暴露面）：

```bash
bash scripts/smoke-t1.sh
```

停止 / 重置：

```bash
docker compose down          # 停止（保留数据卷）
docker compose down -v       # 停止并删除数据卷（清空数据库）
```

Windows 下没有 `openssl` 时可用 Node 生成随机串：

```bash
node -e "console.log(require('crypto').randomBytes(16).toString('hex'))"   # 密码
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"   # SESSION_SECRET
```

---

## 本机混合开发（改代码即时生效，可选）

适合改前端 / 后端时用：本机直接跑 `web` 与 `api`（热更新），只把 Postgres 放在容器里。

```bash
docker compose up -d postgres     # 只起数据库（仅绑定 127.0.0.1:5432）
pnpm install                      # 首次
pnpm dev                          # 先构建 shared，再并行启动 api(:3000) 与 web(:5173)
```

- 前端：<http://localhost:5173>（Vite 已把 `/api`、`/healthz` 代理到本机 `:3000`）
- `api` 会从仓库根目录 `.env` 读配置，因此 `.env` 里 `DATABASE_URL` 的主机是 `localhost`（容器内 `docker compose` 会自动把它改写成 `postgres` 主机，无需手工切换）。
- 首次或改表结构后跑迁移：`pnpm db:migrate`。

> 没有 Docker 也能只验证 `api` 的降级行为：`.env` 配好后 `pnpm --filter @atoms/api dev`，首页会显示「数据库未连接」，`/healthz` 返回 503 —— 这是预期的，不是 bug。

---

## 验收清单（T1，12 项）

| # | 检查项 | 命令 / 做法 | 通过标准 |
|---|---|---|---|
| 1 | 三个服务 healthy | `docker compose ps` | `caddy` / `api` / `postgres` 均 `running (healthy)` |
| 2 | `/healthz` 正常 | `curl http://localhost:8080/healthz` | `200` 且 `"ok":true`、`"checks":{"db":"up"}` |
| 3 | 首页可访问且联通后端 | 打开 `http://localhost:8080` | 页面显示「服务正常」 |
| 4 | 迁移自动执行且幂等 | `docker compose logs api`；再 `docker compose restart api` | 首次日志有迁移输出；重启不报错 |
| 5 | 暴露面最小 | `docker compose ps` | 只有 `caddy` 对外映射 8080；`api` 无宿主机端口；`postgres` 仅绑定 `127.0.0.1` |
| 6 | 非 root 运行 | `docker compose exec api id` | uid 不是 0（node 用户） |
| 7 | 重启数据不丢 | `docker compose down && docker compose up -d` | `/healthz` 仍正常，`pgdata` 卷存在 |
| 8 | 优雅停止 | `docker compose stop api` | 日志出现「开始优雅关闭 / 已优雅关闭」，无未捕获异常 |
| 9 | 配置 fail-fast | 删掉 `.env` 的 `SESSION_SECRET` 后 `docker compose up api` | 立即退出，打印「SESSION_SECRET 至少 32 个字符…」 |
| 10 | 本机热更可用 | 按上节 `pnpm dev` | 改前端即时生效；改 api 自动重启 |
| 11 | 一键冒烟通过 | `bash scripts/smoke-t1.sh` | 退出码 0，全部 PASS |
| 12 | 无密钥入库 | `git ls-files | grep -E '^\.env$'`；`git grep -n 'please-change-me'` | 仓库里没有 `.env`，也没有任何真实密码 / Key |

---

## 常用命令

| 命令 | 作用 |
|---|---|
| `pnpm build` | 依次构建 shared → api → web |
| `pnpm typecheck` | 全仓 TypeScript 类型检查 |
| `pnpm test` | 运行全部单测（api 目前 54 个：配置 13 + Base URL/SSRF 7 + 引擎/发布/Git 6 + 探活与错误处理 6 + 会话与项目 12 + 沙箱编排 14） |
| `pnpm dev` | 本机并行启动 api(:3000) + web(:5173)（热更新） |
| `pnpm db:generate` | 改了 `apps/api/src/db/schema.ts` 后生成迁移 SQL 到 `apps/api/drizzle/` |
| `pnpm db:migrate` | 对 `.env` 里的 `DATABASE_URL` 执行迁移（容器内由 entrypoint 自动执行） |
| `bash scripts/smoke-t1.sh` | 冒烟：`/healthz`、首页、SPA fallback、404 契约、暴露面 |
| `bash scripts/backup-db.sh` | 服务器上执行：pg_dump 备份到 `/opt/atoms-backups`（保留 7 天，可 `OFFSITE_TARGET` 异地同步） |
| `bash scripts/restore-db.sh <备份>` | 默认**演练**（恢复临时库校验后删除）；加 `--production --yes` 才覆盖生产库 |
| `bash scripts/healthcheck.sh` | 探活 `/healthz`，失败写日志并可 POST 告警 Webhook |
| `bash scripts/install-ops.sh` | 服务器 root 执行：写入 cron（每日 03:30 备份 + 每 5 分钟探活） |

> 完整部署、升级回滚、备份恢复、HTTPS 启用与故障排查见 **`docs/deploy.md`**。

## 环境变量

全部变量与默认值见 `.env.example`：

1. **必填**：`POSTGRES_PASSWORD`、`DATABASE_URL`、`SESSION_SECRET`、`APP_BASE_URL`
2. **模型接入（v0.7 / 后续修订）**：**不设 Base URL 域名白名单**（`BYOK_ALLOWED_HOSTS` 已移除，旧 `.env` 残留会被忽略）：用户在设置页手填任意 OpenAI 兼容接口即可，服务端仍保留 SSRF 防线（仅 https、禁 IP / 内网 / 回环 / 元数据地址、出站前 DNS 解析校验、禁重定向）。**没有 `PLATFORM_*` 平台模型变量、没有每日次数 / 全局熔断变量** —— 平台不承担模型费用。
3. **Git 集成**：`GIT_ALLOWED_HOSTS`（默认 `github.com`）、`GIT_REPO_PREFIX`、`GIT_DEFAULT_VISIBILITY`、`GIT_COMMIT_AUTHOR`
4. **并发 / 限流 / 准入**：`MAX_CONCURRENT_RUNS`、`IP_HOURLY_RATE_LIMIT`、`TRIAL_ACCESS_CODE`（可选）
5. **每应用沙箱（ADR-007）**：`SANDBOX_ENABLED`、`DOCKER_SOCKET_PATH`、`SANDBOX_IMAGE`、`SANDBOX_PORT_BASE`（默认 18100，**云安全组需放行 18100–20000**）、`SANDBOX_MAX_APPS`、`SANDBOX_IDLE_MINUTES`、`SANDBOX_MEMORY_MB`、`SANDBOX_CPUS`、`SANDBOX_NETWORK`（`atoms-apps`，**须普通 bridge，`SANDBOX_NETWORK_INTERNAL=false`**）、`SANDBOX_HOST_PATH`（`/opt/atoms-sandbox`，属主 1000:1000）、`SANDBOX_DB_HOST`（`postgres`）、`DOCKER_SOCKET_GID`（`987`）

约定：`.env` 绝不入库；轮换 `SESSION_SECRET` 会使所有访客 Cookie 失效（上线后慎换）。旧版本 `.env` 里残留的 `PLATFORM_*` / `PLATFORM_DAILY_BUILD_CAP` / `VISITOR_DAILY_*` 会被忽略，建议删掉。

---

## 常见问题

- **8080 被占用**：改 `.env` 的 `HTTP_PORT`（如 `8090`），`APP_BASE_URL` 一并改，然后 `docker compose up -d`。
- **首次 `docker compose up --build` 很慢**：要拉 Node / Postgres / Caddy 镜像并安装依赖 `[估算，数分钟]`，之后有缓存会快很多。
- **首页显示「服务不可用」**：先 `docker compose ps` 看 `api` 是否 healthy，再看 `docker compose logs api`。
- **首页显示「数据库未连接」**：说明 API 起来了但连不上库，检查 `postgres` 是否 healthy、`.env` 的密码与 `DATABASE_URL` 是否一致。
- **改表结构后忘了生成迁移**：`pnpm db:generate` → 重启 `api` 容器（entrypoint 会自动跑迁移）。
- **本机没有 Docker**：只能跑 `pnpm dev` 验证前端与 API 的降级路径；完整验收需要 Docker。

## 已实现接口

| 方法与路径 | 说明 |
|---|---|
| `GET /healthz` | 存活 + 数据库连通（异常返回 503） |
| `POST /api/session/bootstrap` | 确保访客 Cookie（`vsid`，HttpOnly / SameSite=Lax，库里只存 sha256）；返回 `{ ok, accessRequired, byokRequired: true }` |
| `POST /api/access-code` | 提交试用访问码（开启 `TRIAL_ACCESS_CODE` 时） |
| `GET/POST /api/projects`、`GET/PATCH/DELETE /api/projects/:id` | 项目 CRUD；归属校验失败一律 404 |
| `POST /api/projects/:id/spec` | 发起首轮方案（**必须带 `X-Byok-Base-Url / X-Byok-Model / X-Byok-Key`**，缺失返回 `400 API_KEY_REQUIRED`；Base URL 非法/指向内网返回 `400 BASE_URL_NOT_ALLOWED`）；停在 `awaiting_confirm` |
| `POST /api/runs/:id/confirm` · `cancel` · `GET /api/runs/:id` | 确认方案继续构建 / 取消 / 查询 run |
| `GET /api/runs/:id/events?after_seq=` | SSE 事件流（回放 + 实时 + 心跳；支持断线续看） |
| `GET /api/projects/:id/runs/latest` | 项目最新 run |
| `POST /api/projects/:id/iterate` | 对话迭代（同样必带 `X-Byok-*` 头） |
| `GET /api/projects/:id/versions` · `versions/current` · `POST /api/projects/:id/rollback` | 版本列表 / 当前版本 / 回滚 |
| `POST/DELETE /api/projects/:id/publish`、`GET /p/:slug` | 发布（立即起沙箱）/ 取消发布（回收容器）/ 公开入口：沙箱在跑则 302 到独立端口，否则休眠说明页 |
| `GET /api/projects/:id/sandbox` | 沙箱状态与预览地址（含仅本人可见的后台管理员口令） |
| `POST /api/projects/:id/sandbox/start` · `stop` | 启动/重建沙箱（按当前版本）· 停止（保留数据） |
| `POST /api/settings/byok/test` | BYOK 测试连接（`X-Byok-Base-Url / X-Byok-Model / X-Byok-Key` 头，不落库；仅做 https / IP / SSRF 与 DNS 解析校验，不限域名） |
| `POST /api/settings/git/test` · `POST /api/projects/:id/git/push` | 内置 `git_mcp` 测试连接 / 自动建仓（或复用）并推送源码（`X-Git-*` 头，不落库） |

## 范围边界

- 已完成：T1 工程骨架与部署、T2 访客会话 + 表 + 项目 CRUD、T3 流水线引擎、T4 服务端调度 + SSE 续看、T5 校验修复、T6 工作台 + 预览、T7 版本迭代与回滚、T8 发布与导出、T9 限流 / 访问码、T10 BYOK（**v0.7 起为唯一模型通路、必填、可多份切换**）、T11 部署上线、T12 内置 `git_mcp`；**T13 全栈七文件引擎、T14 每应用 Docker 沙箱编排、T15 前端沙箱预览、T16 数据层与真启动校验回修、T17 发布指向运行中沙箱、T18 上线验证与文档（ADR-007）**。
- 不做：HTTPS（上线前由 Caddy 启用）、**平台级**登录账号（生成物自带独立后台登录）、每应用独立数据库实例（当前为同实例多 schema）、CI/CD、K8s、Redis、多环境、平台额度与计费。
- 未实测：真实大模型生成的全栈七文件通过真启动校验（离线单测用 `MockProvider` 覆盖；线上已用 MockProvider + 真实 Docker 跑通「生成 → 沙箱 → 后台登录写数据 → 前台读到 → 发布 302」全链路）。
