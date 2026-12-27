import { pgTable, serial, text, timestamp } from 'drizzle-orm/pg-core';

/**
 * T1 占位表：只用于验证「drizzle-kit generate → 启动自动迁移」链路。
 * T2 引入真正的业务表（visitors / projects / ...）时，新增一条迁移删除本表，不要修改已有迁移文件。
 */
export const t1Bootstrap = pgTable('t1_bootstrap', {
  id: serial('id').primaryKey(),
  note: text('note').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
