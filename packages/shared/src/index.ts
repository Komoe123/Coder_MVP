export const APP_VERSION = '0.1.0';

export const ERROR_CODES = [
  'ACCESS_CODE_REQUIRED',
  'QUOTA_EXCEEDED',
  'QUOTA_GLOBAL_EXCEEDED',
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

export interface ModelModeInfo {
  id: 'platform' | 'byok';
  label: string;
}

export interface ByokProviderInfo {
  id: string;
  label: string;
}

export interface SessionBootstrapResponse {
  ok: boolean;
  accessRequired: boolean;
  quota: {
    visitorDailyInitial: number;
    visitorDailyIterate: number;
    platformDailyCap: number;
  };
  modelModes: ModelModeInfo[];
  byokProviders: ByokProviderInfo[];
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

export interface BuildPlan {
  files: Array<{ path: 'index.html' | 'styles.css' | 'app.js'; role: string }>;
  routing: 'hash' | 'single-view';
  stateShape: Record<string, unknown>;
  storeKeys: string[];
  domContract: Array<{ id: string; purpose: string }>;
  interactions: string[];
}

export type RunKind = 'initial' | 'iterate';
export type RunStatus = 'queued' | 'running' | 'awaiting_confirm' | 'succeeded' | 'failed' | 'cancelled';
export type KeySource = 'platform' | 'byok';

export type BuildEvent =
  | { type: 'run_status'; status: RunStatus; position?: number }
  | { type: 'stage_started'; stage: 'spec' | 'plan' | 'code' | 'review' | 'iterate'; file?: string }
  | { type: 'delta'; stage: 'spec' | 'plan' | 'code' | 'iterate'; file?: string; text: string }
  | { type: 'stage_done'; stage: string; summary?: string }
  | { type: 'spec_ready'; spec: BuildSpec }
  | { type: 'file_done'; path: string; bytes: number }
  | { type: 'repair'; round: number; issues: string[] }
  | { type: 'failed'; code: ErrorCode; message: string };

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
