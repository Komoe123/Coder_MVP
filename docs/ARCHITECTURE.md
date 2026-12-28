# coder（扣德儿）· 架构与技术文档

> 版本：**v0.9.2** · 应用版本号 `0.1.0` · 最后核对：2026-12-28
> 适用读者：接手维护 / 二次开发的工程师、部署运维负责人
> 配套文档：[`README.md`](../README.md)（快速开始）· [`docs/deploy.md`](deploy.md)（部署运维）· [`docs/adr-007-app-sandbox.md`](adr-007-app-sandbox.md)（沙箱架构决策）· [`docs/atoms-mvp-plan.md`](atoms-mvp-plan.md)（产品方案与 ADR 演进）

---

## 1. 项目定位

**coder（扣德儿）是一个 BYOK（Bring Your Own Key）的 AI 应用构建器。** 用户用自然语言描述一个想法，平台内的 AI 团队依次产出「产品方案 → 架构计划 → 七文件全栈应用 → 静态校验 → 真实容器启动探活」，最终交付一个**真正运行在独立 Docker 容器、独立宿主端口、独立 Postgres schema 里的全栈 Web 应用**，支持独立端口真实预览、后台 CMS 独立登录、对话迭代、版本回滚、一键发布与导出 ZIP。

### 1.1 核心链路

```
用户输入想法（首页）
  └─▶ 方案卡（Emma）          生成产品方案，停在 awaiting_confirm 等用户确认
        └─▶ 架构计划（Bob）    产出文件清单、路由契约、接口契约、DOM 契约
              └─▶ 七文件流式编码（Alex）
                    └─▶ 静态校验 + 最多 2 轮修复
                          └─▶ 真实启动沙箱探活 + 失败带容器日志回修（≤2 轮）
                                └─▶ 版本落库 → 工作台预览 / 后台登录 / 迭代 / 发布 / 导出
```

七文件固定契约见 `packages/shared/src/index.ts` 的 `APP_FILES`：

| 文件 | 角色 |
|---|---|
| `public/index.html` | 前台页面骨架 |
| `public/styles.css` | 样式 |
| `public/app.js` | 前台逻辑（调用同源 `/api/*`） |
| `public/admin.html` | 后台 CMS 页面 |
| `public/admin.js` | 后台逻辑（调 `/api/auth/login` 等） |
| `server.js` | Node.js + Express 应用入口（静态托管 + `/api/*` + 数据读写） |
| `db/schema.sql` | 该应用专属的 Postgres schema 定义 |

**运行栈是硬约束**：Node.js + Express + 原生 JS + PostgreSQL，迭代时即使模型想换 Python / 其他框架，也会被系统提示词与校验层拦下（见 `apps/api/src/engine/prompts.ts` 与 `git 提交 880efa0`）。

### 1.2 关键产品约束（已固化在代码中）

| 约束 | 实现方式 |
|---|---|
| **无平台登录** | 不设账号密码体系。首次 `/api/*` 请求由服务端签发匿名访客 Cookie `vsid`（HttpOnly / SameSite=Lax / 180 天），库里只存其 SHA-256（`visitors.token_hash`） |
| **纯 BYOK** | 平台不持有任何大模型 Key、不计费。用户必须在设置页填写 **Base URL + 模型名 + API Key** 才能生成 |
| **多份模型配置** | 浏览器 `localStorage`（`atoms.byok.v3`）保存多条配置，工作台顶部可随时切换 |
| **Base URL 不设白名单** | 任意公网 https 的 OpenAI 兼容接口均可配置；服务端仍做 https / 禁 IP / DNS 解析禁内网 / 禁重定向的 SSRF 防护 |
| **密钥不落地** | BYOK Key 仅存浏览器，随单次请求经请求头进服务端内存，不写库、不写文件、不进日志、不进 prompt / 导出包 / 发布快照 |
| **每应用独立沙箱** | 平台经 `/var/run/docker.sock` 为每个项目拉起 `atoms-app-runtime:latest` 容器（非 root 1000:1000、只读根、256MB / 0.5CPU / 128 pids、CapDrop ALL），独立宿主端口 `18100+`，独立 schema `app_<16位hex>` |
| **后台 CMS 独立登录** | 平台为每应用随机生成管理员口令 `ADMIN_PASSWORD` 与会话密钥 `SESSION_SECRET`，AES-256-GCM 封装存 `app_sandboxes`（不写源码 / 不进 prompt），容器启动时注入环境变量；生成物登录后下发 HttpOnly cookie `atoms_admin` |
| **原文引用不写死** | 无平台额度、无计费、无 Git 推送（v0.9.2 已下线） |
| **当前仅 HTTP** | 上线时用纯 HTTP（`http://<服务器IP>`）验证功能；拿到域名后按 `docs/deploy.md` §7 启用 Caddy 自动 HTTPS |

### 1.3 功能清单

- **生成主链路**：创建项目 → 方案卡（`awaiting_confirm` 等待确认）→ 架构计划 → 七文件流式编码 → 静态校验与最多 2 轮自动修复 → 真实启动沙箱探活（失败带容器日志回修 ≤2 轮）→ 版本落库。
- **工作台**：左侧 AI 团队阶段流实时增量；右侧「预览 / 代码 / 历史」三页签；预览为指向沙箱独立端口的 `iframe`；桌面 / 手机两种预览视口；显示后台入口 `/admin` 与管理员口令（可显示 / 复制）。
- **迭代与版本**：自然语言迭代生成新版本快照；历史列表可回滚（回滚生成新版本号，不删除旧版本）；每次成功生成 / 迭代后自动重建沙箱到最新版本。
- **发布与导出**：发布后 `/p/{slug}` 指向运行中的沙箱（在跑则 302 到独立端口，已空闲回收则返回休眠说明页）；取消发布回收容器；前端 JSZip 导出七文件 + 全栈 README。
- **运维**：`/healthz` 探活、每日备份、恢复演练脚本、cron 定时任务、健康检查脚本、沙箱空闲回收（`SANDBOX_IDLE_MINUTES`）与引擎自检。
- **准入与限流**：可选试用访问码 `TRIAL_ACCESS_CODE`；每 IP 每小时生成次数限制；同访客并发 1、全局并发 3。

### 1.4 明确不做（MVP 边界）

HTTPS（待域名）、**平台级**登录账号（生成物自带独立后台登录）、每应用独立数据库实例（当前为同实例多 schema）、平台额度与计费、多副本水平扩容（调度器为进程内单实例）、CI/CD、K8s、Redis、多环境、移动端专项优化。

> **v0.9.2 起明确不再做**：Git 推送（「提交到 Git」能力已整体下线，交付仅保留沙箱预览、发布 `/p/{slug}`、导出 ZIP）。

---

## 2. 系统架构

### 2.1 容器拓扑

平台由 3 个常驻容器组成（`docker-compose.yml`）：

