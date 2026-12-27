import { describe, expect, it, vi, afterEach } from 'vitest';
import type { AppConfig } from '../src/lib/config.js';
import type { DbHandle } from '../src/db/client.js';
import type { DockerResponse, DockerTransport } from '../src/lib/dockerClient.js';
import { SandboxService, sandboxContainerName, type SandboxFileBox } from '../src/lib/sandbox.js';

/** 最小内存 DB 替身：只实现 sandbox.ts 用到的 orm 链式接口 */
function makeFakeDb(initial: { sandboxes?: Array<Record<string, unknown>> } = {}) {
  const sandboxes: Array<Record<string, unknown>> = initial.sandboxes ? [...initial.sandboxes] : [];
  const queryCalls: string[] = [];

  const rowsOf = (table: unknown): Array<Record<string, unknown>> => {
    if (table === fakeSchema.appSandboxes) return sandboxes;
    return [];
  };

  const makeSelect = () => ({
    from: (table: unknown) => ({
      where: () => ({
        limit: async () => rowsOf(table).filter(() => true),
        then: (resolve: (v: unknown) => void) => resolve(rowsOf(table)),
      }),
      then: (resolve: (v: unknown) => void) => resolve(rowsOf(table)),
    }),
  });

  const makeUpdate = (table: unknown) => ({
    set: (patch: Record<string, unknown>) => ({
      where: async () => {
        if (table === fakeSchema.appSandboxes) {
          for (const row of sandboxes) Object.assign(row, patch);
        }
        return [];
      },
    }),
  });

  const makeInsert = (table: unknown) => ({
    values: (row: Record<string, unknown>) => ({
      onConflictDoNothing: async () => {
        if (table === fakeSchema.appSandboxes) {
          if (!sandboxes.some((s) => s.projectId === row.projectId)) sandboxes.push({ ...row });
        }
        return [];
      },
    }),
  });

  const makeDelete = (table: unknown) => ({
    where: async () => {
      if (table === fakeSchema.appSandboxes) {
        for (const row of [...sandboxes]) {
          // 简化：where 条件用 projectId 传参不可见，直接清空（测试场景只有一条）
          void row;
        }
        sandboxes.length = 0;
      }
      return [];
    },
  });

  const orm = { select: makeSelect, update: makeUpdate, insert: makeInsert, delete: makeDelete };
  const pool = {
    query: async (sql: string) => {
      queryCalls.push(sql);
      return { rows: [], rowCount: 0 };
    },
    connect: async () => ({
      query: async (sql: string) => {
        queryCalls.push(sql);
        return { rows: [], rowCount: 0 };
      },
      release: () => undefined,
    }),
  };
  return { db: { orm, pool } as unknown as DbHandle, sandboxes, queryCalls };
}

const fakeSchema = vi.hoisted(() => ({
  appSandboxes: { __name: 'app_sandboxes' },
  projectVersions: { __name: 'project_versions' },
}));

vi.mock('../src/db/schema.js', () => fakeSchema);

function makeConfig(over: Partial<AppConfig> = {}): AppConfig {
  return {
    nodeEnv: 'test',
    port: 3000,
    host: '127.0.0.1',
    appBaseUrl: 'http://<服务器IP>',
    databaseUrl: 'postgres://atoms:pwd@localhost:5432/atoms',
    databasePoolMax: 5,
    databaseConnectTimeoutMs: 5000,
    sessionSecret: 'session-secret-0123456789abcdef0123456789',
    logLevel: 'silent',
    version: '0.1.0',
    maxConcurrentRuns: 3,
    ipHourlyRateLimit: 30,
    byokAllowedHosts: ['api.deepseek.com'],
    gitAllowedHosts: [],
    gitRepoPrefix: 'atoms-',
    gitDefaultVisibility: 'private',
    gitCommitAuthor: 'Atoms Builder <builder@atoms.local>',
    sandboxEnabled: true,
    dockerSocketPath: '/var/run/docker.sock',
    sandboxImage: 'atoms-app-runtime:latest',
    sandboxPortBase: 18100,
    sandboxMaxApps: 8,
    sandboxIdleMinutes: 10,
    sandboxMemoryMb: 256,
    sandboxCpus: 0.5,
    sandboxNetwork: 'atoms-apps',
    sandboxNetworkInternal: true,
    sandboxInternalProbe: true,
    sandboxHostPath: '/opt/atoms-sandbox',
    sandboxDbHost: 'postgres',
    ...over,
  };
}

