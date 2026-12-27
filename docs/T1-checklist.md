# T1 交付清单 · 工程骨架 + 一键本地环境（已落地）

> 对应方案：`docs/atoms-mvp-plan.md` v0.5 → §12 M0 → **T1**
> 状态：**代码已交付并本地验证**，已提交 Git（`7fde37c`）；Docker 相关（compose / Caddyfile / Dockerfile）因本机无 Docker，需你在有 Docker 的机器上跑一遍 §3 验收。
> 本地按你要求**先用纯 HTTP**（`http://localhost:8080`），HTTPS 留到 T11 上线时开。

---

## 1. 交付物清单（全部已就位）

### A. 仓库根
- [x] `pnpm-workspace.yaml` —— workspace（`apps/*`、`packages/*`）+ `allowBuilds: esbuild`（pnpm 12 要求显式放行 esbuild 安装脚本）
- [x] `package.json` —— 脚本：`dev` / `build` / `typecheck` / `test` / `db:generate` / `db:migrate`；`packageManager: pnpm@12.31.0`
- [x] `tsconfig.base.json`、`.gitignore`（忽略 `.env`、`.workbuddy/`、`dist`、`node_modules`）、`.editorconfig`、`.gitattributes`（`*.sh` 强制 LF，防 Windows 破坏 entrypoint）、`.dockerignore`
- [x] `.env.example` —— 全量变量；T1 必填只 4 个值；已预留 `GIT_ALLOWED_HOSTS`（T12）与 `BYOK_ALLOWED_HOSTS`（T10）占位
- [x] `README.md` —— 快速开始、验收表（12 项）、混合开发、FAQ、T12 预告

### B. `apps/web`（React 19 + Vite 8 + TS + Tailwind 4）
- [x] 5 个占位路由：`/`、`/projects`、`/projects/:id`、`/settings`、`/p/:slug` + 404
- [x] 首页调用 `/healthz` 显示服务状态（服务正常 / 数据库未连接 / 服务不可用）
- [x] `src/lib/api.ts` 探活封装；`vite.config.ts` 已配 `/api`、`/healthz` 代理到 `:3000`
- [x] `apps/web/Dockerfile` —— 多阶段构建，把 `dist` 打进 `caddy:2-alpine` 的 `/srv/web`

### C. `apps/api`（Fastify 5 + TS + Drizzle + zod 4）
- [x] `src/app.ts` —— `buildApp()` 工厂、统一错误处理（`{ code, message }`，500 不外泄堆栈）、404 JSON、`x-request-id` 响应头、**pino redact**（authorization / cookie / `x-byok-key` 先行）
- [x] `src/server.ts` —— dotenv 读仓库根 `.env` → 配置校验（fail-fast，缺项直接退出且**不回显变量值**）→ 建 DB → 监听 → SIGTERM/SIGINT 优雅关闭（10s 强退兜底）
- [x] `src/lib/config.ts` —— zod 校验，未知变量（T3/T9/T10 占位）忽略
- [x] `src/routes/health.ts` —— `GET /healthz`：DB 正常 `200 {ok:true,checks:{db:"up"}}`；异常 `503 {ok:false,checks:{db:"down"}}`
- [x] `apps/api/Dockerfile` —— 多阶段；运行阶段**非 root（node 用户）**；**预装 `git`**（T12 源码推送用，T1 不调用）
- [x] `docker-entrypoint.sh` —— 先 `node dist/db/migrate.js`，失败即退出；成功再起 `server.js`

### D. 数据与迁移
- [x] `src/db/client.ts`（pg Pool + Drizzle，`check()` 吞异常返回 boolean）、`schema.ts`（占位表 `t1_bootstrap`，T2 换真表）、`migrate.ts`（幂等、可 CLI 执行）
- [x] `drizzle.config.ts` + 首条迁移 `drizzle/0000_next_riptide.sql`（含 meta）

### E. 容器与编排（本地纯 HTTP）
- [x] `Caddyfile` —— `:8080` 纯 HTTP（`auto_https off`）；`/healthz`、`/api/*` 反代 `api:3000`；`/p/*` 占位 404；其余静态 + SPA fallback；`nosniff` / `Referrer-Policy`
- [x] `docker-compose.yml` —— 三服务：`caddy`（**唯一对外映射 8080**）、`api`（不映射端口，`env_file` + 自动把 `DATABASE_URL` 主机改写为 `postgres`，healthcheck 打 `/healthz`）、`postgres:16-alpine`（只绑定 `127.0.0.1:5432` 供本机调试；`pg_isready` 健康检查；卷 `pgdata`）；日志 `json-file` 限 10MB×3；`restart: unless-stopped`
- [x] `scripts/smoke-t1.sh` —— 一键冒烟：`/healthz`、首页、SPA fallback、未知 API 404 JSON、端口暴露面（有 docker 时）

### F. 共享契约 & 测试
- [x] `packages/shared` —— `APP_VERSION`、`ERROR_CODES`（含 T12 的 `GIT_*` 错误码）、`API_PATHS`、`HealthResponse`
- [x] `apps/api/test/` —— 13 个单测全绿：配置校验 7（缺项 / 过短 / 协议错 / 端口越界 / 忽略多余变量 / 不回显值…）+ 探活与错误处理 6（up / down / 抛异常 / 404 / x-request-id / redact 路径）

---

## 2. 本机已实测（不依赖 Docker 的部分）