| 服务 | 镜像 / 构建 | 对外 | 职责 |
|---|---|---|---|
| `caddy` | `apps/web/Dockerfile`（多阶段：构建前端 → `caddy:2-alpine`） | **唯一暴露端口** `8080`（线上 `80`） | 静态托管 / SPA fallback、反向代理 `/api/*`、`/healthz`、`/p/*` |
| `api` | `apps/api/Dockerfile`（多阶段：构建 → `node:22-alpine`，非 root） | 不映射宿主机端口 | Fastify API、生成引擎、沙箱编排、SSE |
| `postgres` | `postgres:16-alpine` | 仅 `127.0.0.1:5432` 供调试 | 平台业务表 + 每应用独立 schema `app_<16hex>` |

```
                     ┌───────────────────────────────────────────────┐
  浏览器              │            caddy 容器（平台唯一对外入口）        │
 ┌──────────────┐    │  :8080（本地）/ :80（线上）                    │
 │ React 19 SPA │───▶│  ├─ /healthz  → reverse_proxy api:3000        │
 │  （静态文件）  │    │  ├─ /api/*    → reverse_proxy（flush_interval -1，SSE 不缓冲）
 │              │    │  ├─ /p/*      → reverse_proxy api:3000        │
 │ localStorage │    │  └─ 其它       → /srv/web 静态资源 + SPA fallback│
 └──────────────┘    └──────────────┬────────────────────────────────┘
        │ SSE / fetch               │ 内部网络（api 不映射宿主机端口）
        ▼                           ▼
 ┌───────────────────────────────────────────────────────────────┐
 │                    api 容器（Fastify 5 / Node 22，非 root）      │
 │  server.ts → 加载 .env → zod 校验 → 建 PG 连接池                 │
 │            → RunService.recover() → 沙箱自检 / joinPlatformNetwork │
 │            → buildApp() → listen :3000；定时 idleCleanup        │
 │  ├─ 路由层 routes/*     （会话 / 项目 / 运行 / 版本 / 发布 / 设置 / 健康 / 沙箱）│
 │  ├─ 领域层 jobs/         （调度队列、状态机、事件日志、SSE 广播）     │
 │  ├─ 引擎层 engine/*     （spec/plan/七文件编码/iterate/repair）    │
 │  ├─ 适配层 lib/*        （BYOK 解析、限流、访问码、脱敏、dockerClient、│
 │  │                       sandbox、secretBox）                   │
 │  └─ 数据层 db/* + repos* （Drizzle ORM schema、迁移、仓储）        │
 └──────┬──────────────────┬───────────────────┬─────────────────┘
        │ pg 协议           │ docker.sock（编排） │ http 探活 / 转发
        ▼                  ▼                   ▼
 ┌────────────────┐  ┌──────────────────────────────────────────────┐
 │ postgres:16    │  │ 每应用沙箱容器 atoms-app-<id前16位>            │
 │ 卷 pgdata       │  │ 镜像 atoms-app-runtime:latest（node:20-alpine │
 │ 8 张业务表      │  │   + express@4 + pg@8，USER 1000:1000）        │
 │ + 每应用 schema │◀─┤ 只读根 / 只读 /app 挂载 / 独立宿主端口 18100+   │
 │ app_<16hex>    │  │ 网络 atoms-apps（普通 bridge，见 ADR-007 §8）   │
 └────────────────┘  │ env: PORT/DATABASE_URL/ADMIN_PASSWORD/…    │
                     └──────────────────┬───────────────────────────┘
                                        │ 公网直连（独立源）
                                        ▼
                      http://<宿主IP>:<端口>/  (前台)  ·  /admin (后台 CMS)
                      /api/health · /api/auth/login · /api/data/:collection
```

> api 容器启动时通过 `joinPlatformNetwork()` 把自身（`os.hostname()`）与 `postgres`（别名 `SANDBOX_DB_HOST`）接入 `atoms-apps` 网络：前者用于按容器名探活应用，后者让应用容器能连上数据库。

### 2.2 技术栈

| 层 | 技术 | 说明 |
|---|---|---|
| 包管理 / 工作区 | pnpm workspace（`apps/*`、`packages/*`） | Node ≥ 22，`packageManager: pnpm@12.31.0` |
| 前端 | React 19、Vite、TypeScript、Tailwind CSS 4、React Router、JSZip | 构建产物 `apps/web/dist`，由 Caddy 镜像托管 |
| 后端 | Fastify 5、`@fastify/cookie`、zod、Drizzle ORM、`pg` | ESM，TypeScript 编译到 `dist/` |
| 数据库 | PostgreSQL 16（`postgres:16-alpine`） | 迁移由 `drizzle-orm` migrator 执行；另为每个应用建独立 schema |
| 反向代理 | Caddy 2（`caddy:2-alpine`） | 关闭 `admin` 与 `auto_https`，纯 HTTP |
| 测试 | Vitest | 7 个测试文件、60 个用例（含 `MockProvider` 跑通流水线、Docker 沙箱编排、Git 下线回归） |
| 生成物运行时 | `apps/app-runtime/Dockerfile` | `node:20-alpine` + 全局 `express@4`、`pg@8`，`USER 1000:1000`，`EXPOSE 3000` |
| 沙箱编排 | Docker Engine API（`/var/run/docker.sock`） | api 容器挂载 socket 并 `group_add` 宿主 docker gid |

### 2.3 代码结构

```
.
├─ apps/
│  ├─ api/                          # Fastify 后端
│  │  ├─ Dockerfile                 # 多阶段：build → runtime（USER node）
│  │  ├─ docker-entrypoint.sh       # 先 node dist/db/migrate.js，再 exec node dist/server.js
│  │  ├─ drizzle/                   # 7 条迁移 SQL + meta/_journal.json（0006 删除 git_pushes）
│  │  ├─ src/
│  │  │  ├─ server.ts               # 入口：配置、DB、恢复、沙箱自检、监听、优雅关闭
│  │  │  ├─ app.ts                  # buildApp、日志脱敏、访客钩子、错误处理、路由注册
│  │  │  ├─ routes/                 # health / session / projects / runs / versions / publish / settings / sandbox
│  │  │  ├─ jobs/runService.ts      # 调度队列、状态机、事件日志、SSE 广播、沙箱回修
│  │  │  ├─ engine/                 # pipeline / prompts / validators / mockProvider / openaiProvider / types
│  │  │  ├─ lib/                    # config / sandbox / dockerClient / secretBox / modelResolver / access / rateLimit / publishHtml / session
│  │  │  └─ db/                     # schema.ts / client.ts / migrate.ts / repos
│  │  └─ test/                      # vitest 7 文件 60 用例
│  ├─ web/                          # React SPA（5 个页面）
│  │  ├─ Dockerfile                 # 多阶段：构建 web → caddy 镜像
│  │  └─ src/
│  │     ├─ app/pages/              # Home / Projects / Workspace / Settings / Published
│  │     └─ lib/                    # api.ts / settings.ts / preview.ts
│  └─ app-runtime/Dockerfile        # 生成物运行时镜像 atoms-app-runtime:latest
├─ packages/shared/                 # 错误码、APP_FILES、API 路径、DTO、事件类型
├─ scripts/                         # smoke / backup-db / restore-db / healthcheck / install-ops
├─ docs/                            # 架构 / 部署 / 方案 / ADR
├─ docker-compose.yml               # caddy / api（挂 docker.sock）/ postgres
├─ Caddyfile                        # 反向代理与安全响应头
└─ .env.example                     # 环境变量示例
```

