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
  // 必填：MVP 不设平台额度，模型一律走访客自带 API Key。
  // 这里声明允许用户手填的 Base URL 域名白名单（逗号分隔，支持 *.example.com 与 *），同时也是 SSRF 防线。
  BYOK_ALLOWED_HOSTS: optionalStr,
  GIT_ALLOWED_HOSTS: optionalStr,
  GIT_REPO_PREFIX: strWithDefault('atoms-'),
  GIT_DEFAULT_VISIBILITY: z.preprocess(emptyToUndefined, z.enum(['private', 'public']).default('private')),
  GIT_COMMIT_AUTHOR: strWithDefault('Atoms Builder <builder@atoms.local>'),

  // ---- T14 每应用运行时沙箱（Docker 编排） ----
  // 默认开启；没有 Docker socket 时运行时会退化为「仅静态校验、不起容器」
  SANDBOX_ENABLED: z.preprocess(emptyToUndefined, z.enum(['true', 'false']).default('true')),
  DOCKER_SOCKET_PATH: strWithDefault('/var/run/docker.sock'),
  SANDBOX_IMAGE: strWithDefault('atoms-app-runtime:latest'),
  SANDBOX_PORT_BASE: intWithDefault(18100, 1024),
  SANDBOX_MAX_APPS: intWithDefault(8, 1),
  SANDBOX_IDLE_MINUTES: intWithDefault(10, 1),
  SANDBOX_MEMORY_MB: intWithDefault(256, 64),
  SANDBOX_CPUS: z.preprocess(emptyToUndefined, z.coerce.number().min(0.1).max(8).default(0.5)),
  /**
   * 沙箱容器接入的 Docker 网络：
   * 注意：Docker 的 internal 网络**不支持端口发布**（不生成 DNAT 规则，宿主机端口不可达），
   * 而预览必须用「每应用独立宿主端口」，因此默认必须为 false（普通 bridge）。
   * internal=true 仅用于「不暴露端口、只做内网验证」的场景。
   * 平台 api 容器与数据库容器会被自动接入该网络（数据库以 SANDBOX_DB_HOST 为别名），
   * 应用容器即通过 Docker 内嵌 DNS 解析到数据库。
   */
  SANDBOX_NETWORK: strWithDefault('atoms-apps'),
  SANDBOX_NETWORK_INTERNAL: z.preprocess(emptyToUndefined, z.enum(['true', 'false']).default('false')),
  /** 探活方式：true=沙箱网络内按容器名访问（api 容器与沙箱同网络，部署形态）；false=走宿主机端口（api 跑宿主机时） */
  SANDBOX_INTERNAL_PROBE: z.preprocess(emptyToUndefined, z.enum(['true', 'false']).default('true')),
  /** 宿主机上存放应用源码的目录（api 容器需要与宿主机同路径挂载，才能 bind-mount 给应用容器） */
  SANDBOX_HOST_PATH: strWithDefault('/opt/atoms-sandbox'),
  SANDBOX_DB_HOST: strWithDefault('postgres'),
});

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
  /** 允许用户手填的模型 Base URL 主机白名单（小写；可为精确域名、*.suffix 或 *） */
  byokAllowedHosts: string[];
  gitAllowedHosts: string[];
  gitRepoPrefix: string;
  gitDefaultVisibility: 'private' | 'public';
  gitCommitAuthor: string;

  // ---- T14 每应用运行时沙箱 ----
  sandboxEnabled: boolean;
  dockerSocketPath: string;
  sandboxImage: string;
  sandboxPortBase: number;
  sandboxMaxApps: number;
  sandboxIdleMinutes: number;
  sandboxMemoryMb: number;
  sandboxCpus: number;
  sandboxNetwork: string;
  sandboxNetworkInternal: boolean;
  sandboxInternalProbe: boolean;
  sandboxHostPath: string;
  sandboxDbHost: string;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

const HOST_RE = /^(\*|\*\.[a-z0-9.-]+|[a-z0-9.-]+)$/;