| 项 | 结果 |
|---|---|
| `pnpm build`（shared → api → web） | ✅ 通过；web 产物 `index.html` + 1 JS(265KB) + 1 CSS(13.9KB) |
| `pnpm typecheck` | ✅ 三个包全过 |
| `pnpm test` | ✅ 13/13 通过（vitest 5） |
| API 运行（无数据库） | ✅ `/healthz` → `503 {"ok":false,"checks":{"db":"down"}}`；未知 API → `404 {"code":"NOT_FOUND","message":"资源不存在"}` |
| 配置 fail-fast | ✅ `SESSION_SECRET=short node dist/server.js` 立即退出码 1，打印缺项说明、不回显值 |
| 前端产物 | ✅ `vite preview`：`/` 200 含 `#root`、`/projects` fallback 200、JS 资源 200 |
| `db:generate` | ✅ 生成 `0000_next_riptide.sql`（1 表 3 列） |
| Git | ✅ `main` 分支已提交 `7fde37c`（49 文件）；`.env` 未被跟踪 |

**未能在本机验证、需要你有 Docker 的机器上跑一遍的**：`docker compose up -d --build` 实际拉起、三服务 healthy、迁移自动执行、`/healthz` 返回 200 且 `db:up`、非 root `id`、SIGTERM 优雅关闭日志、`smoke-t1.sh` 全绿（见 §3）。

---

## 3. 你在本机要跑的验收（有 Docker 的机器）

```bash
cp .env.example .env
# 改 4 个值：POSTGRES_PASSWORD（openssl rand -hex 16）、DATABASE_URL 同步改密码、
#            SESSION_SECRET（openssl rand -hex 32）、APP_BASE_URL=http://localhost:8080
docker compose up -d --build
docker compose ps                      # 期望：caddy / api / postgres 均 running (healthy)
curl http://localhost:8080/healthz     # 期望：200 {"ok":true,...,"checks":{"db":"up"}}
bash scripts/smoke-t1.sh               # 期望：全部 PASS，退出码 0
```

| # | 检查项 | 通过标准 |
|---|---|---|
| 1 | 三服务 healthy | `docker compose ps` 三个都 `running (healthy)` |
| 2 | `/healthz` | `200` 且 `ok:true`、`checks.db:"up"` |
| 3 | 首页 | 打开 `http://localhost:8080` 显示「服务正常」 |
| 4 | 迁移自动且幂等 | 首次日志有 `[entrypoint] applying database migrations...`；`docker compose restart api` 不报错 |
| 5 | 暴露面 | 只有 `caddy` 映射 8080；`api` 无宿主机端口；`postgres` 仅 `127.0.0.1:5432` |
| 6 | 非 root | `docker compose exec api id` → uid 非 0（node） |
| 7 | 重启数据不丢 | `docker compose down && docker compose up -d` 后 `/healthz` 仍正常 |
| 8 | 优雅停止 | `docker compose stop api` 日志出现「收到退出信号 → 已优雅关闭」 |
| 9 | 配置 fail-fast | 删掉 `.env` 的 `SESSION_SECRET` 后 `docker compose up api` → 立即退出并指明缺该项 |
| 10 | 混合开发 | `docker compose up -d postgres` + `pnpm install && pnpm dev` → 前端 5173 热更、API 3000 自动重启 |
| 11 | 一键冒烟 | `bash scripts/smoke-t1.sh` 退出码 0 |
| 12 | 无密钥入库 | `git ls-files | grep -E '^\.env$'` 无输出；仓库无真实密码 / Key |

---

## 4. 你这边要准备 / 要管的东西（与上一版一致，按纯 HTTP 更新）

- **T1 只需要**：本地 Docker（含 Compose v2）+ `8080` 端口空闲；`.env` 里 4 个值；包管理器默认 pnpm（已装 12.31）。
- **后续任务才要**：模型服务商 + 平台 Key + `PLATFORM_DAILY_BUILD_CAP`（T3/T9）；`BYOK_ALLOWED_HOSTS`（T10）；`GIT_ALLOWED_HOSTS` 白名单与测试 PAT（T12）；`TRIAL_ACCESS_CODE`（T9）；云服务器 + 域名 + 备案（T11，届时再切 HTTPS）。
- **长期要管**（T11 交付脚本与文档）：系统 / 镜像月度更新；发版与按 git sha 回滚；`.env` 与密钥保管（轮换 `SESSION_SECRET` 会让所有访客 Cookie 失效）；每日备份 + 每月恢复演练；`/healthz` 外部探活告警；磁盘水位；模型账单与预算；访问码发放与滥用处置。

## 5. T1 明确不做（保持边界）

业务表与业务接口（T2）、模型调用与 prompt（T3）、SSE 与调度（T4）、校验修复（T5）、工作台 UI（T6）、版本迭代（T7）、发布导出（T8）、配额 / 限流 / 访问码（T9）、BYOK（T10）、部署上线与备份监控（T11）、**提交到 Git 接口与 UI（T12，仅预装 git 与预留白名单变量）**；不做 HTTPS、CI/CD、K8s、Redis。

## 6. 关于「源码提交到 Git」的两层含义

1. **我们自己的代码**：已在仓库根执行 `git init -b main` 并提交 `7fde37c`（49 文件，`.env` 已忽略）。远程仓库地址你定，`git remote add origin <url> && git push -u origin main` 即可。
2. **生成的应用源码**：已写进方案 v0.6（§5.5 / §9.6 / M0-T12）—— 平台**默认内置 Git MCP（`git_mcp`）**，用户只填「平台（GitHub）+ 账户 + Token」；工作台「提交到 Git」后由 `git_mcp` 自动建仓（默认私有 `atoms-<slug>`）/ 复用，把 `index.html` / `styles.css` / `app.js` / `README.md` 作为一次 commit 推送（commit message 取 changelog）。Token 只存浏览器、不落库不写日志。T1 已预装 `git` 与 `GIT_ALLOWED_HOSTS` / `GIT_REPO_PREFIX` / `GIT_DEFAULT_VISIBILITY` 占位；MCP 服务、接口、表与弹窗在 T12 实现。