### 2.4 模块依赖方向

```
routes/*  ──▶  jobs/runService.ts  ──▶  engine/*  ──▶  (外部模型接口)
   │                │
   ▼                ▼
lib/*（config / sandbox / dockerClient / secretBox / modelResolver …）
   │
   ▼
db/* + repos  ──▶  @atoms/shared（纯类型与常量，无运行时依赖）
```

- `packages/shared` 不依赖任何其它包，只导出常量与类型，前端、后端共用。
- `engine/*` 不直接碰数据库，纯函数式地「输入 → 产出」；持久化由 `runService` 负责。
- `routes/*` 不直接调 Docker，一律经 `lib/sandbox.ts`。
- 全局错误有统一出口：`lib/errors.ts` 的 `HttpError` → `app.ts` 统一序列化为 `{ code, message }`。

---

## 3. 后端设计

### 3.1 启动与关闭

1. 加载 `.env` → `loadConfig()` 用 zod 校验全部环境变量，缺失或用错格式立即抛 `ConfigError`（**fail-fast，且不打印变量值**）。
2. `createDb()`：`pg.Pool`（`DATABASE_POOL_MAX`、`DATABASE_CONNECT_TIMEOUT_MS`），注册 `pool.on('error')` 防空闲连接错误击穿进程。
3. `new RunService(...)` → `buildApp(...)` 注册路由。
4. `runService.recover()`：把上次进程遗留的 `queued / running / awaiting_confirm` 标记为 `failed`（`errorCode='INTERNAL'`）；把卡在 `building` 的项目修正为 `ready`（有版本）或 `failed`（无版本）。**不做跨进程续跑**。
5. **沙箱自检**（仅 `SANDBOX_ENABLED=true`）：`enginePing()` 探测 Docker socket；`joinPlatformNetwork()` 确保沙箱网络存在并接入 api 自身与 postgres；失败仅告警不阻断启动。启动 `setInterval` 定时调用 `sandbox.idleCleanup()`（回收空闲超过 `SANDBOX_IDLE_MINUTES` 的容器，只停不删数据）。
6. `app.listen({ port, host })`。

关闭（`SIGTERM` / `SIGINT`）：防重入标志 → 10s 强制退出定时器（`unref`）→ `app.close()` → `db.close()` → `exit(0)`；超时打印「优雅关闭超时（10s）」并 `exit(1)`。

### 3.2 应用组装（`app.ts`）

`buildApp({ config, checkDb, repos, runService?, logger? })` 依次完成：

1. **Fastify 实例**：`trustProxy: true`（Caddy 下正确取 `request.ip`）；pino 日志 `redact` 脱敏（见 §8.4）；测试可 `logger: false`。
2. **`onRequest` 钩子 A**：把 `request.id` 回写响应头 `x-request-id`。
3. **`@fastify/cookie` 注册**，`decorateRequest('visitorId', null)`。
4. **`onRequest` 钩子 B（访客会话）**：仅对 `/api/*` 生效——读 `vsid` Cookie → SHA-256 查 `visitors`；未命中则生成 32 字节随机令牌、写库、`Set-Cookie`（`httpOnly`、`sameSite=lax`、`path=/`、`maxAge=180 天`、`secure` 仅当 `APP_BASE_URL` 为 https）。结果挂 `request.visitorId`。**不校验签名、不写 session 表**，Cookie 是纯承载令牌。
5. **统一错误处理**：
   - `HttpError` → `{ code, message }` + 对应状态码，`warn` 日志（只记 `code/statusCode` 与 message）。
   - 其它异常 → 4xx 返回 `{ code: NOT_FOUND | VALIDATION_FAILED, message }`；否则 500 `{ code: 'INTERNAL', message: '服务内部错误，请稍后重试' }`（原始错误只进 `error` 日志，不回显给客户端）。
   - `setNotFoundHandler` → 404 `{ code: 'NOT_FOUND', message: '资源不存在' }`。
6. **路由注册**：`health`、`session`、`projects` 始终注册；`runs / versions / publish / settings / sandbox` 仅在传入 `runService` 时注册（纯单测可不传）。

