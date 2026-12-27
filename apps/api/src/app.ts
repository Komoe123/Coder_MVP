import Fastify, {
  type FastifyError,
  type FastifyInstance,
  type FastifyServerOptions,
} from 'fastify';
import type { ApiError } from '@atoms/shared';
import type { AppConfig } from './lib/config.js';
import { registerHealthRoutes, type HealthDeps } from './routes/health.js';

/** 日志脱敏规则：T1 先行，T10 的 BYOK Key 头也在其中 */
export const LOG_REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-byok-key"]',
  'res.headers["set-cookie"]',
  'authorization',
  'cookie',
];

export interface BuildAppOptions {
  config: Pick<AppConfig, 'logLevel' | 'sessionSecret'>;
  checkDb: HealthDeps['checkDb'];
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
  });

  // 把请求 ID 回写到响应头，便于排障与日志串联（Fastify 默认只内部生成，不写响应头）
  app.addHook('onRequest', async (request, reply) => {
    reply.header('x-request-id', String(request.id));
  });

  app.setErrorHandler((error: FastifyError, request, reply) => {
    request.log.error({ err: error }, 'unhandled request error');
    const status =
      typeof error.statusCode === 'number' && error.statusCode >= 400 && error.statusCode < 500
        ? error.statusCode
        : 500;
    const body: ApiError =
      status === 500
        ? { code: 'INTERNAL', message: '服务内部错误，请稍后重试' }
        : { code: status === 404 ? 'NOT_FOUND' : 'INTERNAL', message: error.message };
    reply.code(status).send(body);
  });

  app.setNotFoundHandler((_request, reply) => {
    const body: ApiError = { code: 'NOT_FOUND', message: '资源不存在' };
    reply.code(404).send(body);
  });

  await app.register(async (instance) => {
    await registerHealthRoutes(instance, { checkDb: opts.checkDb });
  });

  return app;
}