function normalizeHostEntry(raw: string): string {
  let value = raw.trim().toLowerCase();
  if (!value) return '';
  // 兼容管理员直接粘贴完整 URL 的写法：只取 hostname
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
    try {
      value = new URL(value).hostname.toLowerCase();
    } catch {
      throw new ConfigError(`[config] BYOK_ALLOWED_HOSTS 中的地址无法解析为域名：${raw}`);
    }
  }
  value = value.replace(/\/+$/, '');
  if (!HOST_RE.test(value) || value.includes('..') || value.startsWith('.') || value.endsWith('.')) {
    throw new ConfigError(`[config] BYOK_ALLOWED_HOSTS 中的域名格式不正确：${raw}`);
  }
  return value;
}

/**
 * 解析 BYOK_ALLOWED_HOSTS：
 * - 推荐写法：逗号分隔域名，如 `api.deepseek.com,api.openai.com`；支持 *.example.com 通配与 *（放开任意公网 https 域名）
 * - 兼容旧版（v0.7）JSON 数组写法：[{"id":"deepseek","label":"DeepSeek","baseUrl":"https://api.deepseek.com/v1"}]
 */
export function parseAllowedHosts(raw: string | undefined): string[] {
  if (!raw || raw.trim() === '') return [];
  const trimmed = raw.trim();
  const out: string[] = [];

  if (trimmed.startsWith('[')) {
    let data: unknown;
    try {
      data = JSON.parse(trimmed);
    } catch {
      throw new ConfigError(
        '[config] BYOK_ALLOWED_HOSTS 格式不正确：请填写逗号分隔的域名（如 api.deepseek.com,api.openai.com）',
      );
    }
    if (!Array.isArray(data)) {
      throw new ConfigError('[config] BYOK_ALLOWED_HOSTS 格式不正确：请填写逗号分隔的域名');
    }
    for (const item of data) {
      const candidate =
        typeof item === 'string'
          ? item
          : item && typeof item === 'object'
            ? String((item as Record<string, unknown>).baseUrl ?? (item as Record<string, unknown>).host ?? '')
            : '';
      if (!candidate.trim()) {
        throw new ConfigError('[config] BYOK_ALLOWED_HOSTS 的旧版 JSON 元素缺少 baseUrl');
      }
      out.push(normalizeHostEntry(candidate));
    }
  } else {
    for (const part of trimmed.split(/[\s,，;；]+/)) {
      if (!part.trim()) continue;
      out.push(normalizeHostEntry(part));
    }
  }

  const unique = [...new Set(out.filter(Boolean))];
  return unique;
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

  const byokAllowedHosts = parseAllowedHosts(e.BYOK_ALLOWED_HOSTS);
  if (byokAllowedHosts.length === 0) {
    throw new ConfigError(
      '[config] 未配置 BYOK_ALLOWED_HOSTS：本 MVP 不提供平台额度，必须至少配置一个允许用户填写的模型接口域名（如 api.deepseek.com）',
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
    byokAllowedHosts,
    gitAllowedHosts,
    gitRepoPrefix: e.GIT_REPO_PREFIX,
    gitDefaultVisibility: e.GIT_DEFAULT_VISIBILITY,
    gitCommitAuthor: e.GIT_COMMIT_AUTHOR,
    sandboxEnabled: e.SANDBOX_ENABLED === 'true',
    dockerSocketPath: e.DOCKER_SOCKET_PATH,
    sandboxImage: e.SANDBOX_IMAGE,
    sandboxPortBase: e.SANDBOX_PORT_BASE,
    sandboxMaxApps: e.SANDBOX_MAX_APPS,
    sandboxIdleMinutes: e.SANDBOX_IDLE_MINUTES,
    sandboxMemoryMb: e.SANDBOX_MEMORY_MB,
    sandboxCpus: e.SANDBOX_CPUS,
    sandboxNetwork: e.SANDBOX_NETWORK,
    sandboxNetworkInternal: e.SANDBOX_NETWORK_INTERNAL === 'true',
    sandboxInternalProbe: e.SANDBOX_INTERNAL_PROBE === 'true',
    sandboxHostPath: e.SANDBOX_HOST_PATH,
    sandboxDbHost: e.SANDBOX_DB_HOST,
  };
}
