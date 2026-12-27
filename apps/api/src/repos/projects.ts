import { randomUUID } from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import type { DbHandle } from '../db/client.js';
import { projects } from '../db/schema.js';

export interface ProjectRecord {
  id: string;
  visitorId: string;
  title: string;
  idea: string;
  status: string;
  currentVersion: number;
  slug: string | null;
  publishedVersion: number | null;
  publishedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateProjectRecordInput {
  visitorId: string;
  title: string;
  idea: string;
}

export interface ProjectsRepo {
  listByVisitor(visitorId: string): Promise<ProjectRecord[]>;
  create(input: CreateProjectRecordInput): Promise<ProjectRecord>;
  findByIdForVisitor(id: string, visitorId: string): Promise<ProjectRecord | null>;
  updateTitle(id: string, visitorId: string, title: string): Promise<ProjectRecord | null>;
  deleteByIdForVisitor(id: string, visitorId: string): Promise<boolean>;
}

export function createPgProjectsRepo(db: DbHandle): ProjectsRepo {
  return {
    async listByVisitor(visitorId) {
      return db.orm
        .select()
        .from(projects)
        .where(eq(projects.visitorId, visitorId))
        .orderBy(desc(projects.updatedAt));
    },

    async create(input) {
      const rows = await db.orm
        .insert(projects)
        .values({ visitorId: input.visitorId, title: input.title, idea: input.idea })
        .returning();
      const row = rows[0];
      if (!row) throw new Error('创建项目失败');
      return row;
    },

    async findByIdForVisitor(id, visitorId) {
      const rows = await db.orm
        .select()
        .from(projects)
        .where(and(eq(projects.id, id), eq(projects.visitorId, visitorId)))
        .limit(1);
      return rows[0] ?? null;
    },

    async updateTitle(id, visitorId, title) {
      const rows = await db.orm
        .update(projects)
        .set({ title, updatedAt: new Date() })
        .where(and(eq(projects.id, id), eq(projects.visitorId, visitorId)))
        .returning();
      return rows[0] ?? null;
    },

    async deleteByIdForVisitor(id, visitorId) {
      const rows = await db.orm
        .delete(projects)
        .where(and(eq(projects.id, id), eq(projects.visitorId, visitorId)))
        .returning({ id: projects.id });
      return rows.length > 0;
    },
  };
}

/** 单测用内存实现：行为与 PG 版一致（含归属过滤） */
export class InMemoryProjectsRepo implements ProjectsRepo {
  private readonly rows = new Map<string, ProjectRecord>();

  async listByVisitor(visitorId: string): Promise<ProjectRecord[]> {
    return [...this.rows.values()]
      .filter((r) => r.visitorId === visitorId)
      .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
  }

  async create(input: CreateProjectRecordInput): Promise<ProjectRecord> {
    const now = new Date();
    const row: ProjectRecord = {
      id: randomUUID(),
      visitorId: input.visitorId,
      title: input.title,
      idea: input.idea,
      status: 'draft',
      currentVersion: 0,
      slug: null,
      publishedVersion: null,
      publishedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.rows.set(row.id, row);
    return { ...row };
  }

  async findByIdForVisitor(id: string, visitorId: string): Promise<ProjectRecord | null> {
    const row = this.rows.get(id);
    if (!row || row.visitorId !== visitorId) return null;
    return { ...row };
  }

  async updateTitle(id: string, visitorId: string, title: string): Promise<ProjectRecord | null> {
    const row = this.rows.get(id);
    if (!row || row.visitorId !== visitorId) return null;
    const next = { ...row, title, updatedAt: new Date() };
    this.rows.set(id, next);
    return { ...next };
  }

  async deleteByIdForVisitor(id: string, visitorId: string): Promise<boolean> {
    const row = this.rows.get(id);
    if (!row || row.visitorId !== visitorId) return false;
    this.rows.delete(id);
    return true;
  }
}
