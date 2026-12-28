import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { Pool } from 'pg';
import type { AppConfig } from './config.js';
import type { DbHandle } from '../db/client.js';
import * as schema from '../db/schema.js';
import { DockerEngine, UnixSocketDockerTransport, type DockerTransport } from './dockerClient.js';
import { generateAdminPassword, generateSessionSecret, openSecret, sealSecret } from './secretBox.js';

/**
 * 每应用运行时沙箱（T14）：
 * - 每个项目一个容器（node:20-alpine，非 root、只读根、cap 全删、独立端口、仅接入内部沙箱网络）
 * - 生成物源码落在 SANDBOX_HOST_PATH/<projectId>，容器只读挂载 /app；数据由 Postgres 每应用独立 schema 承载
 * - 启动后探活 GET /api/health 与 /；失败收集容器日志给修复流程
 */

export interface SandboxFileBox {
  /** 将文件写入应用共享目录；返回容器可读的源路径（宿主机路径） */
  writeFiles(projectId: string, files: Record<string, string>): Promise<string>;
  /** 删除/重建应用目录 */
  resetDir(projectId: string): Promise<string>;
  /** 删除应用目录（项目删除时） */
  removeDir(projectId: string): Promise<void>;
}

export interface SandboxDeps {
  db: DbHandle;
  config: AppConfig;
  transport?: DockerTransport;
  fileBox?: SandboxFileBox;
}

export interface SandboxResult {
  ok: boolean;
  containerName: string;
  containerId?: string;
  port: number;
  schemaName: string;
  adminPassword: string;
  sessionSecret: string;
  status: 'running' | 'error';
  logs?: string;
  errorMessage?: string;
}

export const DEFAULT_APP_FILES = [
  'server.js',
  'public/index.html',
  'public/styles.css',
  'public/app.js',
  'public/admin.html',
  'public/admin.js',
  'db/schema.sql',
];

export function sandboxContainerName(projectId: string): string {
  return `atoms-app-${projectId.replace(/-/g, '').slice(0, 16)}`;
}

export function sandboxSchemaName(projectId: string): string {
  return `app_${projectId.replace(/-/g, '').slice(0, 16)}`;
}

/** 写入文件的默认实现：写到 SANDBOX_HOST_PATH/<projectId>/；api 容器需把该路径同路径 bind-mount 到自身，才可再挂给应用容器 */
export function createFsFileBox(basePath: string): SandboxFileBox {
  function dirOf(projectId: string): string {
    return path.join(basePath, projectId);
  }

  async function writeFiles(projectId: string, files: Record<string, string>): Promise<string> {
    const root = dirOf(projectId);
    fs.mkdirSync(path.join(root, 'public'), { recursive: true });
    fs.mkdirSync(path.join(root, 'db'), { recursive: true });
    fs.mkdirSync(path.join(root, 'data'), { recursive: true });
    for (const [rel, content] of Object.entries(files)) {
      if (!DEFAULT_APP_FILES.includes(rel)) continue;
      const target = path.join(root, rel);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content, 'utf8');
    }
    // node:20-alpine 的非 root 用户 uid=1000；容器只读挂载，无需写权限
    try {
      fs.chmodSync(root, 0o755);
      fs.chmodSync(path.join(root, 'public'), 0o755);
      fs.chmodSync(path.join(root, 'db'), 0o755);
    } catch {
      /* 忽略（Windows 开发机） */
    }
    return root;
  }

  async function resetDir(projectId: string): Promise<string> {
    const root = dirOf(projectId);
    fs.rmSync(root, { recursive: true, force: true });
    fs.mkdirSync(path.join(root, 'public'), { recursive: true });
    fs.mkdirSync(path.join(root, 'db'), { recursive: true });
    fs.mkdirSync(path.join(root, 'data'), { recursive: true });
    return root;
  }

  async function removeDir(projectId: string): Promise<void> {
    fs.rmSync(dirOf(projectId), { recursive: true, force: true });
  }

  return { writeFiles, resetDir, removeDir };
}

