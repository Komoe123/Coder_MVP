# T1 交付清单 · 工程骨架 + 一键本地环境

> 对应方案：`docs/atoms-mvp-plan.md` v0.4 → §12 M0 → **T1**
> 状态：清单待确认，尚未创建这些文件。预计 0.5–1 个开发日 `[估算]`。

**这一层的目的**：不是做功能，而是搭一个「任何一台装了 Docker 的机器上，一条 `docker compose up` 能起来、能探活、能优雅停」的最小可运行底子。T2–T11 全部长在它上面，所以 T1 的文件尽量少、边界尽量稳。

---

## 1. 交付物清单

### A. 仓库根（Monorepo 骨架）

- [ ] `pnpm-workspace.yaml` —— 声明 `apps/*`、`packages/*` 两个 workspace
- [ ] `package.json`（根）—— 只放脚本与共享开发依赖，脚本：`dev` / `build` / `lint` / `typecheck` / `test` / `db:generate` / `db:migrate`
- [ ] `tsconfig.base.json` —— 共享编译选项，`apps/*` 与 `packages/*` 各自 `extends`
- [ ] `.gitignore`（忽略 `.env`、`node_modules`、`dist`、`data/`）、`.editorconfig`、`.dockerignore`
- [ ] `.env.example` —— 全量环境变量说明（见 §1.G），**不含任何真实值**
- [ ] `README.md` —— 三步启动 + 验收命令 + 常见问题

### B. `apps/web`（React SPA 骨架，只到占位页）

- [ ] Vite + React 18 + TypeScript + Tailwind CSS + react-router 脚手架
- [ ] 5 个占位页面路由（只有标题与骨架，不含业务）：`/`、`/projects`、`/projects/:id`、`/settings`、`/p/:slug`
- [ ] `src/lib/api.ts` —— 极薄 `fetch` 封装（统一解析 `{ code, message }` 错误），T1 只调用 `/healthz`
- [ ] 首页调用 `/healthz`：显示「服务正常 / 服务不可用（原因）」，用来肉眼确认前后端联通
- [ ] **不做**：工作台 UI、对话、预览 iframe、代码查看、任何业务状态管理（T6 再做）

### C. `apps/api`（Fastify 骨架，只到探活与配置）

- [ ] `src/server.ts` —— 读配置 → 建 app → 监听端口；`SIGTERM` / `SIGINT` 优雅关闭（停止接新请求、关 DB 连接池）
- [ ] `src/app.ts` —— `buildApp()` 工厂（便于测试注入依赖），注册 pino 日志、安全响应头、全局错误处理（统一 `{ code, message }`，不外泄堆栈）
- [ ] `src/lib/config.ts` —— 用 zod 校验环境变量，**启动即校验、缺必填直接退出并打印缺哪一项**（fail-fast）
- [ ] `src/routes/health.ts` —— `GET /healthz`：执行 `SELECT 1` 检查 DB，返回：
  ```json
  { "ok": true, "version": "0.1.0", "uptimeMs": 12345, "checks": { "db": "up" }, "ts": "2026-12-27T10:00:00.000Z" }
  ```
  DB 不通时返回 HTTP 503 + `{ "ok": false, "checks": { "db": "down" } }`
- [ ] **pino redact 配置先行**：屏蔽 `req.headers.authorization`、`req.headers.cookie`、`req.headers["x-byok-key"]`（字段本身 T10 才用，日志规则 T1 就位）
- [ ] **不做**：业务接口（T2）、模型调用（T3）、SSE（T4）、配额（T9）

### D. 数据与迁移脚手架

- [ ] `src/db/client.ts` —— `pg` 连接池 + Drizzle 实例（池大小、连接超时可配）
- [ ] `src/db/schema.ts` —— T1 为空骨架（或仅一个 `t1_bootstrap` 占位表用于验证迁移链路，T2 删掉换真表）
- [ ] `drizzle.config.ts` + `src/db/migrations/`（首条初始迁移）+ `src/db/migrate.ts`（可重复执行、幂等的迁移入口）
- [ ] 容器入口 `docker-entrypoint.sh`：**先跑迁移，再起服务**（迁移失败直接退出，不带病启动）

### E. 容器与编排

