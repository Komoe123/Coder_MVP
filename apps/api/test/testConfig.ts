import type { AppConfig } from '../src/lib/config.js';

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
    gitAllowedHosts: ['github.com'],
    gitRepoPrefix: 'atoms-',
    gitDefaultVisibility: 'private',
    gitCommitAuthor: 'Atoms Builder <builder@atoms.local>',
    ...overrides,
  };
}

/** 模型解析相关测试用的配置（Base URL 已不设域名白名单） */
export function makeByokTestConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return makeTestConfig(overrides);
}