export class SandboxService {
  private readonly engine: DockerEngine;
  private readonly fileBox: SandboxFileBox;

  constructor(private readonly deps: SandboxDeps) {
    this.engine = new DockerEngine(
      deps.transport ?? new UnixSocketDockerTransport(deps.config.dockerSocketPath),
    );
    this.fileBox = deps.fileBox ?? createFsFileBox(deps.config.sandboxHostPath);
  }

  private appDbUrl(schemaName: string): string {
    let parsed: URL;
    try {
      parsed = new URL(this.deps.config.databaseUrl);
    } catch {
      return '';
    }
    parsed.hostname = this.deps.config.sandboxDbHost;
    // 每应用 schema 通过 search_path 隔离；注意 URLSearchParams 会把空格编码成 '+'，
    // 而 pg / libpq 不会把 '+' 还原成空格，会导致 search_path 失效 → 必须显式用 %20 编码。
    parsed.searchParams.set('options', `-c search_path=${schemaName},public`);
    return parsed.toString().replace(/\+/g, '%20');
  }

  private async ensureSchema(schemaName: string, sql: string): Promise<void> {
    const safe = /^app_[a-z0-9_]{4,40}$/.test(schemaName) ? schemaName : '';
    if (!safe) throw new Error('应用 schema 名称不合法');
    const db = this.deps.db;
    const client = await db.pool.connect();
    try {
      await client.query(`CREATE SCHEMA IF NOT EXISTS ${safe}`);
      if (!sql.trim()) return;
      // 防止模型生成的 SQL 越权/破坏：只允许在应用 schema 内执行（用独立连接设置 search_path）
      const cleaned = sql
        .replace(/^\s*--.*$/gm, '')
        .replace(/\bDROP\s+(SCHEMA|DATABASE)\b/gi, '')
        .replace(/\bTRUNCATE\b/gi, '');
      await client.query(`SET search_path TO ${safe},public`);
      try {
        await client.query(cleaned);
      } finally {
        await client.query('RESET search_path');
      }
    } finally {
      client.release();
    }
  }

  private validateSqlForApp(sql: string): { ok: boolean; reason?: string } {
    if (/\bDROP\s+(SCHEMA|DATABASE)\b/i.test(sql)) return { ok: false, reason: '禁止 DROP SCHEMA/DATABASE' };
    if (/\bTRUNCATE\b/i.test(sql)) return { ok: false, reason: '禁止 TRUNCATE' };
    if (/\bDELETE\s+FROM\b/i.test(sql) && !/\bWHERE\b/i.test(sql)) return { ok: false, reason: 'DELETE 必须带 WHERE' };
    if (/\bCREATE\s+(UNIQUE\s+)?EXTENSION\b/i.test(sql)) return { ok: false, reason: '禁止 CREATE EXTENSION' };
    return { ok: true };
  }

