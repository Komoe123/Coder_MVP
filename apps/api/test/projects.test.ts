import { describe, expect, it } from 'vitest';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { buildApp } from '../src/app.js';
import { InMemoryVisitorsRepo } from '../src/repos/visitors.js';
import { InMemoryProjectsRepo } from '../src/repos/projects.js';
import { hashVisitorToken } from '../src/lib/session.js';
import { makeTestConfig } from './testConfig.js';

interface TestCtx {
  app: FastifyInstance;
  visitors: InMemoryVisitorsRepo;
  projects: InMemoryProjectsRepo;
}

async function makeApp(opts: { appBaseUrl?: string } = {}): Promise<TestCtx> {
  const visitors = new InMemoryVisitorsRepo();
  const projects = new InMemoryProjectsRepo();
  const app = await buildApp({
    config: makeTestConfig({ appBaseUrl: opts.appBaseUrl ?? 'http://localhost:8080' }),
    checkDb: async () => true,
    repos: { visitors, projects },
    logger: false,
  });
  return { app, visitors, projects };
}

/** 从响应里取出 vsid Cookie，拼成后续请求的 Cookie 头 */
function cookieOf(res: LightMyRequestResponse): string {
  const raw = res.headers['set-cookie'];
  const first = Array.isArray(raw) ? raw[0] : raw;
  const match = /^vsid=([^;]+)/.exec(String(first ?? ''));
  if (!match) throw new Error('响应未签发 vsid Cookie');
  return `vsid=${match[1]}`;
}

const IDEA = '帮我做一个社区咖啡店官网，有菜单和预约表单';

describe('访客会话（Cookie）', () => {
  it('首次 /api 请求自动签发 vsid：HttpOnly / SameSite=Lax / Path=/ / 180 天；HTTP 下不带 Secure', async () => {
    const { app } = await makeApp();
    const res = await app.inject({ method: 'POST', url: '/api/projects', payload: { idea: IDEA } });
    expect(res.statusCode).toBe(201);
    const raw = String(res.headers['set-cookie']);
    expect(raw).toMatch(/^vsid=[0-9a-f]{64};/);
    expect(raw).toContain('HttpOnly');
    expect(raw).toContain('SameSite=Lax');
    expect(raw).toContain('Path=/');
    expect(raw).toContain('Max-Age=15552000');
    expect(raw).not.toContain('Secure');
    await app.close();
  });

  it('对外地址为 https 时 Cookie 带 Secure', async () => {
    const { app } = await makeApp({ appBaseUrl: 'https://atoms.example.com' });
    const res = await app.inject({ method: 'POST', url: '/api/session/bootstrap' });
    expect(res.statusCode).toBe(200);
    expect(String(res.headers['set-cookie'])).toContain('Secure');
    await app.close();
  });

  it('数据库只存令牌的 sha256 哈希，不存明文 Cookie', async () => {
    const { app, visitors } = await makeApp();
    const res = await app.inject({ method: 'POST', url: '/api/projects', payload: { idea: IDEA } });
    const token = cookieOf(res).slice('vsid='.length);
    const hash = hashVisitorToken(token);
    // 用哈希查得到访客、用明文查不到 —— 说明入库的是哈希
    expect(await visitors.findIdByTokenHash(hash)).toBeTruthy();
    expect(await visitors.findIdByTokenHash(token)).toBeNull();
    await app.close();
  });

  it('携带有效 Cookie 的后续请求复用同一访客，不再重复下发 Cookie', async () => {
    const { app } = await makeApp();
    const first = await app.inject({ method: 'POST', url: '/api/projects', payload: { idea: IDEA } });
    const cookie = cookieOf(first);
    const second = await app.inject({
      method: 'GET',
      url: '/api/projects',
      headers: { cookie },
    });
    expect(second.statusCode).toBe(200);
    expect(second.headers['set-cookie']).toBeUndefined();
    await app.close();
  });

  it('POST /api/session/bootstrap → { ok: true, accessRequired: false, byokRequired: true }；/healthz 不签发 Cookie', async () => {
    const { app } = await makeApp();
    const boot = await app.inject({ method: 'POST', url: '/api/session/bootstrap' });
    expect(boot.statusCode).toBe(200);
    expect(boot.json()).toEqual({
      ok: true,
      accessRequired: false,
      byokRequired: true,
    });
    const bootCookie = cookieOf(boot);
    const health = await app.inject({ method: 'GET', url: '/healthz' });
    expect(health.headers['set-cookie']).toBeUndefined();
    await app.close();
  });
});

