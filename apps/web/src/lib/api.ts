import type {
  ApiError,
  CreateProjectInput,
  HealthResponse,
  Project,
  ProjectListResponse,
  SessionBootstrapResponse,
} from '@atoms/shared';
import { API_PATHS } from '@atoms/shared';

export type HealthState =
  | { status: 'loading' }
  | { status: 'unreachable' }
  | { status: 'degraded'; body: HealthResponse }
  | { status: 'ok'; body: HealthResponse };

/** 统一的业务错误：code 来自服务端 { code, message } */
export class ApiRequestError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status: number) {
    super(message);
    this.name = 'ApiRequestError';
    this.code = code;
    this.status = status;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      credentials: 'same-origin',
      ...init,
      headers: {
        Accept: 'application/json',
        ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
        ...(init?.headers ?? {}),
      },
    });
  } catch {
    throw new ApiRequestError('NETWORK_ERROR', '无法连接服务，请检查网络或稍后重试', 0);
  }

  if (res.status === 204) return undefined as T;

  const text = await res.text();
  let data: unknown;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = undefined;
    }
  }

  if (!res.ok) {
    const err = (data ?? {}) as Partial<ApiError>;
    throw new ApiRequestError(err.code ?? 'INTERNAL', err.message ?? `请求失败（HTTP ${res.status}）`, res.status);
  }
  return data as T;
}

/**
 * 探活：只要拿到合法 JSON 就说明 API 可达；是否健康由 body.ok 决定。
 * 不抛异常，失败归类为 unreachable，供首页直接渲染状态。
 */
export async function fetchHealth(signal?: AbortSignal): Promise<HealthState> {
  try {
    const res = await fetch(API_PATHS.health, {
      headers: { Accept: 'application/json' },
      signal,
    });
    const body = (await res.json()) as HealthResponse;
    if (body && body.ok === true && body.checks?.db === 'up') {
      return { status: 'ok', body };
    }
    return { status: 'degraded', body };
  } catch {
    return { status: 'unreachable' };
  }
}

export function bootstrapSession(): Promise<SessionBootstrapResponse> {
  return request<SessionBootstrapResponse>(API_PATHS.sessionBootstrap, { method: 'POST' });
}

export async function listProjects(): Promise<Project[]> {
  const res = await request<ProjectListResponse>(API_PATHS.projects);
  return res.data;
}

export function createProject(input: CreateProjectInput): Promise<Project> {
  return request<Project>(API_PATHS.projects, { method: 'POST', body: JSON.stringify(input) });
}

export function getProject(id: string): Promise<Project> {
  return request<Project>(`${API_PATHS.projects}/${encodeURIComponent(id)}`);
}

export function updateProjectTitle(id: string, title: string): Promise<Project> {
  return request<Project>(`${API_PATHS.projects}/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify({ title }),
  });
}

export function deleteProject(id: string): Promise<void> {
  return request<void>(`${API_PATHS.projects}/${encodeURIComponent(id)}`, { method: 'DELETE' });
}