### 3.3 接口总览

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/healthz` | 健康检查（DB 探活） |
| POST | `/api/session/bootstrap` | 会话引导（`accessRequired`、`byokRequired`） |
| POST | `/api/access-code` | 校验试用访问码（限流 10 次 / 10 分钟 / IP） |
| GET / POST | `/api/projects` | 项目列表 / 创建（`idea` ≥ 4 字，不设上限） |
| GET / PATCH / DELETE | `/api/projects/:id` | 项目详情 / 改名 / 删除（级联回收沙箱、目录、schema） |
| POST | `/api/projects/:id/spec` | 发起方案生成（`precheckRun` → `createSpecRun`） |
| POST | `/api/runs/:id/confirm` | 确认方案卡，继续架构与编码 |
| POST | `/api/runs/:id/cancel` | 取消运行 |
| POST | `/api/projects/:id/iterate` | 迭代指令（需已有版本） |
| GET | `/api/runs/:id` | 运行状态 |
| GET | `/api/projects/:id/runs/latest` | 最近一次运行 |
| GET | `/api/runs/:id/events` | SSE 事件流（支持 `after_seq` / `Last-Event-ID`） |
| GET | `/api/projects/:id/versions` | 版本列表 |
| GET | `/api/projects/:id/versions/current` | 当前版本 |
| POST | `/api/projects/:id/rollback` | 回滚到指定版本（生成新版本号） |
| POST / DELETE | `/api/projects/:id/publish` | 发布 / 取消发布 |
| GET | `/p/:slug` | 公开访问（302 到沙箱或休眠说明页） |
| POST | `/api/settings/byok/test` | BYOK 连通性测试（限流 20 次 / 10 分钟 / IP） |
| GET | `/api/projects/:id/sandbox` | 沙箱状态 + 预览地址 + 管理员口令 |
| POST | `/api/projects/:id/sandbox/start` / `stop` | 启停沙箱 |

**归属校验**：所有带 `:id` 的接口先按 `visitor_id` 过滤，越权与不存在统一返回 404（不泄露资源是否存在）。

### 3.4 访问前置校验 `precheckRun`

生成 / 迭代前统一校验（顺序固定）：

1. 访问码（若配置 `TRIAL_ACCESS_CODE`）→ 未通过 403 `ACCESS_CODE_REQUIRED`。
2. 限流：同访客并发 1、全局并发 `MAX_CONCURRENT_RUNS`、每 IP 每小时 `IP_HOURLY_RATE_LIMIT` → 429 `RATE_LIMITED` / 409 `RUN_IN_PROGRESS`。
3. 模型头解析：`X-Byok-Base-Url` / `X-Byok-Model` / `X-Byok-Key` 缺任一 → 400 `API_KEY_REQUIRED`。
4. Base URL 校验（见 §7.2）→ 失败 400 `BASE_URL_NOT_ALLOWED`。
5. 通过后创建 run（`status=queued`）并入队。

### 3.5 SSE 事件流

- 路由 `GET /api/runs/:id/events` 注册 `text/event-stream` 响应（`flush_interval -1` 保证不缓冲）。
- 建连时先回放历史事件（`seq > after_seq`），再接实时广播。
- 事件模型见 `packages/shared` 的 `BuildEvent`（`run_status` / `stage` / `token` / `file_open` / `file_delta` / `file_done` / `validating` / `sandbox` / `version` / `failed` 等）。
- `run_events.seq`：进程内 `Map<runId, seq>` 缓存，未命中时从 DB `max(seq)+1` 续起；写入经 Promise 链串行化，避免乱序。
- 客户端断线可用 `after_seq` / `Last-Event-ID` 续看（服务端已实现，未做自动化重连测试）。

---

## 4. 数据模型

### 4.1 表清单（8 张业务表 + 每应用 schema）

业务表均为 `uuid` 主键（`gen_random_uuid()`），时间统一 `timestamptz`（UTC），按 `visitor_id` 归属。除平台表外，每个生成应用在**同一个数据库实例**内拥有独立 schema `app_<项目id去连字符前16位>`，其内表结构由该应用 `db/schema.sql` 声明。

| 表 | 用途 | 关键列 | 索引 / 约束 |
|---|---|---|---|
| `visitors` | 匿名访客会话 | `id`, `token_hash`(unique), `created_at`, `last_seen_at` | `token_hash` 唯一；**不存明文令牌** |
| `projects` | 项目 | `visitor_id`→visitors(cascade), `title`, `idea`, `status`(draft/building/ready/failed), `current_version`, `slug`(unique), `published_version`, `published_at`, `created_at`, `updated_at` | `projects_visitor_updated_idx(visitor_id, updated_at)` |
| `project_versions` | 版本快照（不可变） | `project_id`→projects(cascade), `version_no`, `files`(jsonb: 路径→内容), `spec`(jsonb), `plan`(jsonb), `change_summary`, `created_by`(initial/iterate/rollback), `token_usage`(jsonb), `created_at` | 唯一索引 `(project_id, version_no)` |
| `project_messages` | 预留的对话消息表 | `project_id`, `role`, `stage`, `content`, `meta` | 当前代码未写入 / 读取，保留用于后续 M1 |
| `generation_runs` | 一次生成 / 迭代运行 | `project_id`, `visitor_id`, `kind`(initial/iterate), `status`, `key_source`, `provider`, `model`, `prompt_tokens`, `completion_tokens`, `duration_ms`, `error_code`, `spec`, `plan`, `instruction`, 时间列 | `(visitor_id, created_at)`、`(project_id, created_at)`、`(status, created_at)` 等 |
| `run_events` | 运行事件日志（SSE 回放） | `run_id`→generation_runs(cascade), `seq`, `type`, `payload`(jsonb), `created_at` | 主键 `(run_id, seq)` |
| `published_sites` | 发布快照（与版本解耦） | `slug`(PK), `project_id`, `visitor_id`, `version_no`, `title`, `files`(jsonb), `published_at` | 重新发布覆盖本行，取消发布删除本行 |
| `app_sandboxes` | 每应用沙箱记录 | `project_id`(PK,FK→projects cascade), `visitor_id`, `container_name`, `port`(unique), `schema_name`, `status`(none/stopped/starting/running/error), `version_no`, `admin_password_enc`, `session_secret_enc`, `last_error`, `last_access_at`, 时间列 | `app_sandboxes_port_uq(port)`、`app_sandboxes_status_idx(status)`；**管理员口令与会话密钥仅存 AES-256-GCM 密文** |

> `git_pushes` 表已在 v0.9.2 由迁移 `0006_thick_harpoon.sql` 删除（`DROP TABLE ... CASCADE`）。

### 4.2 关系图

```
visitors 1──n projects 1──n project_versions
                  │
                  ├──1──n generation_runs 1──n run_events
                  ├──1──n project_messages（预留，当前未用）
                  ├──0..1 published_sites（slug 唯一，随项目删除级联）
                  └──0..1 app_sandboxes（project_id 为主键，随项目删除级联）
```

所有外键 `ON DELETE CASCADE`：删除项目会级联清理版本、运行、事件、发布快照、沙箱记录（路由层还会额外回收容器、删源码目录、drop 应用 schema）。

### 4.3 迁移体系

`apps/api/drizzle/`，由 `drizzle-orm/node-postgres/migrator` 按 `meta/_journal.json` 顺序执行：

| # | 文件 | 内容 |
|---|---|---|
| 0000 | `0000_next_riptide.sql` | 初始化：`t1_bootstrap` 占位表 |
| 0001 | `0001_striped_wraith.sql` | 创建 7 张业务表 + 索引 + 外键，删除 `t1_bootstrap` |
| 0002 | `0002_drop_t1_bootstrap.sql` | 手工补充：确保 `t1_bootstrap` 被删除 |
| 0003 | `0003_jittery_mach_iv.sql` | 新建 `git_pushes`（已由 0006 删除）；`generation_runs` 增加 `spec / plan / instruction` |
| 0004 | `0004_perfect_darkstar.sql` | `generation_runs.key_source` 默认值改为 `'byok'` |
| 0005 | `0005_sad_gorilla_man.sql` | 新建 `app_sandboxes` 表与索引（沙箱） |
| 0006 | `0006_thick_harpoon.sql` | `DROP TABLE "git_pushes" CASCADE`（取消 Git 推送） |

迁移在每次 `api` 容器启动时自动执行（幂等）；线上 `drizzle.__drizzle_migrations` 中 **7 条均已应用**。

### 4.4 数据一致性要点

- 版本落库、`projects.current_version` 更新、`generation_runs` 终态更新三者在**同一事务**中完成。
- `run_events.seq` 单 run 内自增且串行写入，保证 SSE 回放顺序。
- `runService.recover()` 只做状态清理，不删数据；`awaiting_confirm` 的 run 因内存中的 BYOK 模型已丢失，启动后会被标记失败，用户需重新生成方案。
- 发布与沙箱状态解耦：`published_sites` 记录发布版本，`app_sandboxes` 记录运行实例；`/p/:slug` 访问时按需 `ensurePublishedLive` 对齐版本。

---

## 5. 生成引擎与运行服务

### 5.1 运行状态机

```
queued ──▶ running ──▶ succeeded
   │           │
   │           ├──▶ failed（校验不可修复 / 探活失败 / 模型错误 / 取消）
   │           └──▶ awaiting_confirm ──confirm──▶ queued（回到队列继续）
   └──cancel──▶ cancelled
