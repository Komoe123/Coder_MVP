import pg from 'pg';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import * as schema from './schema.js';

const { Pool } = pg;

export interface DbHandle {
  pool: pg.Pool;
  orm: NodePgDatabase<typeof schema>;
  /** 供 /healthz 使用：执行 SELECT 1，任何异常都视为 down（不抛出） */
  check(): Promise<boolean>;
  close(): Promise<void>;
}

export interface CreateDbOptions {
  max: number;
  connectionTimeoutMillis: number;
}

export function createDb(databaseUrl: string, opts: CreateDbOptions): DbHandle {
  const pool = new Pool({
    connectionString: databaseUrl,
    max: opts.max,
    connectionTimeoutMillis: opts.connectionTimeoutMillis,
    idleTimeoutMillis: 30_000,
    allowExitOnIdle: false,
  });

  // 空闲连接出错时如果没人监听，Node 会因未处理的 error 事件直接崩溃
  pool.on('error', (err) => {
    console.error('[db] idle client error:', err.message);
  });

  const orm = drizzle(pool, { schema });

  return {
    pool,
    orm,
    async check() {
      try {
        const result = await pool.query<{ ok: number }>('select 1 as ok');
        return result.rows[0]?.ok === 1;
      } catch {
        return false;
      }
    },
    async close() {
      await pool.end();
    },
  };
}
