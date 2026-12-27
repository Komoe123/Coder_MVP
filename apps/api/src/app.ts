import Fastify, {
  type FastifyError,
  type FastifyInstance,
  type FastifyServerOptions,
} from 'fastify';
import cookie from '@fastify/cookie';
import type { ApiError } from '@atoms/shared';
import type { AppConfig } from './lib/config.js';
import { HttpError } from './lib/errors.js';
import {
  VISITOR_COOKIE,
  VISITOR_COOKIE_MAX_AGE,
  generateVisitorToken,
  hashVisitorToken,
  isSecureBaseUrl,
} from './lib/session.js';
import type { AppRepos } from './repos/index.js';
import type { RunService } from './jobs/runService.js';
import { registerHealthRoutes, type HealthDeps } from './routes/health.js';
import { registerProjectRoutes } from './routes/projects.js';
import { registerSessionRoutes } from './routes/session.js';
import { registerRunRoutes } from './routes/runs.js';
import { registerVersionRoutes } from './routes/versions.js';
import { registerPublishRoutes, registerPublicSiteRoutes } from './routes/publish.js';
import { registerSettingsRoutes } from './routes/settings.js';
import { registerGitRoutes } from './routes/git.js';
import { registerSandboxRoutes } from './routes/sandbox.js';

/** 日志脱敏规则：T1 先行，T10 的 BYOK Key / T12 的 Git Token 也在其中 */
export const LOG_REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-byok-key"]',
  'req.headers["x-git-token"]',
  'res.headers["set-cookie"]',
  'authorization',
  'cookie',
];

export interface BuildAppOptions {
  config: AppConfig;
  checkDb: HealthDeps['checkDb'];
  repos: AppRepos;
  /** 有 db 时（生产 / 集成）提供；纯单测可不传，此时不注册需要数据库的业务路由（runs/versions/publish/...） */
  runService?: RunService;
  /** 测试时传 false 关日志；不传则使用生产日志配置 */
  logger?: FastifyServerOptions['logger'];
}

export async function buildApp(opts: BuildAppOptions): Promise<FastifyInstance> {
  const app = Fastify({
    logger:
      opts.logger !== undefined
        ? opts.logger
        : {
            level: opts.config.logLevel,
            redact: { paths: LOG_REDACT_PATHS, censor: '[REDACTED]' },
          },
    trustProxy: true,
    // 不限制输入体积：Fastify 默认 1MB 请求体上限（对超长想法/迭代指令/文件内容过小），这里放大到 64MB。
    // 仅为防异常超大请求的保护性上限，正常输入不设字数限制。
    bodyLimit: 64 * 1024 * 1024,
  });

  // 把请求 ID 回写到响应头，便于排障与日志串联（Fastify 默认只内部生成，不写响应头）
  app.addHook('onRequest', async (request, reply) => {
    reply.header('x-request-id', String(request.id));
  });

  await app.register(cookie);
  app.decorateRequest('visitorId', null);

  // 访客会话：/api/* 请求若没有有效 Cookie，则签发新的匿名访客令牌（库里只存哈希），并挂到 request.visitorId
  app.addHook('onRequest', async (request, reply) => {
    if (!request.url.startsWith('/api/')) return;

    const existing = request.cookies[VISITOR_COOKIE];
    let visitorId: string | null = null;
    if (existing) {
      visitorId = await opts.repos.visitors.findIdByTokenHash(hashVisitorToken(existing));
    }
    if (!visitorId) {
      const token = generateVisitorToken();
      visitorId = await opts.repos.visitors.create(hashVisitorToken(token));
      reply.setCookie(VISITOR_COOKIE, token, {
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
        maxAge: VISITOR_COOKIE_MAX_AGE,
        secure: isSecureBaseUrl(opts.config.appBaseUrl),
      });
    }
    request.visitorId = visitorId;
  });

  app.setErrorHandler((error: FastifyError | HttpError, request, reply) => {
    if (error instanceof HttpError) {
      request.log.warn({ code: error.code, statusCode: error.statusCode }, error.message);
      reply.code(error.statusCode).send({ code: error.code, message: error.message } satisfies ApiError);
      return;
    }
    request.log.error({ err: error }, 'unhandled request error');
    const rawStatus = typeof error.statusCode === 'number' ? error.statusCode : 500;
    const status = rawStatus >= 400 && rawStatus < 500 ? rawStatus : 500;
    const body: ApiError =
      status === 500
        ? { code: 'INTERNAL', message: '服务内部错误，请稍后重试' }
        : { code: status === 404 ? 'NOT_FOUND' : 'VALIDATION_FAILED', message: error.message };
    reply.code(status).send(body);
  });

  app.setNotFoundHandler((_request, reply) => {
    const body: ApiError = { code: 'NOT_FOUND', message: '资源不存在' };
    reply.code(404).send(body);
  });

  await app.register(async (instance) => {
    await registerHealthRoutes(instance, { checkDb: opts.checkDb });
    await registerSessionRoutes(instance, opts.config);
    await registerProjectRoutes(instance, { projects: opts.repos.projects, sandbox: opts.runService?.sandbox });
    if (opts.runService) {
      const runService = opts.runService;
      await registerRunRoutes(instance, { runService, config: opts.config });
      await registerVersionRoutes(instance, { db: runService.db });
      await registerPublishRoutes(instance, { db: runService.db, runService, config: opts.config });
      await registerPublicSiteRoutes(instance, { db: runService.db, runService, config: opts.config });
      await registerSettingsRoutes(instance, { config: opts.config });
      await registerGitRoutes(instance, { db: runService.db, config: opts.config });
      await registerSandboxRoutes(instance, { runService, config: opts.config });
    }
  });

  return app;
}
