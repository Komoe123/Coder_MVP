/**
 * 前后端共用契约（T1 只放基础常量与健康检查类型，业务类型随 T2+ 增加）。
 */

export const APP_VERSION = '0.1.0';

/** 错误码全集：后端只在 { code, message } 里返回这些值，前端按 code 做文案映射 */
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
  projects: '/api/projects',
} as const;

export interface HealthResponse {
  ok: boolean;
  version: string;
  uptimeMs: number;
  checks: {
    db: 'up' | 'down';
  };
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

export interface SessionBootstrapResponse {
  ok: boolean;
  accessRequired: boolean;
}
