import { fileURLToPath, pathToFileURL } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createDb } from './client.js';

/**
 * 迁移目录位于 apps/api/drizzle：
 * - 开发（tsx src/db/migrate.ts）：src/db → ../../drizzle ✓
 * - 产物（node dist/db/migrate.js）：dist/db → ../../drizzle ✓
 */
export const DEFAULT_MIGRATIONS_DIR = fileURLToPath(new URL('../../drizzle', import.meta.url));

export async function runMigrations(
  databaseUrl: string,
  migrationsFolder: string = DEFAULT_MIGRATIONS_DIR,
): Promise<void> {
  const db = createDb(databaseUrl, { max: 1, connectionTimeoutMillis: 10_000 });
  try {
    await migrate(db.orm, { migrationsFolder });
  } finally {
    await db.close();
  }
}

const isMain =
  typeof process.argv[1] === 'string' && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error('[migrate] 缺少 DATABASE_URL，无法执行迁移');
    process.exit(1);
  }
  runMigrations(databaseUrl)
    .then(() => {
      console.log('[migrate] 迁移执行完成（已是最新则无变更）');
    })
    .catch((err: unknown) => {
      console.error('[migrate] 迁移失败：', err instanceof Error ? err.message : err);
      process.exit(1);
    });
}