describe('项目 CRUD', () => {
  it('创建项目：返回 201 与默认字段（标题从想法派生、状态 draft、版本 0）', async () => {
    const { app } = await makeApp();
    const res = await app.inject({ method: 'POST', url: '/api/projects', payload: { idea: IDEA } });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body).toMatchObject({
      idea: IDEA,
      status: 'draft',
      currentVersion: 0,
    });
    expect(body.title.length).toBeGreaterThan(0);
    expect(body.title.length).toBeLessThanOrEqual(24);
    expect(typeof body.id).toBe('string');
    expect(new Date(body.createdAt).toString()).not.toBe('Invalid Date');
    await app.close();
  });

  it('创建项目：可显式指定标题；尾部标点会被去掉后派生标题', async () => {
    const { app } = await makeApp();
    const withTitle = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { idea: IDEA, title: '咖啡店官网' },
    });
    expect(withTitle.json().title).toBe('咖啡店官网');

    const derived = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { idea: '做一个记账本。\n支持分类统计' },
    });
    expect(derived.json().title).toBe('做一个记账本');
    await app.close();
  });

  it('列表只返回当前访客自己的项目，按更新时间倒序', async () => {
    const { app } = await makeApp();
    const a = await app.inject({ method: 'POST', url: '/api/projects', payload: { idea: IDEA } });
    const cookieA = cookieOf(a);
    const b = await app.inject({ method: 'POST', url: '/api/projects', payload: { idea: '做一个待办清单工具' } });
    const cookieB = cookieOf(b);

    const listA = await app.inject({ method: 'GET', url: '/api/projects', headers: { cookie: cookieA } });
    expect(listA.json().data).toHaveLength(1);
    expect(listA.json().data[0].id).toBe(a.json().id);

    const listB = await app.inject({ method: 'GET', url: '/api/projects', headers: { cookie: cookieB } });
    expect(listB.json().data).toHaveLength(1);
    expect(listB.json().data[0].id).toBe(b.json().id);
    await app.close();
  });

  it('越权访问：B 读 / 改 / 删 A 的项目一律 404', async () => {
    const { app } = await makeApp();
    const a = await app.inject({ method: 'POST', url: '/api/projects', payload: { idea: IDEA } });
    const cookieA = cookieOf(a);
    const projectId = a.json().id;
    const b = await app.inject({ method: 'POST', url: '/api/projects', payload: { idea: '做一个待办清单工具' } });
    const cookieB = cookieOf(b);

    const readB = await app.inject({ method: 'GET', url: `/api/projects/${projectId}`, headers: { cookie: cookieB } });
    expect(readB.statusCode).toBe(404);
    expect(readB.json().code).toBe('NOT_FOUND');

    const patchB = await app.inject({
      method: 'PATCH',
      url: `/api/projects/${projectId}`,
      headers: { cookie: cookieB },
      payload: { title: '恶意改名' },
    });
    expect(patchB.statusCode).toBe(404);

    const delB = await app.inject({ method: 'DELETE', url: `/api/projects/${projectId}`, headers: { cookie: cookieB } });
    expect(delB.statusCode).toBe(404);

    // A 的项目未被破坏
    const readA = await app.inject({ method: 'GET', url: `/api/projects/${projectId}`, headers: { cookie: cookieA } });
    expect(readA.statusCode).toBe(200);
    expect(readA.json().title).not.toBe('恶意改名');
    await app.close();
  });

  it('改名、删除自己的项目；删除后再查 404', async () => {
    const { app } = await makeApp();
    const a = await app.inject({ method: 'POST', url: '/api/projects', payload: { idea: IDEA } });
    const cookie = cookieOf(a);
    const id = a.json().id;

    const patched = await app.inject({
      method: 'PATCH',
      url: `/api/projects/${id}`,
      headers: { cookie },
      payload: { title: ' 咖啡店官网 v2 ' },
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json().title).toBe('咖啡店官网 v2');

    const removed = await app.inject({ method: 'DELETE', url: `/api/projects/${id}`, headers: { cookie } });
    expect(removed.statusCode).toBe(204);

    const again = await app.inject({ method: 'GET', url: `/api/projects/${id}`, headers: { cookie } });
    expect(again.statusCode).toBe(404);

    const delAgain = await app.inject({ method: 'DELETE', url: `/api/projects/${id}`, headers: { cookie } });
    expect(delAgain.statusCode).toBe(404);
    await app.close();
  });

  it('参数校验：缺想法 / 想法过短 / 标题为空 → 400 VALIDATION_FAILED；非法 id → 404', async () => {
    const { app } = await makeApp();
    const cookie = cookieOf(await app.inject({ method: 'POST', url: '/api/session/bootstrap' }));

    const missing = await app.inject({ method: 'POST', url: '/api/projects', headers: { cookie }, payload: {} });
    expect(missing.statusCode).toBe(400);
    expect(missing.json().code).toBe('VALIDATION_FAILED');

    const tooShort = await app.inject({
      method: 'POST',
      url: '/api/projects',
      headers: { cookie },
      payload: { idea: 'ab' },
    });
    expect(tooShort.statusCode).toBe(400);
    expect(tooShort.json().message).toContain('想法');

    const created = await app.inject({ method: 'POST', url: '/api/projects', headers: { cookie }, payload: { idea: IDEA } });
    // 输入不设字数上限：超长想法（>1 万字符，含超过旧 4000 字与旧 1MB 请求体阈值以下的正常场景）应被接受
    const longIdea = '做一个包含菜单、预约、活动与会员管理的社区咖啡店官网。'.repeat(400);
    expect(longIdea.length).toBeGreaterThan(8000);
    const longRes = await app.inject({ method: 'POST', url: '/api/projects', headers: { cookie }, payload: { idea: longIdea } });
    expect(longRes.statusCode).toBe(201);
    const emptyTitle = await app.inject({
      method: 'PATCH',
      url: `/api/projects/${created.json().id}`,
      headers: { cookie },
      payload: { title: '   ' },
    });
    expect(emptyTitle.statusCode).toBe(400);

    const badId = await app.inject({ method: 'GET', url: '/api/projects/not-a-uuid', headers: { cookie } });
    expect(badId.statusCode).toBe(404);
    await app.close();
  });

  it('空列表返回 { data: [] }', async () => {
    const { app } = await makeApp();
    const res = await app.inject({ method: 'GET', url: '/api/projects' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ data: [] });
    await app.close();
  });
});

