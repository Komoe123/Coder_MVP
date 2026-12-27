import type { FastifyInstance } from 'fastify';
import { APP_VERSION, type HealthResponse } from '@atoms/shared';

export interface HealthDeps {
  checkDb: () => Promise<boolean>;
}

/**
 * GET /healthz —— 存活 + 数据库连通检查。
 * DB 正常：200 { ok: true, checks: { db: "up" } }；DB 异常：503 { ok: false, checks: { db: "down" } }
 */
export async function registerHealthRoutes(app: FastifyInstance, deps: HealthDeps): Promise<void> {
  app.get('/healthz', async (_request, reply) => {
    let dbUp = false;
    try {
      dbUp = await deps.checkDb();
    } catch {
      dbUp = false;
    }

    const body: HealthResponse = {
      ok: dbUp,
      version: APP_VERSION,
      uptimeMs: Math.round(process.uptime() * 1000),
      checks: { db: dbUp ? 'up' : 'down' },
      ts: new Date().toISOString(),
    };

    reply.code(dbUp ? 200 : 503);
    return body;
  });
}
