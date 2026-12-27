import { createHmac } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { RunKind, SpecRunResponse } from '@atoms/shared';
import type { AppConfig } from '../lib/config.js';
import { HttpError, badRequest, notFound } from '../lib/errors.js';
import { TRIAL_COOKIE, TRIAL_COOKIE_MAX_AGE, expectedTrialToken, isAccessGranted, verifyAccessCode } from '../lib/access.js';
import { SlidingWindowLimiter } from '../lib/rateLimit.js';
import { isSecureBaseUrl } from '../lib/session.js';
import { assertByokTargetResolvesPublic, resolveActiveModel, readModelHeaders } from '../lib/modelResolver.js';
import type { RunService } from '../jobs/runService.js';

export interface RunsRouteDeps {
  runService: RunService;
  config: AppConfig;
}

const uuidSchema = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
const instructionSchema = z.object({ instruction: z.string().trim().min(4, '迭代指令至少 4 个字').max(2000, '迭代指令不超过 2000 字') });
const accessCodeSchema = z.object({ code: z.string().trim().min(1).max(100) });

function requireVisitorId(request: FastifyRequest): string {
  if (!request.visitorId) throw notFound('访客会话缺失');
  return request.visitorId;
}

function parseUuid(raw: unknown, label: string): string {
  const r = uuidSchema.safeParse(raw);
  if (!r.success) throw notFound(`${label}不存在`);
  return r.data;
}

/** 访问码 + 自带 Key 校验 + IP 限流 + 并发，创建 run 之前统一校验（MVP 不设平台额度与每日次数） */
async function precheckRun(
  request: FastifyRequest,
  deps: RunsRouteDeps,
  limiter: SlidingWindowLimiter,
  _kind: RunKind,
): Promise<{ visitorId: string; model: ReturnType<typeof resolveActiveModel> }> {
  const { runService, config } = deps;
  const visitorId = requireVisitorId(request);

  if (!isAccessGranted(request.cookies.tpass, config)) {
    throw new HttpError(403, 'ACCESS_CODE_REQUIRED', '请输入试用访问码');
  }

  // 必须先有用户自己的 API Key + 合法 Base URL：未配置直接 400 API_KEY_REQUIRED，不进入排队
  const model = resolveActiveModel(readModelHeaders(request.headers), config);
  // 防 SSRF：白名单域名也不能指向内网 / 云元数据地址
  await assertByokTargetResolvesPublic(model.baseUrl);

  if (!limiter.allow(request.ip)) {
    throw new HttpError(429, 'RATE_LIMITED', '操作太频繁，请稍后再试');
  }

  if (await runService.hasActiveRun(visitorId)) {
    throw new HttpError(409, 'RUN_IN_PROGRESS', '当前有正在进行的任务，请等待完成或先取消');
  }

  return { visitorId, model };
}

