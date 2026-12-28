# ADR-007：生成物升级为全栈应用 + 每应用独立运行时沙箱

> 状态：**已接受**（2026-12-27）
> 触发：用户明确提出「开发一个网站，有前台，还有后台 CMS，前后端能同时实现」，并确认「CMS 需要**独立的登录**」「先不管平台登录体系（单人自用）」「机器性能不用考虑、可加资源」。
> 取代：`ADR-001`（生成物形态：静态三文件）中「生成物无服务端逻辑」的部分；`atoms-mvp-plan.md §2.2` 中「不做每应用独立后端」的限制；`§12 M2` 表中「生成物接真后端」的触发条件已**提前达成**（单人自用场景）。

---

## 1. 背景

M0 的生成物固定为 `index.html` / `styles.css` / `app.js` 三个静态文件，数据只落在访客浏览器 `localStorage`，校验只是静态语法检查（是否存在文件、体积、CSS 花括号配对、JS 能否 `vm.Script` 编译）。由此产生的能力缺口：

| 需求（CMS 场景） | M0 现状 |
|---|---|
| 前台展示内容 | 可生成，但只是静态页面 |
| 后台 CMS 增删改 | 只能生成「样子」，写入的是访客本机 `localStorage` |
| 前台读后台写的内容 | **做不到**（无共享存储、无接口层） |
| 前台/后台数据持久化 | **做不到**（发布页是一次性内联快照） |
| 后台独立登录 | **做不到**（无服务端代码、无会话） |

结论：要支持「前台 + 后台 CMS」，必须补上**服务端代码执行**与**每应用独立数据/会话**两层能力，这是架构升级而非参数调整。

## 2. 约束与假设

- **单人自用**：仅管理员本人使用，无需平台级账号登录（沿用 ADR-003 的匿名访客 Cookie + 归属校验）。
- **生成物的 CMS 必须有独立登录**：每个生成应用自带一套登录态（独立于平台、独立于其他应用）；平台不内建「应用用户表」，登录逻辑属于生成物代码的一部分，由平台注入标准的认证原语与密钥。
- **前后端同时生成**：一次生成同时产出前端页面与 Node.js 服务端代码、数据库 schema。
- **资源可加**：不因省资源牺牲隔离与可维护性；每个应用独立容器 + 独立 Postgres schema。
- **安全底线不降**：生成物是模型产出的不可信代码，运行时必须无外网、非 root、只读根文件系统、限内存/CPU/磁盘、禁止挂载宿主 Docker socket。

## 3. 决策

### 3.1 生成物形态：全栈多文件应用

```
server.js              # Node.js + Express，零构建，监听 process.env.PORT
public/index.html      # 前台页面
public/styles.css
public/app.js          # 浏览器脚本（原生 JS，IIFE）
db/schema.sql          # 建表语句（幂等，容器启动时自动执行）
README.md              # 运行说明（不含任何密钥）
```

- `server.js` 必须：监听 `process.env.PORT`（默认 3000）、注册 `GET /` 返回前台、注册 `GET /api/health` 返回 `{ ok: true }`、提供 `/api/data/:collection` 的增删改查（供前台与后台共用）。
- **认证原语由平台注入**：生成物后台登录用「单应用管理员账号」——平台为每个应用生成随机 `ADMIN_PASSWORD` 与 `SESSION_SECRET` 注入容器环境变量（不写进文件、不进 prompt、不入库明文），`server.js` 用标准 `cookie-session`/HMAC 签名 cookie 实现登录，`POST /api/auth/login` 校验口令后下发 HttpOnly cookie，`/api/admin/*` 与 `/api/data/*` 的写操作要求已登录。**平台不提供应用用户表**，也不做多角色；单口令够单人自用，若将来要「编辑/管理员多角色」，由生成代码在 `db/schema.sql` 自建 `users` 表，平台只保留注入 `SESSION_SECRET` 的能力。
- 路径枚举放宽：`BuildPlan.files` 的 `path` 由枚举 `'index.html' | 'styles.css' | 'app.js'` 改为受限集合 `string`（白名单前缀校验，禁止 `..`、绝对路径、非常规扩展名）。

### 3.2 运行时：每应用一个独立容器

- 镜像：`node:20-alpine`，以非 root 用户运行（`--user 1000:1000`）。
- 资源限制：`--memory 256m`、`--cpus 0.5`、`--pids-limit 128`、`--read-only` + 仅挂载工作目录与数据卷。
- 网络：默认 `--network none`；**待确认项**见 §6。
- 数据卷：`atoms-app-<projectId>` 挂到 `/data`，`server.js` 可读写；Postgres 侧每应用一个独立 schema `app_<12位id>`，由平台在应用容器启动前创建。
- 生命周期：生成成功 → 自动启动 → 探活 `GET /api/health` 返回 200 → 空闲 10 分钟回收（停止而不删除，保留卷与文件）；迭代前替换版本文件并重建容器。
- 编排方式：平台通过 `/var/run/docker.sock` 调用 Docker Engine API（仅服务端编排层可用，生成物容器**不可**接触该 socket）。

