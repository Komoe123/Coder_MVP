# Atoms MVP

> 参考 [atoms.dev](https://atoms.dev/) 的 AI 应用构建器 · MVP。
> 当前进度：**T1 工程骨架 + T2 访客会话 / 7 张业务表 / 项目 CRUD** 已完成并在云服务器上线（纯 HTTP，暂不启用 HTTPS）。
> 方案文档见 `docs/atoms-mvp-plan.md`（v0.5），任务清单见 `docs/T1-checklist.md`。

---

## 这是什么

一个「说一句话就生成可发布 Web 应用」的平台骨架：

- 前端：`apps/web` —— React 19 + Vite + TypeScript + Tailwind CSS
- 后端：`apps/api` —— Fastify + TypeScript + Drizzle ORM + PostgreSQL 16
- 入口：`caddy` 容器 —— 纯 HTTP 反向代理（`/api/*`、`/healthz` → api）+ 托管前端静态文件
- 共享契约：`packages/shared` —— 错误码、API 路径、健康检查响应类型

T1 只有「能起来、能探活、能优雅停」的基础设施与 5 个占位页面，**不含任何业务功能**；业务在 T2–T12 逐步接入。

## 目录结构

```
.
├─ apps/
│  ├─ web/                 # React SPA（5 个占位路由）
│  │  ├─ Dockerfile        # 多阶段：构建 web → caddy 镜像
│  │  └─ src/
│  │     ├─ app/pages/     # Home / Projects / Workspace / Settings / Published
│  │     └─ lib/api.ts     # 探活封装
│  └─ api/                 # Fastify API
│     ├─ Dockerfile        # 多阶段：构建 api → 运行镜像（非 root，预装 git 供 T12 用）
│     ├─ docker-entrypoint.sh  # 先跑迁移，再起服务
│     ├─ drizzle.config.ts
│     ├─ drizzle/          # 迁移 SQL（版本化入库）
│     ├─ src/
│     │  ├─ app.ts         # buildApp 工厂、错误处理、日志脱敏配置
│     │  ├─ server.ts      # 入口：配置校验 → 建 DB → 监听 → 优雅关闭
│     │  ├─ lib/config.ts  # zod 环境变量校验（fail-fast，不回显变量值）
│     │  ├─ routes/health.ts
│     │  └─ db/            # client.ts / schema.ts / migrate.ts
│     └─ test/             # vitest 单测
├─ packages/shared/        # 前后端共用类型与常量
├─ scripts/smoke-t1.sh     # 一键冒烟
├─ docker-compose.yml      # caddy / api / postgres
├─ Caddyfile               # 反向代理与安全响应头
└─ .env.example            # 环境变量示例（复制为 .env）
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
| `pnpm test` | 运行全部单测（api 目前 25 个：配置 7 + 探活与错误处理 6 + 会话与项目 12） |
| `pnpm dev` | 本机并行启动 api(:3000) + web(:5173)（热更新） |
| `pnpm db:generate` | 改了 `apps/api/src/db/schema.ts` 后生成迁移 SQL 到 `apps/api/drizzle/` |
| `pnpm db:migrate` | 对 `.env` 里的 `DATABASE_URL` 执行迁移（容器内由 entrypoint 自动执行） |
| `bash scripts/smoke-t1.sh` | T1 冒烟 |

## 环境变量

全部变量与默认值见 `.env.example`，分三段：

1. **T1 必填**：`POSTGRES_PASSWORD`、`DATABASE_URL`、`SESSION_SECRET`、`APP_BASE_URL`（本地 `http://localhost:8080`）
2. **T3 / T9 / T10 使用**：平台模型、BYOK 白名单、配额与访问码 —— T1 留空即可，服务端会忽略未声明变量
3. **T12 使用**：`GIT_ALLOWED_HOSTS`（源码提交到 Git 的主机白名单）

约定：`.env` 绝不入库；轮换 `SESSION_SECRET` 会使所有访客 Cookie 失效（上线后慎换）。

---

## 常见问题

- **8080 被占用**：改 `.env` 的 `HTTP_PORT`（如 `8090`），`APP_BASE_URL` 一并改，然后 `docker compose up -d`。
- **首次 `docker compose up --build` 很慢**：要拉 Node / Postgres / Caddy 镜像并安装依赖 `[估算，数分钟]`，之后有缓存会快很多。
- **首页显示「服务不可用」**：先 `docker compose ps` 看 `api` 是否 healthy，再看 `docker compose logs api`。
- **首页显示「数据库未连接」**：说明 API 起来了但连不上库，检查 `postgres` 是否 healthy、`.env` 的密码与 `DATABASE_URL` 是否一致。
- **改表结构后忘了生成迁移**：`pnpm db:generate` → 重启 `api` 容器（entrypoint 会自动跑迁移）。
- **本机没有 Docker**：只能跑 `pnpm dev` 验证前端与 API 的降级路径；完整验收需要 Docker。

## 已实现接口（T1 / T2）

| 方法与路径 | 说明 |
|---|---|
| `GET /healthz` | 存活 + 数据库连通（异常返回 503） |
| `POST /api/session/bootstrap` | 确保访客 Cookie（`vsid`，HttpOnly / SameSite=Lax，库里只存 sha256） |
| `GET /api/projects` · `POST /api/projects` | 当前访客的项目列表 / 新建（body `{ idea, title? }`，标题缺省自动派生） |
| `GET /api/projects/:id` · `PATCH` · `DELETE` | 详情 / 改名（`{ title }`）/ 删除；归属校验失败一律 404 |

## 范围边界（T1 已完成；以下为尚未实现的后续任务）

- 已完成：T1 工程骨架与部署、T2 访客会话 + 7 张表（`visitors / projects / project_versions / project_messages / generation_runs / run_events / published_sites`）+ 项目 CRUD（API 与前端）。
- 未实现：模型调用与 prompt（T3）、服务端生成调度与 SSE（T4）、自动修复（T5）、工作台与预览沙箱（T6）、版本迭代（T7）、发布与导出（T8）、配额 / 限流 / 访问码（T9）、BYOK（T10）、部署上线与备份监控（T11）、**源码提交到 Git（T12）**。
- 不做 HTTPS（T11 上线时启用 Caddy 自动 HTTPS）、不做 CI/CD、K8s、Redis、多环境。

## 后续：源码提交到 Git（T12 预告：默认内置 Git MCP）

T1 已做的准备：API 运行镜像预装 `git`（`apps/api/Dockerfile`）、`.env.example` 预留 `GIT_ALLOWED_HOSTS` / `GIT_REPO_PREFIX` / `GIT_DEFAULT_VISIBILITY` 占位。
T12 将接入**平台默认自带的 Git MCP（`git_mcp`）**：用户在设置里只填「平台（GitHub）+ 账户 + Token」→ 测试连接；工作台点「提交到 Git」后，由 `git_mcp`（`git_whoami / git_ensure_repo / git_commit_files / git_push`）自动在账号下创建（默认私有，`atoms-<slug>`）或复用仓库，把 `index.html / styles.css / app.js / README.md` 作为一次 commit 推送（commit message 取 changelog）。Token 只存浏览器 `localStorage`，随单次请求头传入，服务端不落库、不写日志。
