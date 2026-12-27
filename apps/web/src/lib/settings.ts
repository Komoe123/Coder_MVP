import type { GitIntegrationConfig } from '@atoms/shared';

/** 一条 BYOK 配置：Base URL + 模型 + API Key（Key 只存在浏览器本机） */
export interface ByokEntry {
  id: string;
  /** 显示名，如「DeepSeek 主力」；留空则用「域名 · 模型」 */
  name: string;
  /** 手填的 OpenAI 兼容接口地址，例如 https://api.deepseek.com/v1 */
  baseUrl: string;
  model: string;
  apiKey: string;
  updatedAt: string;
}

interface ByokStore {
  activeId: string | null;
  entries: ByokEntry[];
}

const BYOK_KEY = 'atoms.byok.v3';
const BYOK_LEGACY_V2 = 'atoms.byok.v2';
const BYOK_LEGACY_V1 = 'atoms.byok.v1';
const GIT_KEY = 'atoms.git.v1';

/** 旧版（下拉选服务商）的 providerId → 默认 Base URL，用于自动迁移本机已保存的配置 */
const LEGACY_PROVIDER_BASE_URLS: Record<string, string> = {
  deepseek: 'https://api.deepseek.com/v1',
  openai: 'https://api.openai.com/v1',
  openrouter: 'https://openrouter.ai/api/v1',
  siliconflow: 'https://api.siliconflow.cn/v1',
  moonshot: 'https://api.moonshot.cn/v1',
};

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

/** 规范化 Base URL：去首尾空格、补 https://、去掉末尾斜杠 */
export function normalizeBaseUrl(raw: string): string {
  let v = raw.trim();
  if (!v) return '';
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(v)) v = `https://${v}`;
  return v.replace(/\/+$/, '');
}

/** 取 Base URL 的主机名（展示用），解析失败返回空串 */
export function baseUrlHost(baseUrl: string): string {
  try {
    return new URL(normalizeBaseUrl(baseUrl)).hostname.toLowerCase();
  } catch {
    return '';
  }
}

/** 前端预校验：与后端 validateByokBaseUrl 同口径，提交前先给出可读提示 */
export function validateBaseUrlInput(
  raw: string,
  allowedHosts: readonly string[],
): { ok: true; baseUrl: string } | { ok: false; message: string } {
  const baseUrl = normalizeBaseUrl(raw);
  if (!baseUrl) return { ok: false, message: '请填写 Base URL，例如 https://api.deepseek.com/v1' };
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    return { ok: false, message: 'Base URL 格式不正确，应为 https://域名/路径' };
  }
  if (url.protocol !== 'https:') return { ok: false, message: 'Base URL 必须以 https:// 开头' };
  if (url.username || url.password) return { ok: false, message: 'Base URL 不能包含账号或密码' };
  if (url.search || url.hash) return { ok: false, message: 'Base URL 不能带查询参数或 # 锚点' };
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (!host) return { ok: false, message: 'Base URL 缺少域名' };
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':')) {
    return { ok: false, message: 'Base URL 不能直接使用 IP 地址，请填写域名' };
  }
  if (allowedHosts.length > 0 && !isHostAllowed(host, allowedHosts)) {
    return { ok: false, message: `域名 ${host} 不在平台允许的列表内（联系部署者加入 BYOK_ALLOWED_HOSTS）` };
  }
  return { ok: true, baseUrl: `${url.origin}${url.pathname.replace(/\/+$/, '')}` };
}

/** 与后端 isHostAllowed 一致：精确域名 / *.example.com / * */
export function isHostAllowed(host: string, allowed: readonly string[]): boolean {
  const h = host.toLowerCase();
  return allowed.some((ruleRaw) => {
    const rule = ruleRaw.trim().toLowerCase();
    if (!rule) return false;
    if (rule === '*') return true;
    if (rule.startsWith('*.')) {
      const suffix = rule.slice(2);
      return h === suffix || h.endsWith(`.${suffix}`);
    }
    return h === rule;
  });
}

function isEntry(v: unknown): v is ByokEntry {
  if (!v || typeof v !== 'object') return false;
  const e = v as Record<string, unknown>;
  return (
    typeof e.id === 'string' &&
    typeof e.baseUrl === 'string' &&
    typeof e.apiKey === 'string' &&
    typeof e.model === 'string' &&
    e.baseUrl.length > 0 &&
    e.apiKey.length > 0 &&
    e.model.length > 0
  );
}

function sanitizeEntry(e: ByokEntry): ByokEntry {
  return {
    id: e.id,
    name: typeof e.name === 'string' ? e.name : '',
    baseUrl: normalizeBaseUrl(e.baseUrl),
    model: e.model.trim(),
    apiKey: e.apiKey.trim(),
    updatedAt: typeof e.updatedAt === 'string' && e.updatedAt ? e.updatedAt : new Date().toISOString(),
  };
}

