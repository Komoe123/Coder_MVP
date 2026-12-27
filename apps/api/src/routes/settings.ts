import type { FastifyInstance } from 'fastify';
import type { ByokTestResponse, GitTestResponse } from '@atoms/shared';
import type { AppConfig } from '../lib/config.js';
import { HttpError } from '../lib/errors.js';
import { EngineError } from '../engine/types.js';
import { buildByokProvider, requireByokInputs } from '../lib/modelResolver.js';
import { SlidingWindowLimiter } from '../lib/rateLimit.js';
import { gitWhoami, resolveGitPlatform } from '../mcp/git/index.js';

export interface SettingsRouteDeps {
  config: AppConfig;
}

function headerStr(headers: Record<string, string | string[] | undefined>, key: string): string {
  const v = headers[key];
  return (Array.isArray(v) ? v[0] : v) ?? '';
}

export async function registerSettingsRoutes(app: FastifyInstance, deps: SettingsRouteDeps): Promise<void> {
  const { config } = deps;
  const limiter = new SlidingWindowLimiter(20, 10 * 60 * 1000);

  // ---- BYOK 测试连接：用请求头带来的 Key 调一次 /models；不落库不写日志 ----
  app.post('/api/settings/byok/test', async (request) => {
    if (!limiter.allow(request.ip)) throw new HttpError(429, 'RATE_LIMITED', '操作太频繁，请稍后再试');
    const headers = request.headers;
    const { providerConfig, model, apiKey } = requireByokInputs(
      {
        byokProvider: headerStr(headers, 'x-byok-provider'),
        byokModel: headerStr(headers, 'x-byok-model'),
        byokKey: headerStr(headers, 'x-byok-key'),
      },
      config,
    );
    const provider = buildByokProvider(providerConfig, apiKey, model);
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

  // ---- Git 测试连接：只验证 Token 与账号（不落库） ----
  app.post('/api/settings/git/test', async (request) => {
    if (!limiter.allow(request.ip)) throw new HttpError(429, 'RATE_LIMITED', '操作太频繁，请稍后再试');
    const headers = request.headers;
    const account = headerStr(headers, 'x-git-account').trim();
    const token = headerStr(headers, 'x-git-token').trim();
    if (!account) throw new HttpError(400, 'VALIDATION_FAILED', '缺少 Git 账户');
    if (!token) throw new HttpError(400, 'VALIDATION_FAILED', '缺少 Git Token');
    const info = resolveGitPlatform(headerStr(headers, 'x-git-platform'), config.gitAllowedHosts);
    const who = await gitWhoami(info, token);
    const body: GitTestResponse = { ok: true, login: who.login, name: who.name };
    return body;
  });
}