```

- `awaiting_confirm` 只出现在 `kind=initial` 的方案卡阶段；确认后状态改回 `queued` 重新入队。
- 调度为**进程内单实例**：并发槽（同访客 1 / 全局 `MAX_CONCURRENT_RUNS`）、队列、SSE 订阅、模型映射都在内存中。

### 5.2 执行流程 `execute(runId)`

1. 项目置 `building`，写 `run_status` 事件。
2. 读取 BYOK 模型（内存中，由 `precheckRun` 时解析并暂存）。
3. 阶段执行（`engine/pipeline.ts`）：spec → plan → 七文件流式编码 → 静态校验（最多 2 轮修复）→ 沙箱启动探活（失败带容器日志回修 ≤2 轮）。
4. 成功：版本落库（事务）+ 更新 `current_version` + 重建 / 启动沙箱到最新版本 + 写终态事件。
5. 失败：写失败事件与 `error_code`，恢复项目到可操作状态。
6. 任何阶段 `abort` 都能取消（`POST /api/runs/:id/cancel`）。

### 5.3 引擎阶段（`engine/pipeline.ts`）

| 阶段 | 产出 | 说明 |
|---|---|---|
| `spec`（Emma） | 方案卡 | 停在 `awaiting_confirm`，等用户点确认 |
| `plan`（Bob） | `BuildPlan` | 文件角色、路由模式、状态形状、DOM 契约、交互清单、**服务端接口契约** |
| 七文件编码（Alex） | `APP_FILES` 内容 | 逐文件流式输出，SSE 实时推送 `file_delta` |
| 静态校验 | 问题列表 | 规则见 `validators.ts`：缺文件、JS 语法、CSS 花括号、后台与 server 规则、前台写 `/api/data` 只看同一次调用（避免误报） |
| 试运行探活 | 容器日志 | 启动沙箱，探活失败带日志回修 ≤2 轮 |

**流式容错**：单文件流式中断自动重试一次；DNS 瞬时失败重试后再判定；`finish_reason=length` 识别为截断并做一次精简重试；输出不传 `max_tokens`、输入不设字数上限（v0.9.1）。

### 5.4 模型客户端（`engine/openaiProvider.ts`）

- 走 OpenAI 兼容 `POST {baseUrl}/chat/completions`，支持流式。
- 兼容性兜底：`response_format` 不支持时降级、`stream_options` 被忽略时降级；401 / 400 错误映射到 `PROVIDER_AUTH_FAILED` / `MODEL_OUTPUT_INVALID` 等错误码。
- `MockProvider`（`engine/mockProvider.ts`）在单测中跑通完整流水线与七文件校验，不访问外网。

### 5.5 每应用运行时沙箱（`lib/sandbox.ts` + `lib/dockerClient.ts`）

- **容器**：`atoms-app-<项目id前16位>`，镜像 `SANDBOX_IMAGE`（默认 `atoms-app-runtime:latest`）。
- **安全规格**：`User 1000:1000`、`ReadonlyRootfs`、只读 bind `/app`、内存 `256MB`、`NanoCpus 0.5`、`PidsLimit 128`、`CapDrop ALL`、`no-new-privileges`。
- **网络**：`SANDBOX_NETWORK`（默认 `atoms-apps`，普通 bridge；`internal=true` 不支持端口发布，故默认 false）。
- **端口**：从 `SANDBOX_PORT_BASE`（18100）递增分配，`app_sandboxes.port` 唯一约束。
- **源码目录**：宿主 `SANDBOX_HOST_PATH`（`/opt/atoms-sandbox`）下的项目子目录，属主 `1000:1000`。
- **数据**：创建 schema `app_<16hex>`，执行应用 `db/schema.sql`（带 SQL 注入校验，拒绝 `DROP / TRUNCATE` 等危险语句）；容器 `DATABASE_URL` 带 `search_path`，数据库主机名取 `SANDBOX_DB_HOST`。
- **密钥注入**：`ADMIN_PASSWORD`、`SESSION_SECRET` 由平台随机生成，AES-256-GCM 加密存 `app_sandboxes`，容器启动时注入环境变量（不写源码、不进 prompt）。
- **探活**：`SANDBOX_INTERNAL_PROBE=true` 时在沙箱网络内按容器名访问 `/api/health`；否则走宿主端口。
- **生命周期**：`startWithFiles` 写文件 → 建 schema → 启容器 → 探活；失败回退 `error` 状态并保留日志；`stop` 只停不删；`remove` 清理容器 + 目录 + schema；`idleCleanup` 按 `SANDBOX_IDLE_MINUTES` 回收空闲容器。

> 设计决策与取舍详见 [`docs/adr-007-app-sandbox.md`](adr-007-app-sandbox.md)。

---

## 6. BYOK 模型接入与 SSRF 防护

### 6.1 请求头协议

前端在每次生成 / 迭代 / 测试请求上附带：

| 头 | 含义 |
|---|---|
| `X-Byok-Base-Url` | OpenAI 兼容接口根地址（如 `https://api.deepseek.com/v1`） |
| `X-Byok-Model` | 模型名（如 `deepseek-chat`） |
| `X-Byok-Key` | 用户 API Key（仅经服务端内存转发，不落库） |

### 6.2 Base URL 校验链（`lib/modelResolver.ts`）

1. 必须 `https://`（本地调试可例外，视配置）。
2. 主机不得是裸 IP。
3. DNS 解析结果不得命中私网 / 回环 / 链路本地 / 保留网段。
4. 禁止重定向（避免绕过校验）。
5. 不设域名白名单（v0.9 起移除 `BYOK_ALLOWED_HOSTS`）。

### 6.3 前端配置存储（`apps/web/src/lib/settings.ts`）

- `localStorage` 键 `atoms.byok.v3`：多份配置（显示名 / 模型 / Base URL / Key），当前选中项。
- 旧键 `atoms.byok.v2 / v1` 自动迁移；已下线的 `atoms.git.v1` 在页面加载时自动清理。
- 前端预校验只做格式提示，真正校验以服务端为准。

---

## 7. Git 推送（已下线）

v0.9.2 起，平台**不再提供「提交到 Git」能力**，相关实现已整体移除：

- 删除 `apps/api/src/routes/git.ts`（`POST /api/projects/:id/git/push`）、`apps/api/src/mcp/git/`（内置 `git_mcp`）。
- 删除 `POST /api/settings/git/test`、`GIT_ALLOWED_HOSTS / GIT_REPO_PREFIX / GIT_DEFAULT_VISIBILITY / GIT_COMMIT_AUTHOR` 配置项（旧 `.env` 里残留的 `GIT_*` 变量会被 zod 忽略，不影响启动）。
- 删除 `git_pushes` 表与 `GIT_*` 错误码；迁移 `0006_thick_harpoon.sql` 执行 `DROP TABLE "git_pushes" CASCADE`。
- 运行镜像不再安装 `git`；前端移除设置页 Git 卡片、工作台提交按钮与「自动提交」开关，并清理 `atoms.git.v1`。
- 回归测试：`apps/api/test/projects.test.ts` 断言旧接口 404、`ERROR_CODES` 不含 `GIT_*`。

---

## 8. 前端设计

### 8.1 路由与页面