class FakeTransport implements DockerTransport {
  calls: Array<{ method: string; path: string; body?: unknown }> = [];
  networks = new Set<string>();

  async request(method: string, path: string, body?: unknown): Promise<DockerResponse> {
    this.calls.push({ method, path, body });
    if (method === 'GET' && path === '/_ping') return { status: 200, body: 'OK' };
    if (method === 'GET' && path.startsWith('/networks')) return { status: 200, body: '[]' };
    if (method === 'POST' && path === '/networks/create') {
      const name = String((body as { Name?: string })?.Name ?? '');
      this.networks.add(name);
      return { status: 201, body: '{}' };
    }
    if (method === 'POST' && path.startsWith('/containers/create')) return { status: 201, body: JSON.stringify({ Id: 'cid-1' }) };
    if (method === 'POST' && path.includes('/start')) return { status: 204, body: '' };
    if (method === 'GET' && path.includes('/logs')) return { status: 200, body: '', raw: Buffer.from('boom\n') };
    return { status: 204, body: '' };
  }
}

function makeFileBox(): SandboxFileBox & { written: Array<{ projectId: string; files: Record<string, string> }> } {
  const written: Array<{ projectId: string; files: Record<string, string> }> = [];
  return {
    written,
    async writeFiles(projectId, files) {
      written.push({ projectId, files });
      return `/opt/atoms-sandbox/${projectId}`;
    },
    async resetDir(projectId) {
      return `/opt/atoms-sandbox/${projectId}`;
    },
    async removeDir() {
      return undefined;
    },
  };
}

