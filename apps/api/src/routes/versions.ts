import { and, desc, eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { ProjectVersionDto, VersionsResponse } from '@atoms/shared';
import type { DbHandle } from '../db/client.js';
import * as schema from '../db/schema.js';
import { badRequest, notFound } from '../lib/errors.js';
import { toVersionDto } from '../jobs/runService.js';

export interface VersionRouteDeps {
  db: DbHandle;
}

const uuidSchema = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
const rollbackSchema = z.object({ versionNo: z.coerce.number().int().min(1) });

function requireVisitorId(request: FastifyRequest): string {
  if (!request.visitorId) throw notFound('访客会话缺失');
  return request.visitorId;
}

function parseUuid(raw: unknown): string {
  const r = uuidSchema.safeParse(raw);
  if (!r.success) throw notFound('项目不存在');
  return r.data;
}

export async function registerVersionRoutes(app: FastifyInstance, deps: VersionRouteDeps): Promise<void> {
  const { db } = deps;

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

  app.get('/api/projects/:id/versions', async (request) => {
    const visitorId = requireVisitorId(request);
    const projectId = parseUuid((request.params as { id?: string }).id);
    await loadOwnedProject(projectId, visitorId);
    const rows = await db.orm
      .select()
      .from(schema.projectVersions)
      .where(eq(schema.projectVersions.projectId, projectId))
      .orderBy(desc(schema.projectVersions.versionNo))
      .limit(30);
    const body: VersionsResponse = { data: rows.map(toVersionDto) };
    return body;
  });

  app.get('/api/projects/:id/versions/current', async (request) => {
    const visitorId = requireVisitorId(request);
    const projectId = parseUuid((request.params as { id?: string }).id);
    const project = await loadOwnedProject(projectId, visitorId);
    if (project.currentVersion < 1) throw notFound('尚无版本，请先生成一版');
    const rows = await db.orm
      .select()
      .from(schema.projectVersions)
      .where(
        and(
          eq(schema.projectVersions.projectId, projectId),
          eq(schema.projectVersions.versionNo, project.currentVersion),
        ),
      )
      .limit(1);
    const row = rows[0];
    if (!row) throw notFound('当前版本不存在');
    const dto: ProjectVersionDto = toVersionDto(row);
    return dto;
  });

  app.post('/api/projects/:id/rollback', async (request, reply) => {
    const visitorId = requireVisitorId(request);
    const projectId = parseUuid((request.params as { id?: string }).id);
    const project = await loadOwnedProject(projectId, visitorId);
    const parsed = rollbackSchema.safeParse(request.body);
    if (!parsed.success) throw badRequest('versionNo 需为正整数');
    const targetRows = await db.orm
      .select()
      .from(schema.projectVersions)
      .where(
        and(
          eq(schema.projectVersions.projectId, projectId),
          eq(schema.projectVersions.versionNo, parsed.data.versionNo),
        ),
      )
      .limit(1);
    const target = targetRows[0];
    if (!target) throw notFound('目标版本不存在');

    const newVersionNo = project.currentVersion + 1;
    const now = new Date();
    const inserted = await db.orm.transaction(async (tx) => {
      const rows = await tx
        .insert(schema.projectVersions)
        .values({
          projectId,
          versionNo: newVersionNo,
          files: target.files,
          spec: target.spec,
          plan: target.plan,
          changeSummary: `回滚到 v${parsed.data.versionNo}（内容与 v${parsed.data.versionNo} 一致）`,
          createdBy: 'rollback',
          tokenUsage: null,
        })
        .returning();
      await tx
        .update(schema.projects)
        .set({ currentVersion: newVersionNo, status: 'ready', updatedAt: now })
        .where(eq(schema.projects.id, projectId));
      return rows[0];
    });
    if (!inserted) throw new Error('回滚失败');
    reply.code(201);
    return toVersionDto(inserted);
  });
}
