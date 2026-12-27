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
    platform: {
      mode: 'mock',
      label: '内置演示引擎',
      defaultModel: 'mock-builder-v1',
      allowedModels: ['mock-builder-v1'],
    },
    maxConcurrentRuns: 3,
    platformDailyBuildCap: 200,
    visitorDailyInitial: 3,
    visitorDailyIterate: 10,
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