const PROJECT = '11111111-2222-3333-4444-555555555555';
const VISITOR = '99999999-8888-7777-6666-555555555555';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('SandboxService 启动流程', () => {
  it('startWithFiles：写文件 → 建 schema → 建容器 → 启动 → 探活通过 → 记录 running', async () => {
    const { db, sandboxes, queryCalls } = makeFakeDb();
    const transport = new FakeTransport();
    const fileBox = makeFileBox();
    const service = new SandboxService({ db, config: makeConfig(), transport, fileBox });

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('ok', { status: 200 })),
    );
    const result = await service.startWithFiles(PROJECT, VISITOR, { 'server.js': 'console.log(1)', 'db/schema.sql': 'CREATE TABLE items (id uuid);' }, 3);

    expect(result.ok).toBe(true);
    expect(result.status).toBe('running');
    expect(result.port).toBe(18100);
    expect(result.errorMessage).toBeUndefined();
    expect(fileBox.written[0]?.projectId).toBe(PROJECT);
    // schema 隔离：先 CREATE SCHEMA，再在应用 schema 内执行建表
    expect(queryCalls.some((q) => q.startsWith('CREATE SCHEMA IF NOT EXISTS app_'))).toBe(true);
    expect(queryCalls.some((q) => q.startsWith('SET search_path TO app_'))).toBe(true);
    // 容器参数：网络为 internal、端口映射 18100、环境变量含数据库与口令
    const create = transport.calls.find((c) => c.path.startsWith('/containers/create'));
    const body = create?.body as { Env: string[]; HostConfig: { NetworkMode: string; PortBindings: Record<string, Array<{ HostPort: string }>> } };
    expect(body.HostConfig.NetworkMode).toBe('atoms-apps');
    expect(body.HostConfig.PortBindings['3000/tcp'][0]?.HostPort).toBe('18100');
    const dbEnv = body.Env.find((e) => e.startsWith('DATABASE_URL=')) ?? '';
    // 空格必须是 %20 而不是 '+'：pg / libpq 不会把 '+' 还原为空格，否则 search_path 直接失效
    expect(dbEnv).not.toContain('+');
    const decoded = decodeURIComponent(dbEnv);
    expect(decoded).toContain('postgres://atoms:pwd@postgres:5432/atoms');
    expect(decoded).toContain('search_path=app_');
    expect(body.Env.some((e) => e.startsWith('ADMIN_PASSWORD='))).toBe(true);
    // 网络以 internal 方式创建
    const net = transport.calls.find((c) => c.path === '/networks/create');
    expect((net?.body as { Internal: boolean }).Internal).toBe(true);
    // 落库状态
    expect(sandboxes[0]?.status).toBe('running');
    expect(sandboxes[0]?.versionNo).toBe(3);
  });

  it('探活失败 → 返回 error + 日志，并记录 lastError（供日志回修使用）', async () => {
    const { db, sandboxes } = makeFakeDb();
    const transport = new FakeTransport();
    const service = new SandboxService({ db, config: makeConfig(), transport, fileBox: makeFileBox() });

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('down', { status: 500 })),
    );
    // 缩短探活等待：通过覆盖私有方法实现
    (service as unknown as { probeApp: () => Promise<{ ok: boolean; error: string }> }).probeApp = async () => ({
      ok: false,
      error: 'GET /api/health 返回 500',
    });

    const result = await service.startWithFiles(PROJECT, VISITOR, { 'server.js': 'x', 'db/schema.sql': '' }, 1);
    expect(result.ok).toBe(false);
    expect(result.status).toBe('error');
    expect(result.errorMessage).toContain('500');
    expect(result.logs).toContain('boom');
    expect(sandboxes[0]?.status).toBe('error');
    expect(String(sandboxes[0]?.lastError)).toContain('500');
  });

  it('沙箱禁用时不碰 Docker，直接返回 error 占位', async () => {
    const { db } = makeFakeDb();
    const transport = new FakeTransport();
    const service = new SandboxService({
      db,
      config: makeConfig({ sandboxEnabled: false }),
      transport,
      fileBox: makeFileBox(),
    });
    const result = await service.startWithFiles(PROJECT, VISITOR, { 'server.js': 'x' }, 1);
    expect(result.ok).toBe(false);
    expect(result.errorMessage).toContain('SANDBOX_ENABLED');
    expect(transport.calls.length).toBe(0);
  });

  it('非法 SQL 被拒绝，不起容器', async () => {
    const { db } = makeFakeDb();
    const transport = new FakeTransport();
    const service = new SandboxService({ db, config: makeConfig(), transport, fileBox: makeFileBox() });
    const result = await service.startWithFiles(PROJECT, VISITOR, { 'server.js': 'x', 'db/schema.sql': 'DROP SCHEMA public;' }, 1);
    expect(result.ok).toBe(false);
    expect(result.errorMessage).toContain('db/schema.sql 校验未通过');
    expect(transport.calls.length).toBe(0);
  });

  it('容器名稳定派生，首次启动分配 base 端口并写入记录', async () => {
    const { db, sandboxes } = makeFakeDb();
    const service = new SandboxService({ db, config: makeConfig(), transport: new FakeTransport(), fileBox: makeFileBox() });
    const rec = await service.ensureRecord(PROJECT, VISITOR);
    expect(rec.port).toBe(18100);
    expect(rec.containerName).toBe(sandboxContainerName(PROJECT));
    expect(rec.schemaName).toMatch(/^app_[a-z0-9]{16}$/);
    expect(sandboxes.length).toBe(1);
    // 再次 ensureRecord 复用同一端口与口令（幂等）
    const again = await service.ensureRecord(PROJECT, VISITOR);
    expect(again.port).toBe(18100);
    expect(again.adminPassword).toBe(rec.adminPassword);
  });

  it('既有记录密文损坏时自动重发口令（不抛错）', async () => {
    const { db, sandboxes } = makeFakeDb({
      sandboxes: [
        {
          projectId: PROJECT,
          visitorId: VISITOR,
          containerName: sandboxContainerName(PROJECT),
          port: 18100,
          schemaName: 'app_1111111122223333',
          status: 'stopped',
          adminPasswordEnc: 'bad-cipher',
          sessionSecretEnc: 'bad-cipher',
        },
      ],
    });
    const service = new SandboxService({ db, config: makeConfig(), transport: new FakeTransport(), fileBox: makeFileBox() });
    const rec = await service.ensureRecord(PROJECT, VISITOR);
    expect(rec.adminPassword).toMatch(/^[A-Za-z0-9]{8}-[A-Za-z0-9]{8}$/);
    expect(sandboxes[0]?.adminPasswordEnc).not.toBe('bad-cipher');

    // 再取一次：能正常解密，口令保持一致
    const again = await service.ensureRecord(PROJECT, VISITOR);
    expect(again.adminPassword).toBe(rec.adminPassword);
  });
});
