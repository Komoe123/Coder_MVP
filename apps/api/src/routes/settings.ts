import type { FastifyInstance } from 'fastify';
import type { ByokTestResponse } from '@atoms/shared';
import type { AppConfig } from '../lib/config.js';
import { HttpError } from '../lib/errors.js';
import { EngineError } from '../engine/types.js';
import {
  assertByokTargetResolvesPublic,
  buildByokProvider,
  readModelHeaders,
  requireByokInputs,
} from '../lib/modelResolver.js';
import { SlidingWindowLimiter } from '../lib/rateLimit.js';

export interface SettingsRouteDeps {
  config: AppConfig;
}

export async function registerSettingsRoutes(app: FastifyInstance, deps: SettingsRouteDeps): Promise<void> {
  const { config } = deps;
  const limiter = new SlidingWindowLimiter(20, 10 * 60 * 1000);

  // ---- BYOK 测试连接：用请求头带来的 Base URL + Key 调一次 /models；不落库不写日志 ----
  app.post('/api/settings/byok/test', async (request) => {
    if (!limiter.allow(request.ip)) throw new HttpError(429, 'RATE_LIMITED', '操作太频繁，请稍后再试');
    const { baseUrl, model, apiKey } = requireByokInputs(readModelHeaders(request.headers), config);
    await assertByokTargetResolvesPublic(baseUrl);
    const provider = buildByokProvider(baseUrl, apiKey, model);
    const started = Date.now();
    try {
      const models = await provider.listModels();
      const body: ByokTestResponse = { ok: true, modelCount: models.length, latencyMs: Date.now() - started };
      return body;
    } catch (err) {
      if (err instanceof EngineError) {
        const status = err.code === 'PROVIDER_UNREACHABLE' ? 502 : 400;
        throw new HttpError(status, err.code, err.message);
      }
      throw err;
    }
  });
}
