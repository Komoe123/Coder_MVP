import type { FastifyInstance } from 'fastify';
import type { SessionBootstrapResponse } from '@atoms/shared';

/**
 * POST /api/session/bootstrap —— 确保访客 Cookie 已签发（由 onRequest 会话钩子完成），返回基础状态。
 * 试用访问码校验属 T9，此处恒为 false。
 */
export async function registerSessionRoutes(app: FastifyInstance): Promise<void> {
  app.post('/api/session/bootstrap', async () => {
    const body: SessionBootstrapResponse = { ok: true, accessRequired: false };
    return body;
  });
}
