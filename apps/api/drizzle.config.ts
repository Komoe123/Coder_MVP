import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  schema: './src/db/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  dbCredentials: {
    // 仅 drizzle-kit 需要直连数据库的命令会用到；generate 不需要
    url: process.env.DATABASE_URL ?? 'postgres://atoms:unused@localhost:5432/atoms',
  },
});