- [ ] `apps/api/Dockerfile` —— 多阶段构建（deps → build → runtime）；运行阶段只带 `dist` 与生产依赖；**非 root 用户**运行；基础镜像用固定小版本标签（如 `node:22-alpine`，以实际拉取为准），不用 `latest`
- [ ] `caddy` 镜像（`Caddyfile` + 多阶段构建 `apps/web` 后把 `dist` 打进 `/srv/web`）—— 一个镜像同时负责 TLS、反代和静态托管
- [ ] `Caddyfile`：
  - 站点地址取自 `APP_DOMAIN` / `APP_BASE_URL`；本地走 `tls internal`（自签），生产自动 Let's Encrypt
  - 路由：`/api/*` → `api:3000`；`/healthz` → `api:3000/healthz`；`/p/*` 预留给 T8（先 404 或透传）；其余 → SPA 静态文件（history fallback 到 `index.html`）
  - 基础安全响应头：`X-Content-Type-Options`、`Referrer-Policy`、`X-Frame-Options`（主站页面 `DENY`，发布页单独策略留给 T8）
- [ ] `docker-compose.yml`：
  - `caddy`：仅它对外暴露端口（用环境变量 `HTTP_PORT` / `HTTPS_PORT` 可覆盖，默认 80/443，另加本地备用 8080）；挂 `caddy_data`、`caddy_config` 卷持久化证书
  - `api`：`env_file: .env`，`depends_on: postgres: condition: service_healthy`，`healthcheck` 打 `/healthz`，**不映射宿主机端口**
  - `postgres`：`postgres:16-alpine`，固定卷 `pgdata`，`healthcheck` 用 `pg_isready`，**不映射宿主机端口**（本地调试用 `docker compose exec postgres psql`）
  - 单一内部网络；日志用 json-file 限制大小（如 `max-size: 10m, max-file: 3`），防止日志打满磁盘
- [ ] `scripts/smoke-t1.sh` —— 一键验收脚本：`curl -k` 打首页与 `/healthz`，检查端口暴露面，退出码 0/1

### F. 文档

- [ ] `README.md` 里的「本地验收」章节（照 §2 写）+ 常见问题（端口占用、自签证书告警、首次构建慢）

---

## 2. 验收步骤（照着跑，全过才算 T1 完成）

前置：本机有 Docker 与 Compose v2；80 / 443 / 8080 空闲（被占就在 `.env` 改 `HTTP_PORT` / `HTTPS_PORT`）。

```bash
cp .env.example .env
# 必填 3 个：POSTGRES_PASSWORD（强随机）、SESSION_SECRET（openssl rand -hex 32）、APP_DOMAIN=localhost
docker compose up -d --build
docker compose ps
curl -k https://localhost/healthz
```

| # | 检查项 | 通过标准 |
|---|---|---|
| 1 | 三个服务都起来且 healthy | `docker compose ps` 中 `caddy` / `api` / `postgres` 状态均为 `running (healthy)` |
| 2 | `/healthz` 正常 | 返回 `200`，JSON 含 `"ok":true` 与 `"checks":{"db":"up"}` |
| 3 | 首页可访问且联通后端 | 浏览器打开 `https://localhost`（自签证书告警点继续）显示「服务正常」；`http://localhost:8080` 同样可达 |
| 4 | 迁移自动执行且幂等 | 容器首次启动日志里能看到迁移执行；`docker compose restart api` 后不报错、不重复建表 |
| 5 | 暴露面最小 | `docker compose ps` 只有 `caddy` 映射端口；`api` / `postgres` 无宿主机端口；`ss -ltn` 看不到 3000 / 5432 |
| 6 | 非 root 运行 | `docker compose exec api id` 的 uid 不是 0 |
| 7 | 重启数据不丢 | `docker compose down && docker compose up -d` 后 `/healthz` 仍正常，`pgdata` 卷仍在 |
| 8 | 优雅停止 | `docker compose stop api` 后日志无未捕获异常 / 堆栈 |
| 9 | 配置 fail-fast | 故意删掉 `SESSION_SECRET` 再 `docker compose up api`，进程立即退出并明确打印缺少 `SESSION_SECRET` |
| 10 | 本地热更开发可用 | `docker compose up -d postgres` 后本机 `pnpm install && pnpm dev`，web(5173) 改一行即时生效、api 保存后自动重启 |
| 11 | 一键脚本 | `bash scripts/smoke-t1.sh` 退出码 0 |
| 12 | 无密钥入库 | `git status` 看不到 `.env`；仓库里搜不到任何真实密码 / Key |

---

## 3. 你这边要准备 / 要管的东西

### 3.1 开工前只需要 3 样（其余是后面任务才用）