export async function registerRunRoutes(app: FastifyInstance, deps: RunsRouteDeps): Promise<void> {
  const { runService, config } = deps;
  const runLimiter = new SlidingWindowLimiter(config.ipHourlyRateLimit, 60 * 60 * 1000);
  const accessLimiter = new SlidingWindowLimiter(10, 10 * 60 * 1000);

  // ---- 试用访问码 ----
  app.post('/api/access-code', async (request, reply) => {
    if (!accessLimiter.allow(request.ip)) throw new HttpError(429, 'RATE_LIMITED', '尝试次数过多，请稍后再试');
    const parsed = accessCodeSchema.safeParse(request.body);
    if (!parsed.success) throw badRequest('访问码不能为空');
    if (!verifyAccessCode(parsed.data.code, config)) {
      throw new HttpError(403, 'ACCESS_CODE_REQUIRED', '访问码不正确');
    }
    if (config.trialAccessCode) {
      reply.setCookie(TRIAL_COOKIE, expectedTrialToken(config.sessionSecret, config.trialAccessCode), {
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
        maxAge: TRIAL_COOKIE_MAX_AGE,
        secure: isSecureBaseUrl(config.appBaseUrl),
      });
    }
    return { ok: true };
  });

  // ---- 生成方案（Emma spec；停在 awaiting_confirm）----
  app.post('/api/projects/:id/spec', async (request, reply) => {
    const projectId = parseUuid((request.params as { id?: string }).id, '项目');
    const { visitorId, model } = await precheckRun(request, deps, runLimiter, 'initial');
    const runId = await runService.createSpecRun(visitorId, projectId, model);
    reply.code(201);
    const body: SpecRunResponse = { runId };
    return body;
  });

  // ---- 确认方案，继续 plan → code → validate → 提交版本 ----
  app.post('/api/runs/:id/confirm', async (request) => {
    const visitorId = requireVisitorId(request);
    const runId = parseUuid((request.params as { id?: string }).id, '运行');
    await runService.confirmRun(visitorId, runId);
    return { ok: true };
  });

  // ---- 迭代 ----
  app.post('/api/projects/:id/iterate', async (request, reply) => {
    const projectId = parseUuid((request.params as { id?: string }).id, '项目');
    const parsed = instructionSchema.safeParse(request.body);
    if (!parsed.success) {
      throw badRequest(parsed.error.issues.map((i) => i.message).join('；'));
    }
    const { visitorId, model } = await precheckRun(request, deps, runLimiter, 'iterate');
    const runId = await runService.createIterateRun(visitorId, projectId, parsed.data.instruction, model);
    reply.code(201);
    const body: SpecRunResponse = { runId };
    return body;
  });

  // ---- 查询 run / 项目最新 run ----
  app.get('/api/runs/:id', async (request) => {
    const visitorId = requireVisitorId(request);
    const runId = parseUuid((request.params as { id?: string }).id, '运行');
    const run = await runService.getRunForVisitor(visitorId, runId);
    if (!run) throw notFound('运行不存在');
    return run;
  });

  app.get('/api/projects/:id/runs/latest', async (request) => {
    const visitorId = requireVisitorId(request);
    const projectId = parseUuid((request.params as { id?: string }).id, '项目');
    const run = await runService.getLatestRun(projectId, visitorId);
    return { data: run };
  });

  // ---- 取消 ----
  app.post('/api/runs/:id/cancel', async (request) => {
    const visitorId = requireVisitorId(request);
    const runId = parseUuid((request.params as { id?: string }).id, '运行');
    await runService.cancelRun(visitorId, runId);
    return { ok: true };
  });

  // ---- SSE：事件回放 + 实时推送 + 心跳 ----
  app.get('/api/runs/:id/events', async (request, reply) => {
    const visitorId = requireVisitorId(request);
    const runId = parseUuid((request.params as { id?: string }).id, '运行');
    const run = await runService.getRunForVisitor(visitorId, runId);
    if (!run) throw notFound('运行不存在');

    const query = request.query as { after_seq?: string };
    const headerSeq = request.headers['last-event-id'];
    const parsedAfter = Number(query.after_seq ?? (typeof headerSeq === 'string' ? headerSeq : '0'));
    const afterSeq = Number.isFinite(parsedAfter) && parsedAfter >= 0 ? Math.floor(parsedAfter) : 0;

    reply.hijack();
    const raw = reply.raw;
    raw.socket?.setNoDelay(true);
    raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    // 立刻把响应头 + 首个注释块写出去：任何中间代理（nginx / 系统代理 / 企业网关）都能马上感知流已开始
    raw.flushHeaders();
    raw.write(': connected\n\n');

    let closed = false;
    let lastSent = afterSeq;
    const writeEvent = (seq: number, event: unknown): void => {
      if (closed || seq <= lastSent) return;
      lastSent = seq;
      raw.write(`id: ${seq}\nevent: message\ndata: ${JSON.stringify(event)}\n\n`);
    };
    const endStream = (): void => {
      if (closed) return;
      closed = true;
      unsubscribe();
      clearInterval(heartbeat);
      try {
        raw.write('event: end\ndata: {}\n\n');
        raw.end();
      } catch {
        /* ignore */
      }
    };

    // 先订阅再回放，避免回放与实时之间漏事件（回放与实时按 seq 去重：writeEvent 检查 seq > lastSent）
    const buffered: Array<{ seq: number; event: unknown }> = [];
    let replaying = true;
    const unsubscribe = runService.subscribe(runId, (stored) => {
      if (closed) return;
      if (replaying) {
        buffered.push(stored);
        return;
      }
      if (stored.seq <= lastSent) return;
      // 中间若有缺口（例如回放前缓冲的），按序补发
      writeEvent(stored.seq, stored.event);
      if (isTerminalEvent(stored.event)) endStream();
    });

    const heartbeat = setInterval(() => {
      if (!closed) {
        try {
          raw.write(': ping\n\n');
        } catch {
          endStream();
        }
      }
    }, 15000);

    request.raw.on('close', () => {
      closed = true;
      unsubscribe();
      clearInterval(heartbeat);
    });

    const history = await runService.listEvents(runId, afterSeq);
    for (const stored of history) writeEvent(stored.seq, stored.event);
    replaying = false;
    buffered.sort((a, b) => a.seq - b.seq);
    for (const stored of buffered) {
      writeEvent(stored.seq, stored.event);
      if (isTerminalEvent(stored.event)) {
        endStream();
        return;
      }
    }

    const latest = await runService.getRunForVisitor(visitorId, runId);
    if (!latest || runService.isTerminal(latest.status)) {
      endStream();
    }
  });
}

function isTerminalEvent(event: unknown): boolean {
  if (!event || typeof event !== 'object') return false;
  const e = event as { type?: string; status?: string };
  return (
    e.type === 'run_status' &&
    (e.status === 'succeeded' || e.status === 'failed' || e.status === 'cancelled')
  );
}