  async ensureRecord(projectId: string, visitorId: string): Promise<{
    containerName: string;
    port: number;
    schemaName: string;
    adminPassword: string;
    sessionSecret: string;
  }> {
    const existing = await this.deps.db.orm
      .select()
      .from(schema.appSandboxes)
      .where(eq(schema.appSandboxes.projectId, projectId))
      .limit(1);
    if (existing[0]) {
      const row = existing[0];
      let adminPassword: string;
      let sessionSecret: string;
      try {
        adminPassword = openSecret(row.adminPasswordEnc, this.deps.config.sessionSecret);
        sessionSecret = openSecret(row.sessionSecretEnc, this.deps.config.sessionSecret);
      } catch {
        // SESSION_SECRET 变更 / 密文损坏：重新生成口令与会话密钥（已有生成物需重新登录后台）
        adminPassword = generateAdminPassword();
        sessionSecret = generateSessionSecret();
        await this.deps.db.orm
          .update(schema.appSandboxes)
          .set({
            adminPasswordEnc: sealSecret(adminPassword, this.deps.config.sessionSecret),
            sessionSecretEnc: sealSecret(sessionSecret, this.deps.config.sessionSecret),
            updatedAt: new Date(),
          })
          .where(eq(schema.appSandboxes.projectId, projectId));
      }
      return {
        containerName: row.containerName,
        port: row.port,
        schemaName: row.schemaName,
        adminPassword,
        sessionSecret,
      };
    }
    const used = await this.deps.db.orm.select().from(schema.appSandboxes);
    const taken = new Set(used.map((r) => r.port));
    let port = this.deps.config.sandboxPortBase;
    while (taken.has(port)) port++;
    if (port > 65535) throw new Error('没有可用的沙箱端口');
    await this.enforceMaxApps(used.length);
    const containerName = sandboxContainerName(projectId);
    const schemaName = sandboxSchemaName(projectId);
    const adminPassword = generateAdminPassword();
    const sessionSecret = generateSessionSecret();
    await this.deps.db.orm
      .insert(schema.appSandboxes)
      .values({
        projectId,
        visitorId,
        containerName,
        port,
        schemaName,
        status: 'stopped',
        adminPasswordEnc: sealSecret(adminPassword, this.deps.config.sessionSecret),
        sessionSecretEnc: sealSecret(sessionSecret, this.deps.config.sessionSecret),
      })
      .onConflictDoNothing();
    return { containerName, port, schemaName, adminPassword, sessionSecret };
  }

  /** 超过 SANDBOX_MAX_APPS 时，先停掉最久未访问的运行中应用（保留记录与数据） */
  private async enforceMaxApps(currentCount: number): Promise<void> {
    const max = this.deps.config.sandboxMaxApps;
    if (currentCount < max) return;
    const rows = await this.deps.db.orm.select().from(schema.appSandboxes);
    const running = rows
      .filter((r) => r.status === 'running' || r.status === 'starting')
      .sort((a, b) => (a.lastAccessAt?.getTime() ?? 0) - (b.lastAccessAt?.getTime() ?? 0));
    const excess = currentCount - max + 1;
    for (let i = 0; i < Math.min(excess, running.length); i++) {
      const row = running[i];
      if (!row) continue;
      try {
        await this.engine.stopContainer(row.containerName, 3);
        await this.deps.db.orm
          .update(schema.appSandboxes)
          .set({ status: 'stopped', updatedAt: new Date() })
          .where(eq(schema.appSandboxes.projectId, row.projectId));
      } catch {
        /* 忽略单个失败 */
      }
    }
  }

  /** 从 DB 取版本文件后启动（供预览/重建使用）；versionNo<=0 表示取最新版本 */
  async start(projectId: string, visitorId: string, versionNo: number): Promise<SandboxResult> {
    const record = await this.ensureRecord(projectId, visitorId);
    if (!this.deps.config.sandboxEnabled) {
      return this.disabledResult(record);
    }
    const versionRows = await this.deps.db.orm
      .select()
      .from(schema.projectVersions)
      .where(eq(schema.projectVersions.projectId, projectId));
    const version = versionRows.find((v) => v.versionNo === versionNo) ?? versionRows[versionRows.length - 1];
    if (!version) {
      return {
        ok: false,
        containerName: record.containerName,
        port: record.port,
        schemaName: record.schemaName,
        adminPassword: record.adminPassword,
        sessionSecret: record.sessionSecret,
        status: 'error',
        errorMessage: '没有可启动沙箱的版本',
      };
    }
    return this.launch(projectId, record, version.files, version.versionNo);
  }

  /**
   * 按「候选版本文件」启动（T16 真启动校验用：版本尚未入库时也能起容器探活）。
   * 成功后会写入 app_sandboxes.version_no = versionNo。
   */
  async startWithFiles(
    projectId: string,
    visitorId: string,
    files: Record<string, string>,
    versionNo: number,
  ): Promise<SandboxResult> {
    const record = await this.ensureRecord(projectId, visitorId);
    if (!this.deps.config.sandboxEnabled) {
      return this.disabledResult(record);
    }
    return this.launch(projectId, record, files, versionNo);
  }

