import { and, eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { SandboxInfo } from '@atoms/shared';
import type { AppConfig } from '../lib/config.js';
import * as schema from '../db/schema.js';
import { HttpError, notFound } from '../lib/errors.js';
import { openSecret } from '../lib/secretBox.js';
import type { RunService } from '../jobs/runService.js';

export interface SandboxRouteDeps {
  runService: RunService;
  config: AppConfig;
}

const uuidSchema = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

function requireVisitorId(request: FastifyRequest): string {
  if (!request.visitorId) throw notFound('访客会话缺失');
  return request.visitorId;
}

function parseUuid(raw: unknown): string {
  const r = uuidSchema.safeParse(raw);
  if (!r.success) throw notFound('项目不存在');
  return r.data;
}

/** 应用运行时沙箱路由（T14/T15）：查询状态、启动/重建、停止 */
export async function registerSandboxRoutes(app: FastifyInstance, deps: SandboxRouteDeps): Promise<void> {
  const { runService, config } = deps;
  const db = runService.db;

  async function loadOwnedProject(projectId: string, visitorId: string) {
    const rows = await db.orm
      .select()
      .from(schema.projects)
      .where(and(eq(schema.projects.id, projectId), eq(schema.projects.visitorId, visitorId)))
      .limit(1);
    const row = rows[0];
    if (!row) throw notFound('项目不存在');
    return row;
  }

  async function toInfo(projectId: string): Promise<SandboxInfo> {
    const record = await runService.sandbox.getRecord(projectId);
    if (!record) {
      return { status: 'none', port: null, url: null, versionNo: null, lastError: null, adminPassword: null };
    }
    let adminPassword: string | null = null;
    try {
      adminPassword = openSecret(record.adminPasswordEnc, config.sessionSecret);
    } catch {
      adminPassword = null;
    }
    return {
      status: record.status as SandboxInfo['status'],
      port: record.port,
      url: runService.sandboxUrl(record.port),
      versionNo: record.versionNo,
      lastError: record.lastError,
      adminPassword,
    };
  }

  // 查询沙箱状态（含仅本人可见的后台口令，用于登录生成物的 /admin）
  app.get('/api/projects/:id/sandbox', async (request) => {
    const visitorId = requireVisitorId(request);
    const projectId = parseUuid((request.params as { id?: string }).id);
    await loadOwnedProject(projectId, visitorId);
    return toInfo(projectId);
  });

  // 启动 / 重建（按当前版本；运行中则重启到最新版本）
  app.post('/api/projects/:id/sandbox/start', async (request) => {
    const visitorId = requireVisitorId(request);
    const projectId = parseUuid((request.params as { id?: string }).id);
    const project = await loadOwnedProject(projectId, visitorId);
    if (project.currentVersion < 1) throw new HttpError(400, 'VALIDATION_FAILED', '还没有可运行的版本，请先生成第一版');
    if (!config.sandboxEnabled) throw new HttpError(400, 'VALIDATION_FAILED', '沙箱已禁用（SANDBOX_ENABLED=false）');
    const result = await runService.sandbox.start(projectId, visitorId, project.currentVersion);
    return { ok: result.ok, error: result.errorMessage ?? null, sandbox: await toInfo(projectId) };
  });

  // 停止（保留数据与文件，下次预览时再启动）
  app.post('/api/projects/:id/sandbox/stop', async (request) => {
    const visitorId = requireVisitorId(request);
    const projectId = parseUuid((request.params as { id?: string }).id);
    await loadOwnedProject(projectId, visitorId);
    await runService.sandbox.stop(projectId);
    return { ok: true, sandbox: await toInfo(projectId) };
  });
}