### 3.3 沙箱访问：独立端口 = 独立源

- 为每个应用容器分配一个宿主端口（`SANDBOX_PORT_BASE` 起递增，由平台记录在 `app_sandboxes`），通过 `http://<宿主IP>:<端口>/` 访问。
- 独立端口天然是**独立源**：与主站不同源，读不到主站 Cookie / `localStorage`，因此预览不再需要 `iframe srcDoc` 与 CSP `sandbox` 拼装。
- 前端预览改为 `iframe src={沙箱地址}`，显示「启动沙箱中… / 构建成功 / 构建失败」三态；失败时展示真实启动日志。
- 沙箱无平台鉴权（单人自用 + 独立端口），仅依赖「仅本人知道地址」；端口不通过 Caddy 暴露为公开路径。

### 3.4 校验升级：静态检查 → 真实启动探活

- `validateFiles` 保留文件存在性、体积、安全路径、`server.js` 必须含 `process.env.PORT` 与 `/api/health` 等静态规则；**新增**：启动容器 → 等端口就绪 → 请求 `/api/health` 与 `/` 必须 200，收集启动日志。
- 不通过 → 把**真实错误日志**交给修复轮（≤2 轮）；通过的版本才入库。原「禁止 `import/export`」规则删除（服务端代码使用 `require`/`import` 合法）。

### 3.5 每应用数据层

- 平台在 Postgres 为每个应用建独立 schema，并提供通用数据接口（应用容器内的 `server.js` 通过平台下发的 `APP_SCHEMA` / 受限 DB 连接串访问）。表结构由 `db/schema.sql` 声明，应用后台写、前台读同一份数据。
- 发布：`published_sites` 增加 `sandbox_version` / `sandbox_port` 语义，`/p/:slug` 不再返回内联静态 HTML，而是指向运行中的沙箱版本；取消发布时回收容器。

## 4. 备选与权衡

| 方案 | 做法 | 未选原因 |
|---|---|---|
| A. 保持静态三文件，仅用 localStorage | 最小改动 | 根本满足不了 CMS（无后端/无共享存储/无登录） |
| B. 平台内建数据 API + 鉴权，生成物只写前端 | 最安全、稳 | 后台 CMS 仍要「独立登录」，且前台与后台的数据模型耦合需平台强约束，灵活性不足；作为**过渡候选**保留 |
| C. 每应用独立容器 + 独立 Postgres schema + 生成全栈代码（本决策） | 满足「前后端同时实现 + CMS 独立登录」 | 成本高（机器与运维）；但用户明确可加资源、单人自用 |
| D. 接 Supabase 类外部 BaaS | 少写后端 | 引入外部依赖与数据出境问题，且要额外账号体系；与「独立登录」语义冲突 |

## 5. 后果

**收益**：生成物能真正跑起前后端；后台 CMS 有独立登录与持久化；预览即真实运行；发布可由静态快照升级为可运行服务。

**代价**：
- 需要 Docker-in-Docker 级别的编排能力与权限（API 容器挂载 docker.sock，安全边界必须严格）；
- 每应用容器 + 独立 schema 的资源与管理成本；
- 生成物代码不可信，必须靠容器隔离兜底，不能靠平台校验兜底；
- 现有 `preview.ts` / `publishHtml.ts` 内联拼装、`iframe srcDoc`、`validateFiles`、`prompts.ts` 中写死三文件的逻辑需重写。

**重评触发**：
- 若单人自用变为多人开放注册 → 需给沙箱与 CMS 补平台侧访问控制；
- 若并发应用数增长到单机资源吃紧 → 迁移到独立节点或沙箱平台（microVM / 云沙箱）。

## 6. 待确认项（影响实现细节，不阻塞开工）

1. **生成物的 CMS 独立登录**：确认采用「每应用一个管理员口令（平台随机生成注入环境变量）」而非「生成代码自建 users 表」——后者更灵活但模型要写密码哈希与会话，稳定性与安全性差；前者简单可靠。**默认按前者实施**。
2. **生成物后端语言**：确认锁定 **Node.js + Express**（与现有技术栈一致、模型输出稳定）；如需 Python/FastAPI 请另提。
3. **生成物是否允许出网**：默认 `--network none` 禁止出网（最安全）；若需调用第三方 API，需加域名白名单并重算安全设计。

## 7. 任务拆解（T13–T18）

