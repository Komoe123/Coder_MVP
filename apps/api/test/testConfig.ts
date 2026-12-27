import type { AppConfig } from '../src/lib/config.js';

const DEEPSEEK = { id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1' };

/** 单测用完整配置（不依赖真实环境变量） */
export function makeTestConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    nodeEnv: 'test',
    port: 3000,
    host: '0.0.0.0',
    appBaseUrl: 'http://localhost:8080',
    databaseUrl: 'postgres://atoms:test@localhost:5432/atoms',
    databasePoolMax: 10,
    databaseConnectTimeoutMs: 5000,
    sessionSecret: 's'.repeat(32),
    logLevel: 'silent',
    version: '0.1.0',
    maxConcurrentRuns: 3,
    ipHourlyRateLimit: 30,
    trialAccessCode: undefined,
    byokProviders: [],
    gitAllowedHosts: ['github.com'],
    gitRepoPrefix: 'atoms-',
    gitDefaultVisibility: 'private',
    gitCommitAuthor: 'Atoms Builder <builder@atoms.local>',
    ...overrides,
  };
}

/** 带一个可用 BYOK 服务商的配置（用于模型解析相关测试） */
export function makeByokTestConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return makeTestConfig({ byokProviders: [DEEPSEEK], ...overrides });
}