| 路径 | 页面 | 说明 |
|---|---|---|
| `/` | `Home.tsx` | 想法输入 + 创建项目，引导到工作台 |
| `/projects` | `Projects.tsx` | 项目列表、删除、进入工作台 |
| `/projects/:id` | `Workspace.tsx` | 阶段流、预览 / 代码 / 历史、迭代、发布、导出 |
| `/settings` | `Settings.tsx` | BYOK 多配置管理（增删改查、设为当前、测试连接） |
| `/p/:slug`（后端直出） | `Published.tsx` | 发布页信息 |

### 8.2 工作台交互细节

- 左侧：阶段流（方案 / 架构 / 编码 / 审查 / 迭代），逐 token 增量渲染。
- 右侧：三页签——预览（沙箱独立端口 `iframe` + 桌面 / 手机视口）、代码（文件树 + 高亮）、历史（版本列表 + 回滚）。
- 预览旁显示后台入口 `/admin` 与管理员口令（可显示 / 复制）。
- 发布：一键发布得到 `/p/{slug}` 链接，可取消发布；导出：JSZip 打包七文件 + README。

### 8.3 API 封装（`apps/web/src/lib/api.ts`）

- 统一 `request()`：自动带 `credentials: 'include'`、解析 `{ code, message }` 错误、204 无响应体特判。
- SSE：`fetch` + `ReadableStream` 手写解析（支持 `Last-Event-ID` 语义的 `after_seq`）。
- 旧版 Git 相关 API 封装（`gitTest / gitPush / getGitConfig / saveGitConfig / buildGitHeaders`）已删除，并新增 `clearLegacyGitConfig()`。

### 8.4 日志脱敏（`app.ts`）

pino `redact` 覆盖：请求头 `x-byok-key`、`cookie`、`set-cookie`、`authorization` 等；只记主机名不记 Key。最终以 `test/health.test.ts` 的脱敏配置断言兜底。

---

## 9. 安全设计

### 9.1 信任模型与边界

- **前端不可信**：所有校验在服务端重做（归属、输入、Base URL、并发、限流）。
- **BYOK Key 永不落地**：不写库、不写文件、不进日志 / prompt / 导出包 / 发布快照。
- **生成物隔离**：每应用独立容器（非 root、只读根、CapDrop ALL、资源上限）+ 独立 schema；应用间不能互相访问数据。
- **管理员口令加密存储**：AES-256-GCM，密钥来自 `SESSION_SECRET` 派生（`lib/secretBox.ts`）。

### 9.2 威胁与对策

| 威胁 | 对策 |
|---|---|
| 越权访问他人项目 | 所有查询按 `visitor_id` 过滤，越权统一 404 |
| SSRF（借 BYOK Base URL 打内网） | https / 禁 IP / DNS 解析禁内网 / 禁重定向 |
| 提示词注入 / 模型改栈 | 系统提示词固定栈 + 校验层拦截（含 880efa0 修复） |
| 生成物 SQL 注入 | 沙箱建 schema 前校验 `db/schema.sql`，拒绝 `DROP / TRUNCATE` 等 |
| 生成物越权访问平台数据 | 独立 schema + 独立 `DATABASE_URL`（仅授权本 schema） |
| 密钥泄漏到日志 | pino redact + 错误统一包装不回显原始错误 |
| 滥用（刷接口） | 访问码（可选）+ 每 IP 限流 + 并发槽 |
| 容器逃逸面 | 非 root、只读根、CapDrop ALL、`no-new-privileges`、资源上限 |

### 9.3 当前安全局限（须如实告知使用方）

1. **纯 HTTP**：Key 在传输层明文，拿到域名后必须按手册启用 HTTPS。
2. **沙箱可出网**：生成物容器默认能访问外网，未做 egress 限制。
3. **单实例内存态**：限流、队列在进程内存，重启即清空。
4. **无管理员后台**：平台自身没有运营后台。

---

## 10. 配置项参考

必填项缺失或格式错误会在启动时 fail-fast（`apps/api/src/lib/config.ts`）。完整模板见 `.env.example`。

### 10.1 基础

| 变量 | 默认 | 说明 |
|---|---|---|
| `NODE_ENV` | `development` | `development / test / production` |
| `PORT` | `3000` | api 监听端口 |
| `HOST` | `0.0.0.0` | api 监听地址 |
| `APP_BASE_URL` | **必填** | 平台对外地址（`http(s)://...`） |
| `DATABASE_URL` | **必填** | Postgres 连接串 |
| `DATABASE_POOL_MAX` | `10` | 连接池上限 |
| `DATABASE_CONNECT_TIMEOUT_MS` | `5000` | 连接超时 |
| `SESSION_SECRET` | **必填** | ≥ 32 字符；用于访问码 HMAC、密钥封装等 |
| `LOG_LEVEL` | `info` | pino 日志级别 |

### 10.2 生成与限流

| 变量 | 默认 | 说明 |
|---|---|---|
| `MAX_CONCURRENT_RUNS` | `3` | 全局并发运行上限 |
| `IP_HOURLY_RATE_LIMIT` | `30` | 每 IP 每小时生成次数 |
| `TRIAL_ACCESS_CODE` | 空（不启用） | 可选试用访问码 |

### 10.3 沙箱

| 变量 | 默认 | 说明 |
|---|---|---|
| `SANDBOX_ENABLED` | `true` | 关闭后退化为仅静态校验、不起容器 |
| `DOCKER_SOCKET_PATH` | `/var/run/docker.sock` | Docker socket 路径 |
| `SANDBOX_IMAGE` | `atoms-app-runtime:latest` | 生成物运行时镜像 |
| `SANDBOX_PORT_BASE` | `18100` | 宿主端口起始值 |
| `SANDBOX_MAX_APPS` | `8` | 沙箱容器上限 |
| `SANDBOX_IDLE_MINUTES` | `10` | 空闲回收阈值（分钟） |
| `SANDBOX_MEMORY_MB` | `256` | 单容器内存上限 |
| `SANDBOX_CPUS` | `0.5` | 单容器 CPU 上限 |
| `SANDBOX_NETWORK` | `atoms-apps` | 沙箱网络名 |
| `SANDBOX_NETWORK_INTERNAL` | `false` | 须为 false（internal 网络不支持端口发布） |
| `SANDBOX_INTERNAL_PROBE` | `true` | 容器网络内按容器名探活 |
| `SANDBOX_HOST_PATH` | `/opt/atoms-sandbox` | 宿主应用源码目录（需与容器同路径挂载） |
| `SANDBOX_DB_HOST` | `postgres` | 沙箱网络内数据库别名 |

> `GIT_*` 与 `BYOK_ALLOWED_HOSTS` 已移除；旧 `.env` 中残留会被忽略。

---

## 11. 错误码

