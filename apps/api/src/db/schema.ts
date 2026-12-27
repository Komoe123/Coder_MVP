import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

/**
 * T2 业务表（7 张）。T1 的占位表 t1_bootstrap 已删除（见迁移 0001）。
 * 约定：时间统一 timestamptz（UTC）；枚举用短字符串；所有业务表按 visitor_id 归属，越权由服务端过滤。
 */

/** 匿名访客会话：Cookie 里的明文令牌只存浏览器，库里只存 sha256 哈希 */
export const visitors = pgTable('visitors', {
  id: uuid('id').primaryKey().defaultRandom(),
  tokenHash: text('token_hash').notNull().unique(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
});

export const projects = pgTable(
  'projects',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    visitorId: uuid('visitor_id')
      .notNull()
      .references(() => visitors.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    idea: text('idea').notNull(),
    // draft | building | ready | failed
    status: text('status').notNull().default('draft'),
    currentVersion: integer('current_version').notNull().default(0),
    slug: text('slug').unique(),
    publishedVersion: integer('published_version'),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('projects_visitor_updated_idx').on(t.visitorId, t.updatedAt)],
);

export const projectVersions = pgTable(
  'project_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    versionNo: integer('version_no').notNull(),
    files: jsonb('files').$type<Record<string, string>>().notNull(),
    spec: jsonb('spec').$type<Record<string, unknown>>(),
    plan: jsonb('plan').$type<Record<string, unknown>>(),
    changeSummary: text('change_summary').notNull().default(''),
    // initial | iterate | repair
    createdBy: text('created_by').notNull().default('initial'),
    tokenUsage: jsonb('token_usage').$type<{ prompt: number; completion: number }>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('project_versions_project_version_uq').on(t.projectId, t.versionNo)],
);

export const projectMessages = pgTable(
  'project_messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    // user | assistant
    role: text('role').notNull(),
    // spec | plan | code | review
    stage: text('stage').notNull(),
    content: text('content').notNull(),
    meta: jsonb('meta').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('project_messages_project_created_idx').on(t.projectId, t.createdAt)],
);

export const generationRuns = pgTable(
  'generation_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    visitorId: uuid('visitor_id')
      .notNull()
      .references(() => visitors.id, { onDelete: 'cascade' }),
    // initial | iterate
    kind: text('kind').notNull(),
    // queued | running | awaiting_confirm | succeeded | failed | cancelled
    status: text('status').notNull().default('queued'),
    // MVP 仅 byok（用户自带 API Key）；保留字段用于扩展与统计
    keySource: text('key_source').notNull().default('byok'),
    provider: text('provider'),
    model: text('model'),
    promptTokens: integer('prompt_tokens').notNull().default(0),
    completionTokens: integer('completion_tokens').notNull().default(0),
    durationMs: integer('duration_ms'),
    errorCode: text('error_code'),
    // 方案 / 架构 / 迭代指令：initial 在 awaiting_confirm 期间靠 spec 恢复；iterate 靠 instruction 重跑
    spec: jsonb('spec').$type<Record<string, unknown>>(),
    plan: jsonb('plan').$type<Record<string, unknown>>(),
    instruction: text('instruction'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [
    index('generation_runs_visitor_created_idx').on(t.visitorId, t.createdAt),
    index('generation_runs_created_idx').on(t.createdAt),
    index('generation_runs_project_created_idx').on(t.projectId, t.createdAt),
    index('generation_runs_status_created_idx').on(t.status, t.createdAt),
  ],
);

/** run 事件日志：SSE 回放与实时订阅共用，seq 在单个 run 内自增 */
export const runEvents = pgTable(
  'run_events',
  {
    runId: uuid('run_id')
      .notNull()
      .references(() => generationRuns.id, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    type: text('type').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.runId, t.seq] })],
);

/** 发布快照：与版本解耦，重新发布覆盖本行，取消发布删除本行 */
export const publishedSites = pgTable('published_sites', {
  slug: text('slug').primaryKey(),
  projectId: uuid('project_id')
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' }),
  visitorId: uuid('visitor_id')
    .notNull()
    .references(() => visitors.id, { onDelete: 'cascade' }),
  versionNo: integer('version_no').notNull(),
  title: text('title').notNull(),
  files: jsonb('files').$type<Record<string, string>>().notNull(),
  publishedAt: timestamp('published_at', { withTimezone: true }).notNull().defaultNow(),
});

/**
 * 每应用运行时沙箱（T14）：一个项目对应一个容器 + 一个独立端口 + 一个 Postgres schema
 * - 应用级密钥（后台管理员口令 / 会话签名）加密后存本表（平台 SESSION_SECRET 派生密钥），
 *   仅用于重建容器时注入环境变量，不写进源码文件、不进 prompt、不写日志；
 * - status: stopped | starting | running | error
 */
export const appSandboxes = pgTable(
  'app_sandboxes',
  {
    projectId: uuid('project_id')
      .primaryKey()
      .references(() => projects.id, { onDelete: 'cascade' }),
    visitorId: uuid('visitor_id')
      .notNull()
      .references(() => visitors.id, { onDelete: 'cascade' }),
    containerName: text('container_name').notNull(),
    port: integer('port').notNull(),
    schemaName: text('schema_name').notNull(),
    status: text('status').notNull().default('stopped'),
    versionNo: integer('version_no'),
    adminPasswordEnc: text('admin_password_enc').notNull(),
    sessionSecretEnc: text('session_secret_enc').notNull(),
    lastError: text('last_error'),
    lastAccessAt: timestamp('last_access_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('app_sandboxes_port_uq').on(t.port), index('app_sandboxes_status_idx').on(t.status)],
);

/** Git 推送记录（T12）：不存 Token，只记平台 / 账户 / 仓库全名等元信息 */
export const gitPushes = pgTable(
  'git_pushes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    visitorId: uuid('visitor_id')
      .notNull()
      .references(() => visitors.id, { onDelete: 'cascade' }),
    versionNo: integer('version_no').notNull(),
    platform: text('platform').notNull(),
    account: text('account').notNull(),
    repoFullName: text('repo_full_name').notNull(),
    repoUrl: text('repo_url').notNull(),
    branch: text('branch').notNull(),
    commitSha: text('commit_sha'),
    createdRepo: boolean('created_repo').notNull().default(false),
    status: text('status').notNull(),
    errorCode: text('error_code'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('git_pushes_project_created_idx').on(t.projectId, t.createdAt),
    index('git_pushes_visitor_created_idx').on(t.visitorId, t.createdAt),
  ],
);
