import type { GitIntegrationConfig } from '@atoms/shared';

/** 一条 BYOK 配置：服务商 + 模型 + API Key（Key 只存在浏览器本机） */
export interface ByokEntry {
  id: string;
  /** 显示名，如「DeepSeek 主力」；留空则用「服务商 · 模型」 */
  name: string;
  providerId: string;
  model: string;
  apiKey: string;
  updatedAt: string;
}

interface ByokStore {
  activeId: string | null;
  entries: ByokEntry[];
}

const BYOK_KEY = 'atoms.byok.v2';
const BYOK_LEGACY_KEY = 'atoms.byok.v1';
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

function newId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  } catch {
    /* ignore */
  }
  return `byok_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function isEntry(v: unknown): v is ByokEntry {
  if (!v || typeof v !== 'object') return false;
  const e = v as Record<string, unknown>;
  return (
    typeof e.id === 'string' &&
    typeof e.providerId === 'string' &&
    typeof e.apiKey === 'string' &&
    typeof e.model === 'string' &&
    e.providerId.length > 0 &&
    e.apiKey.length > 0 &&
    e.model.length > 0
  );
}

function readStore(): ByokStore {
  const raw = safeGet(BYOK_KEY);
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Partial<ByokStore>;
      const entries = Array.isArray(parsed.entries) ? parsed.entries.filter(isEntry) : [];
      const activeId =
        typeof parsed.activeId === 'string' && entries.some((e) => e.id === parsed.activeId)
          ? parsed.activeId
          : (entries[0]?.id ?? null);
      return { activeId, entries };
    } catch {
      /* fall through to legacy */
    }
  }
  // 从旧版单 Key 配置（atoms.byok.v1）自动迁移一次
  const legacyRaw = safeGet(BYOK_LEGACY_KEY);
  if (legacyRaw) {
    try {
      const old = JSON.parse(legacyRaw) as Partial<ByokEntry>;
      if (typeof old.providerId === 'string' && typeof old.apiKey === 'string' && typeof old.model === 'string' && old.apiKey) {
        const entry: ByokEntry = {
          id: newId(),
          name: '',
          providerId: old.providerId,
          model: old.model,
          apiKey: old.apiKey,
          updatedAt: typeof old.updatedAt === 'string' ? old.updatedAt : new Date().toISOString(),
        };
        const store: ByokStore = { activeId: entry.id, entries: [entry] };
        writeStore(store);
        safeRemove(BYOK_LEGACY_KEY);
        return store;
      }
    } catch {
      /* ignore legacy */
    }
  }
  return { activeId: null, entries: [] };
}

function writeStore(store: ByokStore): void {
  safeSet(BYOK_KEY, JSON.stringify(store));
}

export function listByokEntries(): ByokEntry[] {
  return readStore().entries;
}

export function getActiveByok(): ByokEntry | null {
  const store = readStore();
  if (store.entries.length === 0) return null;
  return store.entries.find((e) => e.id === store.activeId) ?? store.entries[0] ?? null;
}

export function setActiveByok(id: string): void {
  const store = readStore();
  if (!store.entries.some((e) => e.id === id)) return;
  writeStore({ ...store, activeId: id });
}

export function addByokEntry(input: { name?: string; providerId: string; model: string; apiKey: string }): ByokEntry {
  const store = readStore();
  const entry: ByokEntry = {
    id: newId(),
    name: (input.name ?? '').trim(),
    providerId: input.providerId,
    model: input.model.trim(),
    apiKey: input.apiKey.trim(),
    updatedAt: new Date().toISOString(),
  };
  const entries = [...store.entries, entry];
  writeStore({ activeId: entry.id, entries });
  return entry;
}

export function updateByokEntry(
  id: string,
  patch: Partial<Pick<ByokEntry, 'name' | 'providerId' | 'model' | 'apiKey'>>,
): ByokEntry | null {
  const store = readStore();
  const idx = store.entries.findIndex((e) => e.id === id);
  const cur = store.entries[idx];
  if (idx < 0 || !cur) return null;
  const next: ByokEntry = {
    ...cur,
    ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
    ...(patch.providerId !== undefined ? { providerId: patch.providerId } : {}),
    ...(patch.model !== undefined ? { model: patch.model.trim() } : {}),
    ...(patch.apiKey !== undefined ? { apiKey: patch.apiKey.trim() } : {}),
    updatedAt: new Date().toISOString(),
  };
  const entries = store.entries.map((e, i) => (i === idx ? next : e));
  writeStore({ ...store, entries });
  return next;
}

export function removeByokEntry(id: string): void {
  const store = readStore();
  const entries = store.entries.filter((e) => e.id !== id);
  const activeId = store.activeId === id ? (entries[0]?.id ?? null) : store.activeId;
  writeStore({ activeId, entries });
}

export function clearByokConfig(): void {
  safeRemove(BYOK_KEY);
  safeRemove(BYOK_LEGACY_KEY);
}

export function hasByokConfig(): boolean {
  return readStore().entries.length > 0;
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

/** 条目的展示名：自定义名称优先，否则「服务商 · 模型」 */
export function entryLabel(entry: ByokEntry, providerLabel?: string): string {
  if (entry.name) return entry.name;
  return `${providerLabel ?? entry.providerId} · ${entry.model}`;
}

/**
 * 生成/迭代请求必须携带的模型请求头（默认用当前选中的配置；可指定某条配置 id）。
 * 未配置 Key 时返回 null，页面应先引导去设置页。
 */
export function buildModelHeaders(entryId?: string): Record<string, string> | null {
  const store = readStore();
  const entry = entryId
    ? (store.entries.find((e) => e.id === entryId) ?? null)
    : (store.entries.find((e) => e.id === store.activeId) ?? store.entries[0] ?? null);
  if (!entry) return null;
  return {
    'X-Byok-Provider': entry.providerId,
    'X-Byok-Model': entry.model,
    'X-Byok-Key': entry.apiKey,
  };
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