| 错误码 | 典型 HTTP | 含义 |
|---|---|---|
| `ACCESS_CODE_REQUIRED` | 403 | 需要 / 未通过试用访问码 |
| `API_KEY_REQUIRED` | 400 / 409 | 缺少 BYOK 模型头，或内存中模型已丢失 |
| `BASE_URL_NOT_ALLOWED` | 400 | Base URL 未通过 SSRF 校验 |
| `RUN_IN_PROGRESS` | 409 | 同一访客已有运行中任务 |
| `RATE_LIMITED` | 429 | 触发限流或并发上限 |
| `PROVIDER_AUTH_FAILED` | 400 | 模型服务鉴权失败（Key 错误） |
| `PROVIDER_RATE_LIMITED` | 400 | 模型服务限流 |
| `PROVIDER_BALANCE_EXHAUSTED` | 400 | 模型服务余额不足 |
| `PROVIDER_UNREACHABLE` | 502 | 模型服务不可达 |
| `MODEL_OUTPUT_INVALID` | 400 | 模型输出不合法 / 校验不可修复 |
| `VALIDATION_FAILED` | 400 | 请求参数不合法 |
| `BUILD_CANCELLED` | — | 运行被用户取消 |
| `PUBLISH_SLUG_CONFLICT` | 409 | 发布 slug 冲突（重试 5 次后） |
| `NOT_FOUND` | 404 | 资源不存在 / 越权 |
| `INTERNAL` | 500 | 服务内部错误 |

---

## 12. 测试与质量验证

### 12.1 自动化单测（`pnpm test`，7 文件 60 用例全通过）

| 文件 | 用例数 | 覆盖内容 |
|---|---|---|
| `test/config.test.ts` | 9 | 必填校验、旧变量被忽略、fail-fast |
| `test/byokBaseUrl.test.ts` | 8 | https、IP、查询串、凭据、任意公网域名、私网判定、DNS 解析与抖动重试 |
| `test/engine.test.ts` | 13 | `MockProvider` 跑通 spec→plan→七文件→校验→迭代；校验规则；截断重试；不传 `max_tokens`；Provider 降级；发布 HTML 与 CSP；模型头解析 |
| `test/health.test.ts` | 6 | `/healthz` 200/503、404 契约、错误处理、日志脱敏配置 |
| `test/projects.test.ts` | 14 | bootstrap 形状、访客 Cookie、项目 CRUD、越权 404、输入校验、访问码流程、**Git 下线回归** |
| `test/sandbox.test.ts` | 4 | 容器创建参数、启停状态机、日志 demux、密钥加解密、容器 / schema 名派生 |
| `test/sandboxService.test.ts` | 6 | 端口分配、`startWithFiles` 全流程、失败回退、SQL 注入校验、清理 |

测试替身：`test/testConfig.ts`、`InMemoryVisitorsRepo`、`InMemoryProjectsRepo`；单测不依赖 Postgres（`buildApp` 可不传 `runService`）。

### 12.2 线上 e2e（14 项全 PASS）

对线上 `http://<服务器IP>` 执行：`/healthz` 200 且 db up；bootstrap 返回 `byokRequired:true` 且不含 `byokProviders / quota / modelModes / byokAllowedHosts`；创建项目 201；缺模型头 / 缺 Base URL / 缺模型名 / 缺 Key → 400 `API_KEY_REQUIRED`；http Base URL / IP Base URL → 400 `BASE_URL_NOT_ALLOWED`；`/iterate` 缺头 → 400；`/byok/test` 假 Key → 非 500 且返回可读 code；删除项目 204。

### 12.3 已完成的运行验证

- `pnpm typecheck`、`pnpm build`、`pnpm test`（60/60）通过。
- 线上三容器 healthy；`api` 以 uid 1000 运行；启动迁移自动执行（7 条）且重启不报错；数据留存。
- 沙箱线上验证：安全组放行 `18100–20000`；`atoms-app-runtime:latest` 构建成功；公网 `GET http://<服务器IP>:18100/` 200，`/api/health` 200，`/admin` 200；未登录写接口 401，登录后 201；`/p/<slug>` 302 到独立端口。
- **v0.9.2 下线验证**：`git_pushes` 表已删（线上 8 张业务表）、镜像内无 `git`、旧 Git 接口 404、前端 bundle 无 Git 字样、`e2e-byok` 14/14。
- 运维实跑：`install-ops.sh` 写入 `/etc/cron.d/atoms-ops`；手动备份、恢复演练、`healthcheck.sh` exit 0、日志无 Key 明文。

### 12.4 尚未验证 / 测试盲区

1. **真实模型端到端**：需用户在浏览器填真实 API Key 走完完整链路；单元测试用 `MockProvider` 覆盖流水线逻辑，真实服务商流式差异仅在 `openaiProvider` 层做了兼容处理。
2. **真实模型生成的全栈七文件通过真启动校验**：不同模型写出的 `server.js` / `db/schema.sql` 质量差异需真实 Key 验证回修闭环。
3. **SSE 断线续看**：`after_seq` / `Last-Event-ID` 有实现，未做浏览器断网重连的自动化测试。
4. **移动端 / 交叉浏览器**：未系统测试。
5. **沙箱出网防护**：未做 egress 限制与验证。

---

## 13. 运维摘要

完整手册见 [`docs/deploy.md`](deploy.md)。

### 13.1 服务器现状

- 地址：`<服务器IP>`（当前纯 HTTP 80）；部署目录 `/opt/atoms-mvp`（由 `git archive` 包解压，`docker compose up -d --build` 启动）。
- `.env`：BYOK-only + 沙箱段（`SANDBOX_ENABLED=true`、`SANDBOX_NETWORK=atoms-apps`、`SANDBOX_HOST_PATH=/opt/atoms-sandbox`、`SANDBOX_DB_HOST=postgres`、`DOCKER_SOCKET_GID=<socket gid>`）。
- 沙箱运行时：`atoms-app-runtime:latest` 已构建；`/opt/atoms-sandbox` 属主 `1000:1000`；安全组放行 `18100–20000`。
- 备份目录 `/opt/atoms-backups`；cron 文件 `/etc/cron.d/atoms-ops`。

### 13.2 备份与恢复

- `bash scripts/backup-db.sh`：`pg_dump` → gzip → 清理超期备份；锁文件防并发。
- `bash scripts/restore-db.sh <file>`：默认**演练**（建临时库校验后删除）；`--production --yes` 才覆盖生产。
- 恢复生产后建议重启 `api`，让进程内状态与库一致。

### 13.3 健康检查与告警

- `bash scripts/healthcheck.sh`：要求 `/healthz` 200 且含 `"ok":true` 与 `"db":"up"`；失败写日志，可配 webhook 告警。
- cron：每日备份 + 每 5 分钟探活。

### 13.4 升级与回滚

1. 本机 `git archive --format=tar.gz -o atoms-mvp.tgz HEAD` → 上传服务器 `/tmp/` → 备份 `.env` → 解压覆盖 `/opt/atoms-mvp` → `docker compose up -d --build` → 检查容器与 `/healthz` → 跑 e2e。
2. **注意**：`tar xzf` 覆盖部署不会删除旧文件；若删除了源码文件（如本次移除 `routes/git.ts`），需先清理残留文件再构建，或改为干净目录部署。
3. 升级不要删 `/opt/atoms-sandbox`；改动 `apps/app-runtime/Dockerfile` 时需重新 `docker build -t atoms-app-runtime:latest .`。