| 编号 | 任务 | 交付物 | 验收 |
|---|---|---|---|
| **T13** | 引擎多文件化 | 路径枚举、`FILE_ORDER`、`specPrompt/planPrompt/filePrompt` 改为全栈产物（`server.js` + `public/*` + `db/schema.sql`）；`validateFiles` 新规则；迭代 `affect` 适配新文件集合；单测更新 | 离线 `MockProvider` 能生成全栈文件并通过新校验；`pnpm typecheck` / `pnpm test` 全绿 |
| **T14** | 容器编排层 | `lib/sandbox.ts`：Docker Engine API 封装（create/start/stop/inspect/remove/exec）、资源限额、数据卷、探活、空闲回收；`app_sandboxes` 表与迁移 | 单测（mock Docker API）+ 服务器上手工起一个 app 容器可访问 `/api/health` |
| **T15** | 沙箱网关与预览 | 宿主端口分配、`iframe src={沙箱地址}`、启动中/失败三态、错误日志展示；前端改动 | 生成后工作台出现真实可交互预览；换端口/重启用名可复现 |
| **T16** | 每应用数据层 + 启动校验 | 每应用 Postgres schema、通用 `/api/data/:collection`、`db/schema.sql` 自动执行；启动失败带日志自动回修（≤2 轮） | 生成一个带增删改的应用，预览里新增数据刷新仍在；kill 容器后自动修复/报错可读 |
| **T17** | 发布升级 | `published_sites` 记录可运行版本与沙箱端口；`/p/:slug` 指向运行中沙箱；取消发布回收容器；导出 ZIP 含全栈文件 | 发布链接在无痕窗口可交互且能读到后台写入的数据；取消发布后 404 |
| **T18** | 上线验证与文档 | 部署到 <服务器IP>；ADR-007 落地、技术文档与部署手册同步；线上验证 CMS 示例（前台 + 后台登录 + 增删改 + 发布） | 线上「提示词 → 生成 → 沙箱预览 → 后台登录写内容 → 前台读到 → 发布」全程走通 |

估算：**约 6–8 个开发日** `[估算，AI 辅助开发口径]`；按 T13 → T18 顺序推进，每个任务可独立上线验证。

---

## 8. 实施修订（2026-12-27 落地时对 §3/§6 的修正）

落地过程中发现原方案有三处在真实 Docker 环境下不可行，已按下列方式修正并实测通过：

| 原设想（§3/§6） | 实际落地 | 原因 / 影响 |
|---|---|---|
| 容器 `--network none` 禁止出网 | 独立 bridge 网络 `atoms-apps`（`SANDBOX_NETWORK_INTERNAL=false`） | ① 容器需要访问 Postgres 才能读写数据；② **Docker 的 `internal` 网络不支持端口发布（DNAT 不生效）**，导致宿主端口无法访问预览。代价：应用容器目前可出网，后续若要禁出网需在宿主 iptables 层做白名单而非靠 Docker 网络选项。 |
| 每应用独立 Postgres schema + 受限连接串 | 同一 Postgres 实例，每应用独立 schema `app_<16位hex>`，通过连接串 `options=-c search_path=<schema>,public` 隔离；连接用户复用 `atoms` | 实现简单，M0 单人自用足够；应用容器经 `atoms-apps` 网络以别名 `postgres` 访问数据库容器（`SANDBOX_DB_HOST`）。注意 URL 中 `options` 的空格必须编码为 `%20`（`+` 会被 Postgres 当字面量导致 `search_path` 失效）。 |
| 平台 api 容器探活 `127.0.0.1:<port>` | api 容器启动时 `joinPlatformNetwork()` 把自身与 postgres 接入 `atoms-apps`；探活走 `http://<容器名>:3000`（容器内）或 `127.0.0.1:<port>`（宿主直跑）二选一 | api 与沙箱容器同网络才能按容器名解析；探活同时校验 `/api/health` 与 `/` 均 200。 |
| §3.1 提到 `README.md` 为第 8 个文件 | 生成物固定 **7 个文件**（`public/index.html`、`public/styles.css`、`public/app.js`、`public/admin.html`、`public/admin.js`、`server.js`、`db/schema.sql`）；`README.md` 为交付附加物（导出 ZIP 时由前端 `preview.ts` 拼装；v0.9.2 起已移除 Git 推送时的 `buildReadme()`） | 生成阶段文件数越少越稳定；README 不参与校验与沙箱启动。 |
| 端口公网可达性未验证 | 云服务器安全组已放行 **18100–20000** 段，`http://<服务器IP>:18100/` 起可直接公网访问；线上实测前台 200、`/api/health` 200、`/admin` 200、登录 200、数据写入 201、`/p/:slug` 302 到独立端口 | 预览端口无平台鉴权（单人自用）；若后续多人使用需加访问控制。部署文档 `docs/deploy.md` 已补充该端口段。 |