  private disabledResult(record: {
    containerName: string;
    port: number;
    schemaName: string;
    adminPassword: string;
    sessionSecret: string;
  }): SandboxResult {
    return {
      ok: false,
      containerName: record.containerName,
      port: record.port,
      schemaName: record.schemaName,
      adminPassword: record.adminPassword,
      sessionSecret: record.sessionSecret,
      status: 'error',
      errorMessage: '沙箱已禁用（SANDBOX_ENABLED=false）',
    };
  }

  private async launch(
    projectId: string,
    record: {
      containerName: string;
      port: number;
      schemaName: string;
      adminPassword: string;
      sessionSecret: string;
    },
    files: Record<string, string>,
    versionNo: number,
  ): Promise<SandboxResult> {
    const fail = (extra: { containerId?: string; logs?: string; errorMessage: string }): SandboxResult => ({
      ok: false,
      containerName: record.containerName,
      ...(extra.containerId ? { containerId: extra.containerId } : {}),
      port: record.port,
      schemaName: record.schemaName,
      adminPassword: record.adminPassword,
      sessionSecret: record.sessionSecret,
      status: 'error',
      logs: extra.logs ?? '',
      errorMessage: extra.errorMessage,
    });

    const sql = files['db/schema.sql'] ?? '';
    if (!files['server.js']) return fail({ errorMessage: '缺少 server.js' });
    const sqlCheck = this.validateSqlForApp(sql);
    if (!sqlCheck.ok) return fail({ errorMessage: `db/schema.sql 校验未通过：${sqlCheck.reason}` });

    await this.deps.db.orm
      .update(schema.appSandboxes)
      .set({ status: 'starting', versionNo, lastError: null, updatedAt: new Date() })
      .where(eq(schema.appSandboxes.projectId, projectId));

    let containerId: string | undefined;
    try {
      const source = await this.fileBox.writeFiles(projectId, files);
      try {
        await this.ensureSchema(record.schemaName, sql);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await this.deps.db.orm
          .update(schema.appSandboxes)
          .set({ status: 'error', lastError: `建表失败：${msg}`.slice(0, 500), updatedAt: new Date() })
          .where(eq(schema.appSandboxes.projectId, projectId));
        return fail({ errorMessage: `db/schema.sql 执行失败：${msg}` });
      }

      await this.engine.ensureNetwork(this.deps.config.sandboxNetwork, this.deps.config.sandboxNetworkInternal);
      const dbUrl = this.appDbUrl(record.schemaName);
      const env = [
        'NODE_ENV=production',
        'PORT=3000',
        `DATABASE_URL=${dbUrl}`,
        `APP_SCHEMA=${record.schemaName}`,
        `ADMIN_PASSWORD=${record.adminPassword}`,
        `SESSION_SECRET=${record.sessionSecret}`,
      ];
      containerId = await this.engine.createContainer({
        name: record.containerName,
        image: this.deps.config.sandboxImage,
        env,
        cmd: ['node', 'server.js'],
        hostPort: record.port,
        containerPort: 3000,
        bindSource: source,
        bindTarget: '/app',
        network: this.deps.config.sandboxNetwork,
        memoryMb: this.deps.config.sandboxMemoryMb,
        cpus: this.deps.config.sandboxCpus,
        labels: { 'atoms.project': projectId, 'atoms.sandbox': '1', 'atoms.port': String(record.port) },
      });
      await this.engine.startContainer(containerId);

      const probe = await this.probeApp(record.port, record.containerName);
      const logs = await this.engine.getLogs(containerId, 80).catch(() => '');
      if (!probe.ok) {
        await this.deps.db.orm
          .update(schema.appSandboxes)
          .set({ status: 'error', lastError: (probe.error ?? '探活失败').slice(0, 500), updatedAt: new Date() })
          .where(eq(schema.appSandboxes.projectId, projectId));
        return fail({ containerId, logs, errorMessage: probe.error ?? '应用启动后探活失败' });
      }

      await this.deps.db.orm
        .update(schema.appSandboxes)
        .set({
          status: 'running',
          lastError: null,
          versionNo,
          lastAccessAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(schema.appSandboxes.projectId, projectId));
      return {
        ok: true,
        containerName: record.containerName,
        containerId,
        port: record.port,
        schemaName: record.schemaName,
        adminPassword: record.adminPassword,
        sessionSecret: record.sessionSecret,
        status: 'running',
        logs,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      let logs = '';
      if (containerId) logs = await this.engine.getLogs(containerId, 80).catch(() => '');
      await this.deps.db.orm
        .update(schema.appSandboxes)
        .set({ status: 'error', lastError: message.slice(0, 500), updatedAt: new Date() })
        .where(eq(schema.appSandboxes.projectId, projectId));
      return fail({ containerId, logs, errorMessage: message });
    }
  }

  async stop(projectId: string): Promise<void> {
    const rows = await this.deps.db.orm
      .select()
      .from(schema.appSandboxes)
      .where(eq(schema.appSandboxes.projectId, projectId))
      .limit(1);
    const record = rows[0];
    if (!record) return;
    try {
      await this.engine.stopContainer(record.containerName, 5);
    } catch {
      /* 容器可能已不存在 */
    }
    await this.deps.db.orm
      .update(schema.appSandboxes)
      .set({ status: 'stopped', updatedAt: new Date() })
      .where(eq(schema.appSandboxes.projectId, projectId));
  }

  async remove(projectId: string): Promise<void> {
    const rows = await this.deps.db.orm
      .select()
      .from(schema.appSandboxes)
      .where(eq(schema.appSandboxes.projectId, projectId))
      .limit(1);
    const record = rows[0];
    if (!record) return;
    try {
      await this.engine.removeContainer(record.containerName, true);
    } catch {
      /* 忽略 */
    }
    try {
      await this.deps.db.pool.query(`DROP SCHEMA IF EXISTS ${record.schemaName} CASCADE`);
    } catch {
      /* 忽略 */
    }
    try {
      await this.fileBox.removeDir(projectId);
    } catch {
      /* 忽略 */
    }
    await this.deps.db.orm
      .delete(schema.appSandboxes)
      .where(eq(schema.appSandboxes.projectId, projectId));
  }

  /** 诊断用：在应用 schema 内执行一条只读 SQL（返回行数组） */
  async querySchema(schemaName: string, sql: string, params: unknown[] = []): Promise<unknown[]> {
    const safe = /^app_[a-z0-9_]{4,40}$/.test(schemaName) ? schemaName : '';
    if (!safe) return [];
    const pool = new Pool({
      connectionString: `${this.appDbUrl(safe)}`,
      max: 1,
      connectionTimeoutMillis: 3000,
    });
    try {
      const res = await pool.query(sql, params);
      return res.rows as unknown[];
    } finally {
      await pool.end().catch(() => undefined);
    }
  }

  async getRecord(projectId: string) {
    const rows = await this.deps.db.orm
      .select()
      .from(schema.appSandboxes)
      .where(eq(schema.appSandboxes.projectId, projectId))
      .limit(1);
    return rows[0] ?? null;
  }

  async touch(projectId: string): Promise<void> {
    await this.deps.db.orm
      .update(schema.appSandboxes)
      .set({ lastAccessAt: new Date() })
      .where(eq(schema.appSandboxes.projectId, projectId));
  }

  async idleCleanup(): Promise<number> {
    const cutoff = new Date(Date.now() - this.deps.config.sandboxIdleMinutes * 60_000);
    const rows = await this.deps.db.orm.select().from(schema.appSandboxes).where(eq(schema.appSandboxes.status, 'running'));
    let stopped = 0;
    for (const row of rows) {
      if (row.lastAccessAt && row.lastAccessAt > cutoff) continue;
      try {
        await this.engine.stopContainer(row.containerName, 5);
        await this.deps.db.orm
          .update(schema.appSandboxes)
          .set({ status: 'stopped', updatedAt: new Date() })
          .where(eq(schema.appSandboxes.projectId, row.projectId));
        stopped++;
      } catch {
        /* 单个失败不影响其他 */
      }
    }
    return stopped;
  }

  /**
   * 探活：轮询 GET /api/health 与 /，都需要 200。
   * 探活地址二选一（由 SANDBOX_INTERNAL_PROBE 决定）：
   * - 默认（true）：走沙箱网络内按容器名访问 http://<containerName>:3000 —— 平台 api 容器需与沙箱容器同网络；
   * - false：走宿主机映射端口 http://127.0.0.1:<port> —— 仅当 api 直接跑在宿主机（pnpm dev）时可用。
   */
  async probeApp(
    port: number,
    containerName?: string,
    attempts = 30,
    intervalMs = 500,
  ): Promise<{ ok: boolean; error?: string }> {
    const base = this.deps.config.sandboxInternalProbe && containerName
      ? `http://${containerName}:3000`
      : `http://127.0.0.1:${port}`;
    let lastError = '等待应用启动超时';
    for (let i = 0; i < attempts; i++) {
      try {
        const health = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(2000) });
        if (health.ok) {
          const root = await fetch(`${base}/`, { signal: AbortSignal.timeout(2000) });
          if (root.ok) return { ok: true };
          lastError = `GET / 返回 ${root.status}`;
        } else {
          lastError = `GET /api/health 返回 ${health.status}`;
        }
      } catch (err) {
        lastError = err instanceof Error ? err.message : '请求失败';
      }
      await new Promise((r) => setTimeout(r, intervalMs));
    }
    return { ok: false, error: lastError };
  }

