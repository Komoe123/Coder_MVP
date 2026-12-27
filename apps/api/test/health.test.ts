import { describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { LOG_REDACT_PATHS, buildApp } from '../src/app.js';
import { InMemoryVisitorsRepo } from '../src/repos/visitors.js';
import { InMemoryProjectsRepo } from '../src/repos/projects.js';

const baseConfig = {
  logLevel: 'silent' as const,
  sessionSecret: 's'.repeat(32),
  appBaseUrl: 'http://localhost:8080',
};

async function makeApp(checkDb: () => Promise<boolean>): Promise<FastifyInstance> {
  return buildApp({
    config: baseConfig,
    checkDb,
    repos: { visitors: new InMemoryVisitorsRepo(), projects: new InMemoryProjectsRepo() },
    logger: false,
  });
}

describe('GET /healthz', () => {
  it('数据库正常 → 200 且 ok=true、checks.db=up', async () => {
    const app = await makeApp(async () => true);
    const res = await app.inject({ method: 'GET', url: '/healthz' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ ok: true, version: '0.1.0', checks: { db: 'up' } });
    expect(typeof body.uptimeMs).toBe('number');
    expect(typeof body.ts).toBe('string');
    expect(res.headers['set-cookie']).toBeUndefined();
    await app.close();
  });

  it('数据库不可用 → 503 且 ok=false、checks.db=down', async () => {
    const app = await makeApp(async () => false);
    const res = await app.inject({ method: 'GET', url: '/healthz' });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ ok: false, checks: { db: 'down' } });
    await app.close();
  });

  it('checkDb 抛异常 → 视为 down 返回 503，而不是 500', async () => {
    const app = await makeApp(async () => {
      throw new Error('connection refused');
    });
    const res = await app.inject({ method: 'GET', url: '/healthz' });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ ok: false, checks: { db: 'down' } });
    await app.close();
  });
});

describe('通用错误处理', () => {
  it('未知路由 → 404 且返回统一 { code: NOT_FOUND, message }', async () => {
    const app = await makeApp(async () => true);
    const res = await app.inject({ method: 'GET', url: '/healthz-not-found' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ code: 'NOT_FOUND' });
    await app.close();
  });

  it('响应带 x-request-id，且不泄露内部堆栈', async () => {
    const app = await makeApp(async () => true);
    const res = await app.inject({ method: 'GET', url: '/healthz-not-found' });
    expect(res.headers['x-request-id']).toBeTruthy();
    expect(res.body).not.toMatch(/stack|at\s+\w+/i);
    await app.close();
  });
});

describe('日志脱敏规则', () => {
  it('覆盖 authorization / cookie / x-byok-key / x-git-token', () => {
    expect(LOG_REDACT_PATHS).toEqual(
      expect.arrayContaining([
        'req.headers.authorization',
        'req.headers.cookie',
        'req.headers["x-byok-key"]',
        'req.headers["x-git-token"]',
      ]),
    );
  });
});
