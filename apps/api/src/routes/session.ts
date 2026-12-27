import type { FastifyInstance } from 'fastify';
import type { SessionBootstrapResponse } from '@atoms/shared';
import type { AppConfig } from '../lib/config.js';
import { isAccessGranted } from '../lib/access.js';

/** POST /api/session/bootstrap —— 确保访客 Cookie 已签发，并返回配额说明、模型模式与 BYOK 服务商 */
export async function registerSessionRoutes(app: FastifyInstance, config: AppConfig): Promise<void> {
  app.post('/api/session/bootstrap', async (request) => {
    const accessRequired = Boolean(config.trialAccessCode) && !isAccessGranted(request.cookies.tpass, config);
    const body: SessionBootstrapResponse = {
      ok: true,
      accessRequired,
      quota: {
        visitorDailyInitial: config.visitorDailyInitial,
        visitorDailyIterate: config.visitorDailyIterate,
        platformDailyCap: config.platformDailyBuildCap,
      },
      modelModes: [
        { id: 'platform', label: `平台额度 · ${config.platform.label}` },
        { id: 'byok', label: '自带 API Key' },
      ],
      byokProviders: config.byokProviders.map((p) => ({ id: p.id, label: p.label })),
    };
    return body;
  });
}
