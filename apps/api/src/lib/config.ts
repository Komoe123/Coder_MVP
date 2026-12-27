import { z } from 'zod';
import { APP_VERSION } from '@atoms/shared';

const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;

const emptyToUndefined = (v: unknown): unknown =>
  typeof v === 'string' && v.trim() === '' ? undefined : v;
const optionalStr = z.preprocess(emptyToUndefined, z.string().optional());
const intWithDefault = (def: number, min = 0) =>
  z.preprocess(emptyToUndefined, z.coerce.number().int().min(min).default(def));
const strWithDefault = (def: string) => z.preprocess(emptyToUndefined, z.string().default(def));

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).max(65535).default(3000)),
  HOST: z.preprocess(emptyToUndefined, z.string().min(1).default('0.0.0.0')),
  APP_BASE_URL: z
    .string()
    .refine((v) => /^https?:\/\/[^/]+/i.test(v), 'APP_BASE_URL 需以 http:// 或 https:// 开头'),
  DATABASE_URL: z
    .string()
    .refine((v) => /^postgres(ql)?:\/\/.+/i.test(v), 'DATABASE_URL 需为 postgres:// 连接串'),
  DATABASE_POOL_MAX: intWithDefault(10, 1),
  DATABASE_CONNECT_TIMEOUT_MS: intWithDefault(5000, 100),
  SESSION_SECRET: z
    .string()
    .min(32, 'SESSION_SECRET 至少 32 个字符（可用 openssl rand -hex 32 生成）'),
  LOG_LEVEL: z.preprocess(emptyToUndefined, z.enum(LOG_LEVELS).default('info')),

  MAX_CONCURRENT_RUNS: intWithDefault(3, 1),
  IP_HOURLY_RATE_LIMIT: intWithDefault(30, 1),
  TRIAL_ACCESS_CODE: optionalStr,
  // 必填：MVP 不设平台额度，模型一律走访客自带 API Key；这里是允许的服务商白名单（同时也是 SSRF 防线）
  BYOK_ALLOWED_HOSTS: optionalStr,
  GIT_ALLOWED_HOSTS: optionalStr,
  GIT_REPO_PREFIX: strWithDefault('atoms-'),
  GIT_DEFAULT_VISIBILITY: z.preprocess(emptyToUndefined, z.enum(['private', 'public']).default('private')),
  GIT_COMMIT_AUTHOR: strWithDefault('Atoms Builder <builder@atoms.local>'),
});

export interface ByokProviderConfig {
  id: string;
  label: string;
  baseUrl: string;
}

export interface AppConfig {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  host: string;
  appBaseUrl: string;
  databaseUrl: string;
  databasePoolMax: number;
  databaseConnectTimeoutMs: number;
  sessionSecret: string;
  logLevel: (typeof LOG_LEVELS)[number];
  version: string;

  maxConcurrentRuns: number;
  ipHourlyRateLimit: number;
  trialAccessCode?: string;
  byokProviders: ByokProviderConfig[];
  gitAllowedHosts: string[];
  gitRepoPrefix: string;
  gitDefaultVisibility: 'private' | 'public';
  gitCommitAuthor: string;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

export function parseByokProviders(raw: string | undefined): ByokProviderConfig[] {
  if (!raw) return [];
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new ConfigError('[config] BYOK_ALLOWED_HOSTS 需为 JSON 数组，形如 [{"id":"x","label":"X","baseUrl":"https://.../v1"}]');
  }
  if (!Array.isArray(data)) throw new ConfigError('[config] BYOK_ALLOWED_HOSTS 需为 JSON 数组');
  const out: ByokProviderConfig[] = [];
  for (const item of data) {
    if (!item || typeof item !== 'object') throw new ConfigError('[config] BYOK_ALLOWED_HOSTS 元素格式不正确');
    const it = item as Record<string, unknown>;
    const id = typeof it.id === 'string' ? it.id.trim() : '';
    const label = typeof it.label === 'string' ? it.label.trim() : '';
    const baseUrl = typeof it.baseUrl === 'string' ? it.baseUrl.trim() : '';
    if (!id || !label || !/^https:\/\/[^\s/]+/i.test(baseUrl)) {
      throw new ConfigError(`[config] BYOK_ALLOWED_HOSTS 中的 ${id || '(未命名)'} 缺少 id/label 或 baseUrl 不是 https`);
    }
    if (out.some((p) => p.id === id)) {
      throw new ConfigError(`[config] BYOK_ALLOWED_HOSTS 中服务商 id 重复：${id}`);
    }
    out.push({ id, label, baseUrl: baseUrl.replace(/\/+$/, '') });
  }
  return out;
}

/**
 * 读取并校验环境变量：缺必填 / 格式不对时立即抛 ConfigError（启动 fail-fast）。
 * 不打印任何变量值，避免把密码或 Key 写进日志。
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `  - ${issue.path.map(String).join('.') || '(env)'}: ${issue.message}`)
      .join('\n');
    throw new ConfigError(`[config] 环境变量校验失败，请检查 .env：\n${details}`);
  }
  const e = parsed.data;

  const byokProviders = parseByokProviders(e.BYOK_ALLOWED_HOSTS);
  if (byokProviders.length === 0) {
    throw new ConfigError(
      '[config] 未配置 BYOK_ALLOWED_HOSTS：本 MVP 不提供平台额度，必须至少配置一个 OpenAI 兼容服务商（示例见 .env.example）',
    );
  }
  const gitAllowedHosts = (e.GIT_ALLOWED_HOSTS ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  return {
    nodeEnv: e.NODE_ENV,
    port: e.PORT,
    host: e.HOST,
    appBaseUrl: e.APP_BASE_URL,
    databaseUrl: e.DATABASE_URL,
    databasePoolMax: e.DATABASE_POOL_MAX,
    databaseConnectTimeoutMs: e.DATABASE_CONNECT_TIMEOUT_MS,
    sessionSecret: e.SESSION_SECRET,
    logLevel: e.LOG_LEVEL,
    version: APP_VERSION,
    maxConcurrentRuns: e.MAX_CONCURRENT_RUNS,
    ipHourlyRateLimit: e.IP_HOURLY_RATE_LIMIT,
    trialAccessCode: e.TRIAL_ACCESS_CODE,
    byokProviders,
    gitAllowedHosts,
    gitRepoPrefix: e.GIT_REPO_PREFIX,
    gitDefaultVisibility: e.GIT_DEFAULT_VISIBILITY,
    gitCommitAuthor: e.GIT_COMMIT_AUTHOR,
  };
}
