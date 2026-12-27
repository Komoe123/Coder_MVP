import type { GitIntegrationConfig } from '@atoms/shared';

export type ModelMode = 'platform' | 'byok';

export interface ByokConfig {
  providerId: string;
  apiKey: string;
  model: string;
  updatedAt: string;
}

const MODE_KEY = 'atoms.mode.v1';
const BYOK_KEY = 'atoms.byok.v1';
const GIT_KEY = 'atoms.git.v1';

function safeGet(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSet(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* 浏览器禁用存储时静默失败 */
  }
}

function safeRemove(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

export function getModelMode(): ModelMode {
  return safeGet(MODE_KEY) === 'byok' ? 'byok' : 'platform';
}

export function setModelMode(mode: ModelMode): void {
  safeSet(MODE_KEY, mode);
}

export function getByokConfig(): ByokConfig | null {
  const raw = safeGet(BYOK_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<ByokConfig>;
    if (typeof parsed.providerId === 'string' && typeof parsed.apiKey === 'string' && typeof parsed.model === 'string' && parsed.apiKey) {
      return {
        providerId: parsed.providerId,
        apiKey: parsed.apiKey,
        model: parsed.model,
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
      };
    }
  } catch {
    /* ignore */
  }
  return null;
}

export function saveByokConfig(input: { providerId: string; apiKey: string; model: string }): ByokConfig {
  const cfg: ByokConfig = { ...input, updatedAt: new Date().toISOString() };
  safeSet(BYOK_KEY, JSON.stringify(cfg));
  return cfg;
}

export function clearByokConfig(): void {
  safeRemove(BYOK_KEY);
}

export function getGitConfig(): GitIntegrationConfig | null {
  const raw = safeGet(GIT_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<GitIntegrationConfig>;
    if (parsed.platform === 'github' && typeof parsed.account === 'string' && typeof parsed.token === 'string' && parsed.token) {
      return {
        platform: 'github',
        account: parsed.account,
        token: parsed.token,
        autoCommit: Boolean(parsed.autoCommit),
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
      };
    }
  } catch {
    /* ignore */
  }
  return null;
}

export function saveGitConfig(input: { account: string; token: string; autoCommit?: boolean }): GitIntegrationConfig {
  const cfg: GitIntegrationConfig = {
    platform: 'github',
    account: input.account,
    token: input.token,
    autoCommit: Boolean(input.autoCommit),
    updatedAt: new Date().toISOString(),
  };
  safeSet(GIT_KEY, JSON.stringify(cfg));
  return cfg;
}

export function clearGitConfig(): void {
  safeRemove(GIT_KEY);
}

/** 界面只显示脱敏形式（前 3 后 4） */
export function maskKey(secret: string): string {
  if (!secret) return '';
  if (secret.length <= 8) return '••••••••';
  return `${secret.slice(0, 3)}••••${secret.slice(-4)}`;
}

/** 生成/迭代请求要带的模型请求头（平台模式为空对象） */
export function buildModelHeaders(): Record<string, string> {
  if (getModelMode() === 'byok') {
    const cfg = getByokConfig();
    if (cfg) {
      return {
        'X-Key-Source': 'byok',
        'X-Byok-Provider': cfg.providerId,
        'X-Byok-Model': cfg.model,
        'X-Byok-Key': cfg.apiKey,
      };
    }
  }
  return {};
}

export function buildByokTestHeaders(providerId: string, model: string, apiKey: string): Record<string, string> {
  return { 'X-Byok-Provider': providerId, 'X-Byok-Model': model, 'X-Byok-Key': apiKey };
}

export function buildGitHeaders(cfg?: { platform?: string; account: string; token: string } | null): Record<string, string> | null {
  const c = cfg ?? getGitConfig();
  if (!c || !c.account || !c.token) return null;
  return {
    'X-Git-Platform': c.platform ?? 'github',
    'X-Git-Account': c.account,
    'X-Git-Token': c.token,
  };
}