| 项 | 说明 | 什么时候要 |
|---|---|---|
| 本地 Docker 环境 | Docker Desktop 或 Docker Engine + Compose v2，能起 Linux 容器 | **T1** |
| 3 个 `.env` 值 | `POSTGRES_PASSWORD`（强随机）、`SESSION_SECRET`（`openssl rand -hex 32`）、`APP_DOMAIN`（本地 `localhost`） | **T1** |
| 两个小选择（见 §5） | 包管理器、本地默认入口 | **T1** |
| 模型服务商 + 平台 Key + 默认模型 + `PLATFORM_DAILY_BUILD_CAP` | 平台额度模式用 | T3 / T9 |
| `BYOK_ALLOWED_HOSTS` 白名单 | 给客户选的自带 Key 服务商（1–3 家） | T10 |
| `TRIAL_ACCESS_CODE` | 试用访问码（建议开启） | T9 |
| 云服务器 + 域名（+ 国内地域 ICP 备案） | 2C4G / 40–60GB / Ubuntu 22.04+；安全组只开 22（限来源 IP）/ 80 / 443；域名 A 记录指向服务器 | T11（可提前准备） |

### 3.2 上线后长期要管的事（T1 起有雏形，T11 会交付脚本与 `docs/deploy.md`）

| 事项 | 频率 | 怎么做 | 不做会怎样 |
|---|---|---|---|
| 系统与 Docker 安全更新 | 每月 | 维护窗口内 `apt upgrade` + 重启 | 漏洞暴露 |
| 发版与回滚 | 每次发版 | `git pull && docker compose up -d --build`；镜像打 `atoms-api:<git-sha>`，回滚切回上一 tag | 错误版本无法快速回退 |
| `.env` 与密钥保管 | 变更时 | 权限 600、不入 Git；**轮换 `SESSION_SECRET` 会让所有访客 Cookie 失效（旧项目全部看不到）**，慎换 | 泄露 = 数据与额度风险 |
| 每日备份 + 恢复演练 | 日 / 月 | T11 脚本：每日 `pg_dump` 压缩上传异地，保留 7 天 + 每周 1 份留 4 周；每月抽一次恢复演练 | 数据丢失无退路 |
| `/healthz` 探活与告警 | 持续 | 云监控或第三方，连续 2 次失败通知你 | 宕机没人知道 |
| 磁盘水位 | 持续 | 监控 > 80% 告警 | 写满导致数据库停 |
| 模型账单与预算 | 每月 | 服务商控制台预算告警 + `generation_runs` 日对账 | 费用失控 |
| 访问码发放 / 更换、滥用处置 | 按需 | 改 `.env` → `docker compose up -d api` | 被刷额度 |

---

## 4. T1 明确不做（防止范围膨胀）

- 不做任何业务表与业务接口（T2）、模型调用与 prompt（T3）、SSE 与调度器（T4）、校验修复（T5）、工作台 UI（T6）、版本迭代（T7）、发布导出（T8）、配额限流访问码（T9）、BYOK（T10）。
- 备份脚本、监控接入、`docs/deploy.md` 属 T11；T1 只交付 `/healthz` 端点与合理的日志格式，方便 T11 直接接。
- 不做 CI/CD、K8s、Redis、多环境（staging）、监控大盘 —— 单机单环境，靠镜像 tag 回滚。

---

## 5. T1 特有的注意点

- **端口占用**：本地 80 / 443 常被占用，compose 里所有端口都用 `${HTTP_PORT:-80}` 形式可覆盖；被占就 `.env` 改成 `8080` / `8443`。
- **自签证书**：本地 `tls internal` 浏览器首次会告警，验收统一用 `curl -k`；想消除告警可在本机信任 Caddy 根证书（README 给命令）。
- **首次构建慢**：`docker compose up --build` 首次要拉镜像 + 装依赖，可能几分钟 `[估算]`；之后增量很快。
- **ARM 服务器**：`node:22-alpine` / `postgres:16-alpine` / `caddy:2-alpine` 一般都有 arm64 版本（以实际拉取为准），Dockerfile 不要写死 `--platform`。
- **不可变标签**：基础镜像固定小版本标签不用 `latest`；应用镜像用 git sha 打 tag。

---

## 6. 确认即可开工的 3 个小选择

1. **包管理器**：pnpm（默认）/ npm？
2. **本地默认入口**：`https://localhost` 自签 + 备用 `http://localhost:8080`（默认）/ 只走 `http://localhost:8080`？
3. **服务器 / 域名**：现在手上有吗？有的话把域名告诉我，我把它写进 `.env.example` 的生产示例；没有就先按 `localhost` 跑，T11 前再填。
