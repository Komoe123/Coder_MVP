import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Project, ProjectListResponse } from '@atoms/shared';
import { badRequest, notFound } from '../lib/errors.js';
import type { ProjectRecord, ProjectsRepo } from '../repos/projects.js';

export interface ProjectsRouteDeps {
  projects: ProjectsRepo;
  /** 可选：有沙箱时在删除项目前回收容器 / schema / 目录 */
  sandbox?: { remove(projectId: string): Promise<void> };
}

const idSchema = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

const createSchema = z.object({
  idea: z.string().trim().min(4, '想法至少 4 个字').max(4000, '想法不超过 4000 字'),
  title: z.string().trim().min(1).max(80).optional(),
});

const updateSchema = z.object({
  title: z.string().trim().min(1, '标题不能为空').max(80, '标题不超过 80 字'),
});

function parseOrThrow<T>(schema: z.ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data);
  if (!result.success) {
    const detail = result.error.issues
      .map((issue) => `${issue.path.map(String).join('.') || 'body'}: ${issue.message}`)
      .join('；');
    throw badRequest(detail);
  }
  return result.data;
}

function requireVisitorId(request: FastifyRequest): string {
  if (!request.visitorId) throw notFound('访客会话缺失');
  return request.visitorId;
}

function parseProjectId(request: FastifyRequest): string {
  const params = request.params as { id?: string };
  const result = idSchema.safeParse(params.id);
  // 非法 id 直接按「不存在」处理，避免把非 uuid 值带进数据库查询
  if (!result.success) throw notFound();
  return result.data;
}

/** 默认标题：取想法第一行前 24 个字符，去掉尾部标点 */
function deriveTitle(idea: string): string {
  const firstLine = idea.trim().split(/\r?\n/)[0] ?? '';
  const compact = firstLine
    .replace(/[，。,.!！?？；;：:、\s]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return (compact || '未命名项目').slice(0, 24);
}

function toProject(record: ProjectRecord): Project {
  return {
    id: record.id,
    title: record.title,
    idea: record.idea,
    status: record.status as Project['status'],
    currentVersion: record.currentVersion,
    slug: record.slug,
    publishedVersion: record.publishedVersion,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

/**
 * 项目 CRUD（T2）：全部接口按访客归属过滤，越权一律 404。
 * GET    /api/projects
 * POST   /api/projects
 * GET    /api/projects/:id
 * PATCH  /api/projects/:id
 * DELETE /api/projects/:id
 */
export async function registerProjectRoutes(app: FastifyInstance, deps: ProjectsRouteDeps): Promise<void> {
  app.get('/api/projects', async (request) => {
    const visitorId = requireVisitorId(request);
    const rows = await deps.projects.listByVisitor(visitorId);
    const body: ProjectListResponse = { data: rows.map(toProject) };
    return body;
  });

  app.post('/api/projects', async (request, reply) => {
    const visitorId = requireVisitorId(request);
    const input = parseOrThrow(createSchema, request.body);
    const row = await deps.projects.create({
      visitorId,
      title: input.title ?? deriveTitle(input.idea),
      idea: input.idea,
    });
    reply.code(201);
    return toProject(row);
  });

  app.get('/api/projects/:id', async (request) => {
    const visitorId = requireVisitorId(request);
    const id = parseProjectId(request);
    const row = await deps.projects.findByIdForVisitor(id, visitorId);
    if (!row) throw notFound('项目不存在');
    return toProject(row);
  });

  app.patch('/api/projects/:id', async (request) => {
    const visitorId = requireVisitorId(request);
    const id = parseProjectId(request);
    const input = parseOrThrow(updateSchema, request.body);
    const row = await deps.projects.updateTitle(id, visitorId, input.title);
    if (!row) throw notFound('项目不存在');
    return toProject(row);
  });

  app.delete('/api/projects/:id', async (request, reply) => {
    const visitorId = requireVisitorId(request);
    const id = parseProjectId(request);
    // 先确认归属再回收沙箱，避免越权删除触发他人资源清理
    const owned = await deps.projects.findByIdForVisitor(id, visitorId);
    if (!owned) throw notFound('项目不存在');
    if (deps.sandbox) {
      await deps.sandbox.remove(id).catch(() => undefined);
    }
    const removed = await deps.projects.deleteByIdForVisitor(id, visitorId);
    if (!removed) throw notFound('项目不存在');
    reply.code(204).send();
  });
}
