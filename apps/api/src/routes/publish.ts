import { randomBytes } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { PublishResponse } from '@atoms/shared';
import type { DbHandle } from '../db/client.js';
import * as schema from '../db/schema.js';
import { badRequest, notFound } from '../lib/errors.js';
import { PUBLISH_CSP, buildPublishedHtml } from '../lib/publishHtml.js';

export interface PublishRouteDeps {
  db: DbHandle;
}

const uuidSchema = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
const SLUG_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789';

export function generateSlug(len = 8): string {
  const buf = randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) {
    const b = buf[i] ?? 0;
    out += SLUG_CHARS[b % SLUG_CHARS.length];
  }
  return out;
}

function requireVisitorId(request: FastifyRequest): string {
  if (!request.visitorId) throw notFound('访客会话缺失');
  return request.visitorId;
}

function parseUuid(raw: unknown): string {
  const r = uuidSchema.safeParse(raw);
  if (!r.success) throw notFound('项目不存在');
  return r.data;
}

export async function registerPublishRoutes(app: FastifyInstance, deps: PublishRouteDeps): Promise<void> {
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

  app.post('/api/projects/:id/publish', async (request, reply) => {
    const visitorId = requireVisitorId(request);
    const projectId = parseUuid((request.params as { id?: string }).id);
    const project = await loadOwnedProject(projectId, visitorId);
    if (project.currentVersion < 1) throw badRequest('还没有可发布的版本，请先生成第一版');

    const versionRows = await db.orm
      .select()
      .from(schema.projectVersions)
      .where(
        and(
          eq(schema.projectVersions.projectId, projectId),
          eq(schema.projectVersions.versionNo, project.currentVersion),
        ),
      )
      .limit(1);
    const version = versionRows[0];
    if (!version) throw notFound('当前版本不存在');

    const now = new Date();
    let slug = project.slug;

    if (!slug) {
      // 新发布：生成不可枚举的 8 位随机 slug，冲突重试
      for (let attempt = 0; attempt < 5 && !slug; attempt++) {
        const candidate = generateSlug(8);
        const exists = await db.orm
          .select({ slug: schema.publishedSites.slug })
          .from(schema.publishedSites)
          .where(eq(schema.publishedSites.slug, candidate))
          .limit(1);
        if (exists.length > 0) continue;
        const inserted = await db.orm
          .insert(schema.publishedSites)
          .values({
            slug: candidate,
            projectId,
            visitorId,
            versionNo: version.versionNo,
            title: project.title,
            files: version.files,
            publishedAt: now,
          })
          .onConflictDoNothing()
          .returning({ slug: schema.publishedSites.slug });
        if (inserted.length > 0) slug = candidate;
      }
      if (!slug) throw new Error('发布失败：slug 冲突');
    } else {
      // 已发布过：覆盖快照
      await db.orm
        .update(schema.publishedSites)
        .set({
          versionNo: version.versionNo,
          title: project.title,
          files: version.files,
          publishedAt: now,
          visitorId,
          projectId,
        })
        .where(eq(schema.publishedSites.slug, slug));
    }

    await db.orm
      .update(schema.projects)
      .set({ slug, publishedVersion: version.versionNo, publishedAt: now, updatedAt: now })
      .where(eq(schema.projects.id, projectId));

    const body: PublishResponse = {
      slug,
      url: `/p/${slug}`,
      versionNo: version.versionNo,
      publishedAt: now.toISOString(),
    };
    reply.code(200);
    return body;
  });

  app.delete('/api/projects/:id/publish', async (request, reply) => {
    const visitorId = requireVisitorId(request);
    const projectId = parseUuid((request.params as { id?: string }).id);
    await loadOwnedProject(projectId, visitorId);
    await db.orm
      .delete(schema.publishedSites)
      .where(and(eq(schema.publishedSites.projectId, projectId), eq(schema.publishedSites.visitorId, visitorId)));
    await db.orm
      .update(schema.projects)
      .set({ publishedVersion: null, publishedAt: null, updatedAt: new Date() })
      .where(eq(schema.projects.id, projectId));
    reply.code(204).send();
  });
}

/** 公开路由 GET /p/:slug：匿名可访问，响应带 CSP sandbox（不透明源，与主站隔离） */
export async function registerPublicSiteRoutes(app: FastifyInstance, deps: PublishRouteDeps): Promise<void> {
  const { db } = deps;

  app.get('/p/:slug', async (request, reply) => {
    const params = request.params as { slug?: string };
    const slug = typeof params.slug === 'string' ? params.slug : '';
    const rows = slug
      ? await db.orm.select().from(schema.publishedSites).where(eq(schema.publishedSites.slug, slug)).limit(1)
      : [];
    const row = rows[0];
    if (!row) {
      reply
        .code(404)
        .header('Content-Type', 'text/html; charset=utf-8')
        .header('X-Content-Type-Options', 'nosniff')
        .send('<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>404</title></head><body style="font-family:sans-serif;padding:48px;text-align:center;color:#334155"><h1>404</h1><p>这个页面不存在或已取消发布。</p></body></html>');
      return;
    }
    reply
      .code(200)
      .header('Content-Type', 'text/html; charset=utf-8')
      .header('Content-Security-Policy', PUBLISH_CSP)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Referrer-Policy', 'no-referrer')
      .header('Cache-Control', 'no-store')
      .send(buildPublishedHtml(row.files));
  });
}