function readStore(): ByokStore {
  const raw = safeGet(BYOK_KEY);
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Partial<ByokStore>;
      const entries = Array.isArray(parsed.entries) ? parsed.entries.filter(isEntry).map(sanitizeEntry) : [];
      const activeId =
        typeof parsed.activeId === 'string' && entries.some((e) => e.id === parsed.activeId)
          ? parsed.activeId
          : (entries[0]?.id ?? null);
      return { activeId, entries };
    } catch {
      /* fall through to legacy */
    }
  }
  // 旧版 v2（服务商下拉 + 多个 Key）自动迁移：按内置映射补出 Base URL
  const v2Raw = safeGet(BYOK_LEGACY_V2);
  if (v2Raw) {
    try {
      const old = JSON.parse(v2Raw) as { activeId?: string | null; entries?: Array<Partial<ByokEntry> & { providerId?: string }> };
      const entries: ByokEntry[] = [];
      for (const item of Array.isArray(old.entries) ? old.entries : []) {
        if (!item || typeof item.apiKey !== 'string' || !item.apiKey || typeof item.model !== 'string' || !item.model) continue;
        const baseUrl =
          typeof item.baseUrl === 'string' && item.baseUrl
            ? normalizeBaseUrl(item.baseUrl)
            : (LEGACY_PROVIDER_BASE_URLS[item.providerId ?? ''] ?? '');
        if (!baseUrl) continue;
        entries.push(
          sanitizeEntry({
            id: typeof item.id === 'string' && item.id ? item.id : newId(),
            name: typeof item.name === 'string' ? item.name : '',
            baseUrl,
            model: item.model,
            apiKey: item.apiKey,
            updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : new Date().toISOString(),
          }),
        );
      }
      if (entries.length > 0) {
        const activeId =
          typeof old.activeId === 'string' && entries.some((e) => e.id === old.activeId) ? old.activeId : (entries[0]?.id ?? null);
        const store: ByokStore = { activeId, entries };
        writeStore(store);
        safeRemove(BYOK_LEGACY_V2);
        safeRemove(BYOK_LEGACY_V1);
        return store;
      }
    } catch {
      /* ignore legacy v2 */
    }
  }
  // 更早的 v1（单 Key）
  const v1Raw = safeGet(BYOK_LEGACY_V1);
  if (v1Raw) {
    try {
      const old = JSON.parse(v1Raw) as Partial<ByokEntry> & { providerId?: string };
      const baseUrl =
        typeof old.baseUrl === 'string' && old.baseUrl
          ? normalizeBaseUrl(old.baseUrl)
          : (LEGACY_PROVIDER_BASE_URLS[old.providerId ?? ''] ?? '');
      if (baseUrl && typeof old.apiKey === 'string' && old.apiKey && typeof old.model === 'string' && old.model) {
        const entry = sanitizeEntry({
          id: newId(),
          name: '',
          baseUrl,
          model: old.model,
          apiKey: old.apiKey,
          updatedAt: typeof old.updatedAt === 'string' ? old.updatedAt : new Date().toISOString(),
        });
        const store: ByokStore = { activeId: entry.id, entries: [entry] };
        writeStore(store);
        safeRemove(BYOK_LEGACY_V1);
        return store;
      }
    } catch {
      /* ignore legacy v1 */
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

export function addByokEntry(input: { name?: string; baseUrl: string; model: string; apiKey: string }): ByokEntry {
  const store = readStore();
  const entry: ByokEntry = {
    id: newId(),
    name: (input.name ?? '').trim(),
    baseUrl: normalizeBaseUrl(input.baseUrl),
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
  patch: Partial<Pick<ByokEntry, 'name' | 'baseUrl' | 'model' | 'apiKey'>>,
): ByokEntry | null {
  const store = readStore();
  const idx = store.entries.findIndex((e) => e.id === id);
  const cur = store.entries[idx];
  if (idx < 0 || !cur) return null;
  const next: ByokEntry = {
    ...cur,
    ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
    ...(patch.baseUrl !== undefined ? { baseUrl: normalizeBaseUrl(patch.baseUrl) } : {}),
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
  safeRemove(BYOK_LEGACY_V2);
  safeRemove(BYOK_LEGACY_V1);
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

/** 条目的展示名：自定义名称优先，否则「域名 · 模型」 */
export function entryLabel(entry: ByokEntry): string {
  if (entry.name) return entry.name;
  return `${baseUrlHost(entry.baseUrl) || entry.baseUrl} · ${entry.model}`;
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
    'X-Byok-Base-Url': entry.baseUrl,
    'X-Byok-Model': entry.model,
    'X-Byok-Key': entry.apiKey,
  };
}

export function buildByokTestHeaders(baseUrl: string, model: string, apiKey: string): Record<string, string> {
  return { 'X-Byok-Base-Url': normalizeBaseUrl(baseUrl), 'X-Byok-Model': model.trim(), 'X-Byok-Key': apiKey.trim() };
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
