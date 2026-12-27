import type { FastifyInstance } from 'fastify';
import type { SessionBootstrapResponse } from '@atoms/shared';
import type { AppConfig } from '../lib/config.js';
import { isAccessGranted } from '../lib/access.js';

/** POST /api/session/bootstrap —— 确保访客 Cookie 已签发，并返回访问码状态与允许填写的 Base URL 域名白名单 */
export async function registerSessionRoutes(app: FastifyInstance, config: AppConfig): Promise<void> {
  app.post('/api/session/bootstrap', async (request) => {
    const accessRequired = Boolean(config.trialAccessCode) && !isAccessGranted(request.cookies.tpass, config);
    const body: SessionBootstrapResponse = {
      ok: true,
      accessRequired,
      byokRequired: true,
      byokAllowedHosts: config.byokAllowedHosts,
    };
    return body;
  });
}
