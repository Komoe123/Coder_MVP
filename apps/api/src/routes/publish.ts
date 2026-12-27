import { randomBytes } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { PublishResponse } from '@atoms/shared';
import type { DbHandle } from '../db/client.js';
import type { AppConfig } from '../lib/config.js';
import * as schema from '../db/schema.js';
import { badRequest, notFound } from '../lib/errors.js';
import { PUBLISH_CSP, buildPublishedHtml } from '../lib/publishHtml.js';
import type { RunService } from '../jobs/runService.js';

export interface PublishRouteDeps {
  db: DbHandle;
  /** T17：发布指向运行中的沙箱容器（不再做静态快照）；未传时退化为旧静态快照模式（仅单测） */
  runService?: RunService;
  config?: AppConfig;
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

    // T17：发布指向运行中的沙箱容器 —— 发布即把当前版本起成容器（失败不阻止发布记录，但返回提示交由前端展示）
    if (deps.runService && deps.config?.sandboxEnabled) {
      const sandboxResult = await deps.runService.sandbox
        .start(projectId, visitorId, version.versionNo)
        .catch((err: unknown) => ({
          ok: false,
          errorMessage: err instanceof Error ? err.message : '沙箱启动失败',
        }));
      if (sandboxResult.ok) {
        await deps.runService.sandbox.touch(projectId);
      }
    }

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
    // 取消发布：回收容器（保留源码目录与数据 schema，再次发布可立即重建）
    if (deps.runService) {
      await deps.runService.sandbox.stop(projectId).catch(() => undefined);
    }
    reply.code(204).send();
  });
}

/**
 * 公开路由 GET /p/:slug：
 * - T17 模式（有 runService）：匿名可访问的「发布入口」——沙箱在跑则 302 到该应用的独立端口（独立源）；
 *   沙箱已空闲回收时返回一个说明页，提示应用正在休眠（避免自动拉起容器消耗资源）。
 * - 旧静态快照模式（无 runService，仅单测/兼容）：内联返回 published_sites.files 并带 CSP sandbox。
 */
export async function registerPublicSiteRoutes(app: FastifyInstance, deps: PublishRouteDeps): Promise<void> {
  const { db, runService } = deps;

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

    if (runService) {
      const record = await runService.sandbox.getRecord(row.projectId);
      if (!record) {
        // 旧发布快照（沙箱记录已不存在）：仍按静态快照展示，保持向后兼容
        reply
          .code(200)
          .header('Content-Type', 'text/html; charset=utf-8')
          .header('Content-Security-Policy', PUBLISH_CSP)
          .header('X-Content-Type-Options', 'nosniff')
          .header('Referrer-Policy', 'no-referrer')
          .header('Cache-Control', 'no-store')
          .send(buildPublishedHtml(row.files));
        return;
      }
      // 若是「精确版本发布」（publishedVersion != currentVersion）则需按快照版本启动
      const live = await runService.ensurePublishedLive(row.projectId, row.visitorId, record, row.versionNo);
      if (live) {
        reply.header('Cache-Control', 'no-store');
        return reply.redirect(runService.sandboxUrl(live.port), 302);
      }
      reply
        .code(200)
        .header('Content-Type', 'text/html; charset=utf-8')
        .header('Referrer-Policy', 'no-referrer')
        .header('Cache-Control', 'no-store')
        .send(
          buildSleepingPage(row.title, row.slug),
        );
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

function buildSleepingPage(title: string, slug: string): string {
  const safeTitle = title.replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[c] ?? c);
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${safeTitle} · 休眠中</title></head><body style="font-family:system-ui,sans-serif;background:#f8fafc;color:#334155;margin:0;display:flex;align-items:center;justify-content:center;min-height:100vh"><div style="max-width:420px;padding:32px;text-align:center"><h1 style="font-size:20px;color:#0f172a">${safeTitle}</h1><p style="font-size:14px;line-height:1.7">这个应用当前处于空闲休眠状态（超过设定时间未访问会自动停止以节省资源）。</p><p style="font-size:12px;color:#64748b">页面地址：<code>/p/${slug}</code> · 访问者可在工作台点击「启动沙箱」重新唤醒。</p></div></body></html>`;
}
