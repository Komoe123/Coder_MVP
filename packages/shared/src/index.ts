export const APP_VERSION = '0.1.0';

export const ERROR_CODES = [
  'ACCESS_CODE_REQUIRED',
  'API_KEY_REQUIRED',
  'BASE_URL_NOT_ALLOWED',
  'RUN_IN_PROGRESS',
  'RATE_LIMITED',
  'PROVIDER_AUTH_FAILED',
  'PROVIDER_RATE_LIMITED',
  'PROVIDER_BALANCE_EXHAUSTED',
  'PROVIDER_UNREACHABLE',
  'MODEL_OUTPUT_INVALID',
  'VALIDATION_FAILED',
  'BUILD_CANCELLED',
  'PUBLISH_SLUG_CONFLICT',
  'GIT_HOST_NOT_ALLOWED',
  'GIT_AUTH_FAILED',
  'GIT_REPO_CREATE_FAILED',
  'GIT_REPO_NOT_FOUND',
  'GIT_PUSH_REJECTED',
  'GIT_UNREACHABLE',
  'NOT_FOUND',
  'INTERNAL',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export interface ApiError {
  code: ErrorCode;
  message: string;
}

export const API_PATHS = {
  health: '/healthz',
  sessionBootstrap: '/api/session/bootstrap',
  accessCode: '/api/access-code',
  projects: '/api/projects',
  byokTest: '/api/settings/byok/test',
  gitTest: '/api/settings/git/test',
} as const;

export interface HealthResponse {
  ok: boolean;
  version: string;
  uptimeMs: number;
  checks: { db: 'up' | 'down' };
  ts: string;
}

export type ProjectStatus = 'draft' | 'building' | 'ready' | 'failed';

export interface Project {
  id: string;
  title: string;
  idea: string;
  status: ProjectStatus;
  currentVersion: number;
  slug: string | null;
  publishedVersion: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateProjectInput {
  idea: string;
  title?: string;
}

export interface UpdateProjectInput {
  title: string;
}

export interface ProjectListResponse {
  data: Project[];
}

/** 会话引导信息：MVP 不设平台额度，模型调用一律使用访客自带 API Key 与手填 Base URL */
export interface SessionBootstrapResponse {
  ok: boolean;
  accessRequired: boolean;
  byokRequired: true;
  /** 服务端允许用户填写的 Base URL 域名白名单（用于界面提示与前端预校验） */
  byokAllowedHosts: string[];
}

export interface BuildSpec {
  appName: string;
  tagline: string;
  views: Array<{
    id: string;
    title: string;
    sections: Array<{ name: string; purpose: string; components: string[] }>;
  }>;
  dataModel: Array<{ entity: string; fields: Array<{ name: string; type: string }>; seedCount: number }>;
  design: { style: string; primaryColor: string; accentColor: string; tone: string };
  outOfScope: string[];
}

/** 生成物固定文件集合（全栈：前台 public/*、后台 public/admin.*、Node 服务端 server.js、建表 db/schema.sql） */
export const APP_FILES = [
  'public/index.html',
  'public/styles.css',
  'public/app.js',
  'public/admin.html',
  'public/admin.js',
  'server.js',
  'db/schema.sql',
] as const;

export type AppFilePath = (typeof APP_FILES)[number];

export interface BuildPlan {
  files: Array<{ path: AppFilePath; role: string }>;
  routing: 'hash' | 'single-view';
  stateShape: Record<string, unknown>;
  storeKeys: string[];
  domContract: Array<{ id: string; purpose: string }>;
  interactions: string[];
  /** 服务端接口契约（全栈生成物）：每个路由的路径、方法、是否要求后台登录 */
  apiRoutes?: Array<{ method: string; path: string; auth: boolean; purpose: string }>;
}

export type RunKind = 'initial' | 'iterate';
export type RunStatus = 'queued' | 'running' | 'awaiting_confirm' | 'succeeded' | 'failed' | 'cancelled';
/** MVP 仅一种模型来源：用户自带 API Key（BYOK） */
export type KeySource = 'byok';

export type BuildEvent =
  | { type: 'run_status'; status: RunStatus; position?: number }
  | { type: 'stage_started'; stage: 'spec' | 'plan' | 'code' | 'review' | 'iterate'; file?: string }
  | { type: 'delta'; stage: 'spec' | 'plan' | 'code' | 'iterate'; file?: string; text: string }
  | { type: 'stage_done'; stage: string; summary?: string }
  | { type: 'spec_ready'; spec: BuildSpec }
  | { type: 'file_done'; path: string; bytes: number }
  | { type: 'repair'; round: number; issues: string[] }
  | { type: 'sandbox'; status: 'starting' | 'running' | 'error'; port?: number; url?: string; message?: string }
  | { type: 'failed'; code: ErrorCode; message: string };

/** 沙箱状态（GET /api/projects/:id/sandbox）：独立端口 + 运行状态 + 预览地址 */
export interface SandboxInfo {
  status: 'none' | 'stopped' | 'starting' | 'running' | 'error';
  port: number | null;
  url: string | null;
  versionNo: number | null;
  lastError: string | null;
  /** 后台管理员口令（仅本访客可查）：首次启动时展示一次，用于登录生成物的 /admin */
  adminPassword?: string | null;
}

export interface GenerationRunDto {
  id: string;
  projectId: string;
  kind: RunKind;
  status: RunStatus;
  keySource: KeySource;
  provider: string | null;
  model: string | null;
  errorCode: string | null;
  spec: BuildSpec | null;
  plan: BuildPlan | null;
  instruction: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface ProjectVersionDto {
  id: string;
  projectId: string;
  versionNo: number;
  files: Record<string, string>;
  spec: BuildSpec | null;
  plan: BuildPlan | null;
  changeSummary: string;
  createdBy: string;
  tokenUsage: { prompt: number; completion: number } | null;
  createdAt: string;
}

export interface VersionsResponse {
  data: ProjectVersionDto[];
}

export interface SpecRunResponse {
  runId: string;
}

export interface IterateInput {
  instruction: string;
}

export interface RollbackInput {
  versionNo: number;
}

export interface PublishResponse {
  slug: string;
  url: string;
  versionNo: number;
  publishedAt: string;
}

export interface ByokTestResponse {
  ok: true;
  modelCount: number;
  latencyMs: number;
}

export interface GitPushRequest {
  repoName?: string;
  branch?: string;
  visibility?: 'private' | 'public';
  message?: string;
}

export interface GitPushResult {
  status: 'pushed' | 'unchanged';
  platform: 'github';
  account: string;
  repoFullName: string;
  repoUrl: string;
  createdRepo: boolean;
  branch: string;
  commitSha: string | null;
  versionNo: number;
  pushedAt: string;
}

export interface GitTestResponse {
  ok: true;
  login: string;
  name: string | null;
}

export interface GitIntegrationConfig {
  platform: 'github';
  account: string;
  token: string;
  autoCommit?: boolean;
  updatedAt: string;
}