describe('Git 推送功能已下线', () => {
  it('旧 Git 接口不再注册：settings/git/test 与 projects/:id/git/push 均返回 404', async () => {
    const { app } = await makeApp();
    const gitTest = await app.inject({
      method: 'POST',
      url: '/api/settings/git/test',
      headers: { 'x-git-account': 'someone', 'x-git-token': 'ghp_fake' },
    });
    expect(gitTest.statusCode).toBe(404);
    expect(gitTest.json()).toMatchObject({ code: 'NOT_FOUND' });

    const gitPush = await app.inject({
      method: 'POST',
      url: '/api/projects/00000000-0000-0000-0000-000000000000/git/push',
      headers: { 'x-git-account': 'someone', 'x-git-token': 'ghp_fake' },
      payload: {},
    });
    expect(gitPush.statusCode).toBe(404);
    expect(gitPush.json()).toMatchObject({ code: 'NOT_FOUND' });
    await app.close();
  });

  it('Git 相关错误码与配置项已从共享契约中移除', async () => {
    const shared = await import('@atoms/shared');
    expect(shared.ERROR_CODES.some((c) => c.startsWith('GIT_'))).toBe(false);
    expect('gitTest' in shared.API_PATHS).toBe(false);
  });
});

describe('发布功能已下线', () => {
  it('旧发布接口不再注册：publish / DELETE publish / GET /p/:slug 均返回 404', async () => {
    const { app } = await makeApp();
    const pub = await app.inject({
      method: 'POST',
      url: '/api/projects/00000000-0000-0000-0000-000000000000/publish',
    });
    expect(pub.statusCode).toBe(404);
    expect(pub.json()).toMatchObject({ code: 'NOT_FOUND' });

    const unpub = await app.inject({
      method: 'DELETE',
      url: '/api/projects/00000000-0000-0000-0000-000000000000/publish',
    });
    expect(unpub.statusCode).toBe(404);

    const site = await app.inject({ method: 'GET', url: '/p/abc12345' });
    expect(site.statusCode).toBe(404);
    await app.close();
  });

  it('发布相关错误码已从共享契约中移除；项目 DTO 不再含 slug / publishedVersion', async () => {
    const shared = await import('@atoms/shared');
    expect(shared.ERROR_CODES.includes('PUBLISH_SLUG_CONFLICT' as never)).toBe(false);
    const { app } = await makeApp();
    const res = await app.inject({ method: 'POST', url: '/api/projects', payload: { idea: IDEA } });
    const body = res.json() as Record<string, unknown>;
    expect('slug' in body).toBe(false);
    expect('publishedVersion' in body).toBe(false);
    expect('publishedAt' in body).toBe(false);
    await app.close();
  });
});
