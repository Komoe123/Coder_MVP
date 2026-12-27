import { z } from 'zod';
import { APP_VERSION } from '@atoms/shared';

const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  HOST: z.string().min(1).default('0.0.0.0'),
  APP_BASE_URL: z
    .string()
    .refine((v) => /^https?:\/\/[^/]+/i.test(v), 'APP_BASE_URL 需以 http:// 或 https:// 开头'),
  DATABASE_URL: z
    .string()
    .refine((v) => /^postgres(ql)?:\/\/.+/i.test(v), 'DATABASE_URL 需为 postgres:// 连接串'),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  DATABASE_CONNECT_TIMEOUT_MS: z.coerce.number().int().min(100).max(60000).default(5000),
  SESSION_SECRET: z
    .string()
    .min(32, 'SESSION_SECRET 至少 32 个字符（可用 openssl rand -hex 32 生成）'),
  LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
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
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

/**
 * 读取并校验环境变量：缺必填 / 格式不对时立即抛 ConfigError（启动 fail-fast）。
 * 不打印任何变量值，避免把密码或 Key 写进日志。
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `  - ${issue.path.join('.') || '(env)'}: ${issue.message}`)
      .join('\n');
    throw new ConfigError(`[config] 环境变量校验失败，请检查 .env：\n${details}`);
  }
  const e = parsed.data;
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
  };
}
