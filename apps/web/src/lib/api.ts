import type {
  ApiError,
  ByokTestResponse,
  CreateProjectInput,
  GenerationRunDto,
  GitPushRequest,
  GitPushResult,
  GitTestResponse,
  HealthResponse,
  Project,
  ProjectListResponse,
  ProjectVersionDto,
  PublishResponse,
  SandboxInfo,
  SessionBootstrapResponse,
  SpecRunResponse,
  VersionsResponse,
} from '@atoms/shared';
import { API_PATHS } from '@atoms/shared';

export type HealthState =
  | { status: 'loading' }
  | { status: 'unreachable' }
  | { status: 'degraded'; body: HealthResponse }
  | { status: 'ok'; body: HealthResponse };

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

async function rawFetch(path: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(path, {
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
}

async function submitAccessCode(code: string): Promise<boolean> {
  try {
    const res = await rawFetch(API_PATHS.accessCode, { method: 'POST', body: JSON.stringify({ code }) });
    return res.ok;
  } catch {
    return false;
  }
}

async function request<T>(path: string, init?: RequestInit, retried = false): Promise<T> {
  const res = await rawFetch(path, init);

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
    const code = err.code ?? 'INTERNAL';
    const message = err.message ?? `请求失败（HTTP ${res.status}）`;

    // 试用访问码：弹窗输入一次，成功后自动重试原请求
    if (code === 'ACCESS_CODE_REQUIRED' && !retried && typeof window !== 'undefined') {
      const input = window.prompt('请输入试用访问码');
      if (input && (await submitAccessCode(input.trim()))) {
        return request<T>(path, init, true);
      }
    }
    throw new ApiRequestError(code, message, res.status);
  }
  return data as T;
}

/**
 * 探活：只要拿到合法 JSON 就说明 API 可达；是否健康由 body.ok 决定。
 */
export async function fetchHealth(signal?: AbortSignal): Promise<HealthState> {
  try {
    const res = await fetch(API_PATHS.health, { headers: { Accept: 'application/json' }, signal });
    const body = (await res.json()) as HealthResponse;
    if (body && body.ok === true && body.checks?.db === 'up') return { status: 'ok', body };
    return { status: 'degraded', body };
  } catch {
    return { status: 'unreachable' };
  }
}

// ---------------- 会话 / 项目 ----------------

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

// ---------------- 生成运行 ----------------

export function startSpec(projectId: string, headers: Record<string, string> = {}): Promise<SpecRunResponse> {
  return request<SpecRunResponse>(`/api/projects/${encodeURIComponent(projectId)}/spec`, {
    method: 'POST',
    headers,
  });
}

export function confirmRun(runId: string): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(`/api/runs/${encodeURIComponent(runId)}/confirm`, { method: 'POST' });
}

export function iterateProject(
  projectId: string,
  instruction: string,
  headers: Record<string, string> = {},
): Promise<SpecRunResponse> {
  return request<SpecRunResponse>(`/api/projects/${encodeURIComponent(projectId)}/iterate`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ instruction }),
  });
}

export function getRun(runId: string): Promise<GenerationRunDto> {
  return request<GenerationRunDto>(`/api/runs/${encodeURIComponent(runId)}`);
}

export async function getLatestRun(projectId: string): Promise<GenerationRunDto | null> {
  const res = await request<{ data: GenerationRunDto | null }>(
    `/api/projects/${encodeURIComponent(projectId)}/runs/latest`,
  );
  return res.data;
}

export function cancelRun(runId: string): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(`/api/runs/${encodeURIComponent(runId)}/cancel`, { method: 'POST' });
}

// ---------------- 版本 ----------------

export async function listVersions(projectId: string): Promise<ProjectVersionDto[]> {
  const res = await request<VersionsResponse>(`/api/projects/${encodeURIComponent(projectId)}/versions`);
  return res.data;
}

export async function getCurrentVersion(projectId: string): Promise<ProjectVersionDto | null> {
  try {
    return await request<ProjectVersionDto>(`/api/projects/${encodeURIComponent(projectId)}/versions/current`);
  } catch (err) {
    if (err instanceof ApiRequestError && err.status === 404) return null;
    throw err;
  }
}

export function rollbackProject(projectId: string, versionNo: number): Promise<ProjectVersionDto> {
  return request<ProjectVersionDto>(`/api/projects/${encodeURIComponent(projectId)}/rollback`, {
    method: 'POST',
    body: JSON.stringify({ versionNo }),
  });
}

// ---------------- 发布 ----------------

export function publishProject(projectId: string): Promise<PublishResponse> {
  return request<PublishResponse>(`/api/projects/${encodeURIComponent(projectId)}/publish`, { method: 'POST' });
}

export function unpublishProject(projectId: string): Promise<void> {
  return request<void>(`/api/projects/${encodeURIComponent(projectId)}/publish`, { method: 'DELETE' });
}

// ---------------- 应用运行时沙箱（T15：独立容器 + 独立端口预览） ----------------

export interface SandboxStartResponse {
  ok: boolean;
  error: string | null;
  sandbox: SandboxInfo;
}

export function getSandbox(projectId: string): Promise<SandboxInfo> {
  return request<SandboxInfo>(`/api/projects/${encodeURIComponent(projectId)}/sandbox`);
}

export function startSandbox(projectId: string): Promise<SandboxStartResponse> {
  return request<SandboxStartResponse>(`/api/projects/${encodeURIComponent(projectId)}/sandbox/start`, {
    method: 'POST',
  });
}

export function stopSandbox(projectId: string): Promise<{ ok: boolean; sandbox: SandboxInfo }> {
  return request<{ ok: boolean; sandbox: SandboxInfo }>(`/api/projects/${encodeURIComponent(projectId)}/sandbox/stop`, {
    method: 'POST',
  });
}

// ---------------- BYOK / Git ----------------

export function byokTest(headers: Record<string, string>): Promise<ByokTestResponse> {
  return request<ByokTestResponse>(API_PATHS.byokTest, { method: 'POST', headers });
}

export function gitTest(headers: Record<string, string>): Promise<GitTestResponse> {
  return request<GitTestResponse>(API_PATHS.gitTest, { method: 'POST', headers });
}

export function gitPush(
  projectId: string,
  input: GitPushRequest,
  headers: Record<string, string>,
): Promise<GitPushResult> {
  return request<GitPushResult>(`/api/projects/${encodeURIComponent(projectId)}/git/push`, {
    method: 'POST',
    headers,
    body: JSON.stringify(input),
  });
}
