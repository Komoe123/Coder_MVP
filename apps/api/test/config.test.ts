import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig, parseAllowedHosts } from '../src/lib/config.js';

const baseEnv = {
  APP_BASE_URL: 'http://localhost:8080',
  DATABASE_URL: 'postgres://atoms:pg-secret-value@localhost:5432/atoms',
  SESSION_SECRET: 's'.repeat(32),
  BYOK_ALLOWED_HOSTS: 'api.deepseek.com,api.openai.com',
};

function env(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return { ...baseEnv, ...overrides } as NodeJS.ProcessEnv;
}

describe('loadConfig', () => {
  it('合法环境变量 → 填充默认值并解析类型', () => {
    const cfg = loadConfig(env());
    expect(cfg.port).toBe(3000);
    expect(cfg.nodeEnv).toBe('development');
    expect(cfg.logLevel).toBe('info');
    expect(cfg.databasePoolMax).toBe(10);
    expect(cfg.sessionSecret).toHaveLength(32);
  });

  it('缺 SESSION_SECRET → 抛 ConfigError 并指明变量名', () => {
    const e = env({ SESSION_SECRET: undefined });
    expect(() => loadConfig(e)).toThrowError(ConfigError);
    expect(() => loadConfig(e)).toThrowError(/SESSION_SECRET/);
  });

  it('SESSION_SECRET 过短 → 报错', () => {
    expect(() => loadConfig(env({ SESSION_SECRET: 'too-short' }))).toThrowError(/SESSION_SECRET/);
  });

  it('缺 DATABASE_URL 或协议不对 → 报错', () => {
    expect(() => loadConfig(env({ DATABASE_URL: undefined }))).toThrowError(/DATABASE_URL/);
    expect(() => loadConfig(env({ DATABASE_URL: 'mysql://x/y' }))).toThrowError(/DATABASE_URL/);
  });

  it('PORT 非数字或越界 → 报错', () => {
    expect(() => loadConfig(env({ PORT: 'abc' }))).toThrowError(/PORT/);
    expect(() => loadConfig(env({ PORT: '70000' }))).toThrowError(/PORT/);
  });

  it('未配置 BYOK 域名白名单 → 启动 fail-fast（本 MVP 不设平台额度）', () => {
    expect(() => loadConfig(env({ BYOK_ALLOWED_HOSTS: undefined }))).toThrowError(/BYOK_ALLOWED_HOSTS/);
    expect(() => loadConfig(env({ BYOK_ALLOWED_HOSTS: '   ' }))).toThrowError(/BYOK_ALLOWED_HOSTS/);
  });

  it('忽略未声明的多余变量（如已废弃的 PLATFORM_* / 配额变量）', () => {
    const cfg = loadConfig(
      env({
        PLATFORM_API_KEY: 'placeholder',
        PLATFORM_PROVIDER: 'mock',
        PLATFORM_DAILY_BUILD_CAP: '200',
        VISITOR_DAILY_INITIAL: '3',
        TRIAL_ACCESS_CODE: '',
      }),
    );
    expect(cfg.port).toBe(3000);
    expect(cfg.byokAllowedHosts).toEqual(['api.deepseek.com', 'api.openai.com']);
  });

  it('BYOK_ALLOWED_HOSTS 兼容旧版 JSON 数组写法（迁移提示 / 旧 .env）', () => {
    const cfg = loadConfig(
      env({
        BYOK_ALLOWED_HOSTS: JSON.stringify([
          { id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1' },
        ]),
      }),
    );
    expect(cfg.byokAllowedHosts).toEqual(['api.deepseek.com']);
  });

  it('BYOK_ALLOWED_HOSTS 域名格式非法 → 报错', () => {
    expect(() => loadConfig(env({ BYOK_ALLOWED_HOSTS: 'http://' }))).toThrowError(/BYOK_ALLOWED_HOSTS/);
    expect(() => loadConfig(env({ BYOK_ALLOWED_HOSTS: '*.example.com,..' }))).toThrowError(/BYOK_ALLOWED_HOSTS/);
    expect(() => loadConfig(env({ BYOK_ALLOWED_HOSTS: 'bad_host!' }))).toThrowError(/BYOK_ALLOWED_HOSTS/);
  });

  it('报错信息不回显任何变量值（避免把密码 / 密钥打进日志）', () => {
    const secret = 'super-secret-value-should-not-appear-'.repeat(2);
    try {
      loadConfig(env({ DATABASE_URL: 'not-a-url-' + secret, SESSION_SECRET: 's'.repeat(32) }));
      expect.unreachable('应当抛错');
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigError);
      expect((err as Error).message).not.toContain(secret);
    }
  });
});

describe('parseAllowedHosts', () => {
  it('支持逗号 / 空格 / 分号分隔，去重并转小写', () => {
    expect(parseAllowedHosts('API.DeepSeek.com, api.openai.com；api.deepseek.com')).toEqual([
      'api.deepseek.com',
      'api.openai.com',
    ]);
  });

  it('支持 *.example.com 与 * 通配', () => {
    expect(parseAllowedHosts('*.example.com,*')).toEqual(['*.example.com', '*']);
  });

  it('粘贴完整 URL 时只取主机名', () => {
    expect(parseAllowedHosts('https://api.moonshot.cn/v1/')).toEqual(['api.moonshot.cn']);
  });
});