### 13.5 启用 HTTPS（拿到域名后）

按 `docs/deploy.md` §7：`Caddyfile` 站点改为域名并移除 `auto_https off`，compose 映射 80/443，`.env` 的 `APP_BASE_URL` 改 `https://域名`，`docker compose up -d --build`；国内服务器需先备案。同时建议：改 root 密码、SSH 仅密钥登录、关闭密码认证。

---

## 14. 已知限制与技术债

| 项 | 现状 | 影响 / 后续 |
|---|---|---|
| 单实例调度 | 队列、并发槽、限流、SSE 订阅、模型映射均为进程内存 | 不支持多副本；扩容需外部队列 / Redis（已隔离在 `RunService`） |
| 纯 HTTP | 未启用 TLS | Key 明文传输风险；拿到域名后启用 |
| 无平台账号体系 | 仅匿名访客 Cookie | 换浏览器 / 清 Cookie 即丢失项目；需用户自留导出 ZIP |
| 每应用共用数据库实例 | 同实例多 schema | 隔离依赖 schema 权限，非强隔离；长期可考虑独立实例 |
| 沙箱可出网 | 无 egress 限制 | 恶意生成物可外联；后续加网络策略 |
| `project_messages` 表未使用 | 预留 | 对话历史目前由运行事件与版本表达 |
| 无 CI/CD | 手工打包部署 | 可接 GitHub Actions 跑 typecheck + test + build + 镜像推送 |
| 品牌命名残留 | 内部包名 / 目录仍用 `@atoms/*`、`atoms-mvp` 等 | 不影响使用，属历史命名（见 README「命名说明」） |

---

## 15. 二次开发指引

### 15.1 新增一个后端接口

1. 在 `apps/api/src/routes/` 对应文件加路由，输入用 zod 校验，错误统一 `throw new HttpError(...)`。
2. 需要归属校验时先 `requireVisitorId(request)` 再按 `visitor_id` 查。
3. 新错误码加在 `packages/shared` 的 `ERROR_CODES`，并在 §11 文档同步。
4. 加单测到 `apps/api/test/`。

### 15.2 改动数据模型

1. 改 `apps/api/src/db/schema.ts`。
2. `pnpm db:generate` 生成迁移（若 drizzle-kit 对删表询问重命名，选择新建 + 手工补充迁移，参考 0002 / 0006）。
3. `pnpm db:migrate` 本地验证；迁移在容器启动时自动执行。

### 15.3 替换 / 增加模型服务商

- 只要兼容 OpenAI `POST {baseUrl}/chat/completions` + SSE，无需改代码；不兼容则在 `engine/openaiProvider.ts` 增加适配。
- 新增错误映射加到 `engine/openaiProvider.ts` 与 `ERROR_CODES`。

### 15.4 接入外部队列或水平扩容

- 把 `RunService` 的队列与并发槽替换为 Redis / 外部队列；`run_events` 已有持久化，可用于事件回放。
- 限流器（`lib/rateLimit.ts`）同步外置。

### 15.5 扩展沙箱运行时

- 新包 / 新语言：改 `apps/app-runtime/Dockerfile`，重建镜像并同步 `SANDBOX_IMAGE`。
- 禁出网：评估 `SANDBOX_NETWORK_INTERNAL` 与独立网桥 / 网络策略组合（注意 internal 网络不支持端口发布）。

---

## 16. 一次完整生成的时序（简版）

```
用户            前端              api                      postgres      沙箱容器
 │ 输入想法      │                 │                          │             │
 │─────────────▶│ POST /projects  │                          │             │
 │              │────────────────▶│ INSERT projects          │             │
 │              │ POST /:id/spec  │                          │             │
 │              │────────────────▶│ precheckRun(限流+BYOK)   │             │
 │              │                 │ 建 run(queued) 入队      │             │
 │◀─ runId ─────│◀────────────────│                          │             │
 │ 订阅 SSE     │ GET /runs/:id/events                       │             │
 │◀─ stage 事件 ──────────────────│ spec → awaiting_confirm  │             │
 │ 点确认       │ POST /confirm   │──────────▶ queued        │             │
 │◀─ plan 事件 ───────────────────│ plan                     │             │
 │◀─ file_delta ──────────────────│ 七文件流式编码           │             │
 │◀─ validating ──────────────────│ 静态校验 + 修复          │             │
 │◀─ sandbox ... ─────────────────│ 写文件/建schema/启容器 ──┼────────────▶│
 │              │                 │ 探活 /api/health         │◀────────────│
 │              │                 │ 版本落库(事务)            │             │
 │◀─ version ─────────────────────│                          │             │
 │ 预览 iframe  │ http://IP:18100 │                          │             │
 │─────────────▶│───────────────────────────────────────────┼────────────▶│
```

---

## 17. 附录

### 17.1 关键文件索引

| 路径 | 作用 |
|---|---|
| `apps/api/src/server.ts` | 进程入口 |
| `apps/api/src/app.ts` | 应用组装、钩子、错误处理 |
| `apps/api/src/jobs/runService.ts` | 调度、状态机、SSE、沙箱回修 |
| `apps/api/src/engine/pipeline.ts` | 生成流水线 |
| `apps/api/src/engine/validators.ts` | 静态校验规则 |
| `apps/api/src/lib/sandbox.ts` | 沙箱编排（容器 / schema / 探活） |
| `apps/api/src/lib/dockerClient.ts` | 最小 Docker Engine HTTP 客户端 |
| `apps/api/src/lib/secretBox.ts` | AES-256-GCM 封装 |
| `apps/api/src/lib/modelResolver.ts` | BYOK 头解析与 SSRF 校验 |
| `apps/api/src/db/schema.ts` | Drizzle 表定义 |
| `packages/shared/src/index.ts` | 错误码、`APP_FILES`、事件、DTO |
| `apps/web/src/lib/settings.ts` | BYOK 本机配置与旧配置清理 |
| `docker-compose.yml` / `Caddyfile` | 部署拓扑与代理 |
| `docs/deploy.md` | 部署运维手册 |
| `docs/adr-007-app-sandbox.md` | 沙箱架构决策记录 |

### 17.2 术语表

| 术语 | 含义 |
|---|---|
| BYOK | Bring Your Own Key，用户自带大模型 API Key |
| 访客（visitor） | 无登录用户，由 `vsid` Cookie 标识 |
| 方案卡 | 生成前给用户确认的产品方案 |
| 七文件 | 全栈生成物的固定七个文件（`APP_FILES`） |
| 沙箱 | 每应用的独立 Docker 容器 + 端口 + schema |
| 回修 | 校验 / 探活失败后把错误反馈给模型自动重写 |
| 发布 | 生成 `/p/{slug}` 公开访问链接 |
| 休眠 | 沙箱空闲被回收后、访问发布链接时返回的说明页 |

---

*品牌说明：对外品牌为 **coder / 扣德儿**；内部包名、目录名与部分历史文档仍沿用 `@atoms/*`、`atoms-mvp` 等命名，仅作历史兼容，不影响运行。*