  async enginePing(): Promise<boolean> {
    return this.engine.ping();
  }

  /**
   * 部署形态下 api 自身也是一个容器：把它接入沙箱网络，才可按容器名探活应用。
   * 同时把数据库容器也接入该网络（带容器名别名）：沙箱网络默认是 internal（禁出网），
   * 应用容器必须通过 Docker 内嵌 DNS 解析到 postgres 才能连库（不依赖公网）。
   * 宿主机直跑（pnpm dev）时这些连接失败可忽略。
   */
  async joinPlatformNetwork(): Promise<{ apiJoined: boolean; dbNickname: string | null }> {
    if (!this.deps.config.sandboxEnabled) return { apiJoined: false, dbNickname: null };
    let apiJoined = false;
    let dbNickname: string | null = null;
    try {
      await this.engine.ensureNetwork(this.deps.config.sandboxNetwork, this.deps.config.sandboxNetworkInternal);
      await this.engine.connectContainerToNetwork(this.deps.config.sandboxNetwork, os.hostname());
      apiJoined = true;
    } catch {
      /* 宿主机直跑时忽略 */
    }
    // 数据库容器：依次尝试常见命名（compose 服务名 / 容器名），以别名接入沙箱网络
    for (const candidate of [this.deps.config.sandboxDbHost, 'postgres', 'atoms-mvp-postgres-1']) {
      try {
        const id = await this.engine.findContainerByNameFragment(candidate);
        if (!id) continue;
        // 别名用沙箱内要访问的主机名（默认 postgres），保证 DATABASE_URL 里的 host 能解析
        await this.engine.connectContainerToNetwork(this.deps.config.sandboxNetwork, id, [this.deps.config.sandboxDbHost]);
        dbNickname = this.deps.config.sandboxDbHost;
        break;
      } catch {
        /* 换下一个候选 */
      }
    }
    return { apiJoined, dbNickname };
  }
}

export { randomBytes };
