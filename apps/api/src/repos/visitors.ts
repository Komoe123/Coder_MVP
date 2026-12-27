import { eq } from 'drizzle-orm';
import type { DbHandle } from '../db/client.js';
import { visitors } from '../db/schema.js';

export interface VisitorsRepo {
  findIdByTokenHash(tokenHash: string): Promise<string | null>;
  create(tokenHash: string): Promise<string>;
}

export function createPgVisitorsRepo(db: DbHandle): VisitorsRepo {
  return {
    async findIdByTokenHash(tokenHash) {
      const rows = await db.orm
        .select({ id: visitors.id })
        .from(visitors)
        .where(eq(visitors.tokenHash, tokenHash))
        .limit(1);
      return rows[0]?.id ?? null;
    },
    async create(tokenHash) {
      const rows = await db.orm.insert(visitors).values({ tokenHash }).returning({ id: visitors.id });
      const id = rows[0]?.id;
      if (!id) throw new Error('创建访客失败');
      return id;
    },
  };
}

/** 单测用内存实现（不依赖 Postgres） */
export class InMemoryVisitorsRepo implements VisitorsRepo {
  private readonly byHash = new Map<string, string>();
  private seq = 0;

  async findIdByTokenHash(tokenHash: string): Promise<string | null> {
    return this.byHash.get(tokenHash) ?? null;
  }

  async create(tokenHash: string): Promise<string> {
    const id = `visitor-${++this.seq}`;
    this.byHash.set(tokenHash, id);
    return id;
  }
}
