import { describe, expect, it } from 'vitest';
import { DockerEngine, demuxDockerLogs, type DockerResponse, type DockerTransport } from '../src/lib/dockerClient.js';
import { generateAdminPassword, openSecret, sealSecret } from '../src/lib/secretBox.js';
import { sandboxContainerName, sandboxSchemaName } from '../src/lib/sandbox.js';

class FakeTransport implements DockerTransport {
  calls: Array<{ method: string; path: string; body?: unknown }> = [];
  logFrames?: Buffer;
  containers = new Map<string, { id: string; status: string }>();
  networks = new Set<string>();
  nextId = 1;

  async request(method: string, path: string, body?: unknown): Promise<DockerResponse> {
    this.calls.push({ method, path, body });
    if (method === 'GET' && path === '/_ping') return { status: 200, body: 'OK' };
    if (method === 'GET' && path.startsWith('/networks')) {
      const list = [...this.networks].map((Name) => ({ Name }));
      return { status: 200, body: JSON.stringify(list) };
    }
    if (method === 'POST' && path === '/networks/create') {
      const name = String((body as { Name?: string })?.Name ?? '');
      if (this.networks.has(name)) return { status: 409, body: 'already exists' };
      this.networks.add(name);
      return { status: 201, body: '{}' };
    }
    if (method === 'DELETE' && path.startsWith('/containers/')) {
      const name = decodeURIComponent(path.split('?')[0]!.replace('/containers/', ''));
      this.containers.delete(name);
      return { status: 204, body: '' };
    }
    if (method === 'POST' && path.startsWith('/containers/create')) {
      const name = decodeURIComponent((path.split('name=')[1] ?? '').split('&')[0] ?? '');
      const id = `cid-${this.nextId++}`;
      this.containers.set(name, { id, status: 'created' });
      return { status: 201, body: JSON.stringify({ Id: id }) };
    }
    if (method === 'POST' && path.includes('/start')) {
      const ref = decodeURIComponent(path.split('/containers/')[1]!.replace('/start', ''));
      for (const [name, c] of this.containers) if (c.id === ref || name === ref) this.containers.set(name, { ...c, status: 'running' });
      return { status: 204, body: '' };
    }
    if (method === 'POST' && path.includes('/stop')) {
      const ref = decodeURIComponent(path.split('/containers/')[1]!.replace(/\/stop.*/, ''));
      for (const [name, c] of this.containers) if (c.id === ref || name === ref) this.containers.set(name, { ...c, status: 'exited' });
      return { status: 204, body: '' };
    }
    if (method === 'GET' && path.includes('/logs')) {
      return { status: 200, body: '', raw: this.logFrames ?? Buffer.from('app listening\n') };
    }
    if (method === 'GET' && path.endsWith('/json')) {
      return { status: 404, body: '{}' };
    }
    return { status: 200, body: '{}' };
  }
}

describe('Docker Engine 轻客户端', () => {
  it('创建容器参数满足隔离约束：非 root、只读根、内存/CPU 限额、端口绑定、只读挂载', async () => {
    const fake = new FakeTransport();
    const engine = new DockerEngine(fake);
    expect(await engine.ping()).toBe(true);
    await engine.ensureNetwork('atoms-apps', false);
    const id = await engine.createContainer({
      name: 'atoms-app-demo',
      image: 'atoms-app-runtime:latest',
      env: ['PORT=3000'],
      hostPort: 18100,
      containerPort: 3000,
      bindSource: '/opt/atoms-sandbox/demo',
      bindTarget: '/app',
      network: 'atoms-apps',
      memoryMb: 256,
      cpus: 0.5,
    });
    expect(id).toMatch(/^cid-/);
    const createCall = fake.calls.find((c) => c.method === 'POST' && c.path.startsWith('/containers/create'));
    const body = createCall?.body as {
      User: string;
      HostConfig: {
        ReadonlyRootfs: boolean;
        Memory: number;
        NanoCpus: number;
        Binds: string[];
        SecurityOpt: string[];
        CapDrop: string[];
        PortBindings: Record<string, Array<{ HostPort: string }>>;
        NetworkMode: string;
      };
    };
    expect(body.User).toBe('1000:1000');
    expect(body.HostConfig.ReadonlyRootfs).toBe(true);
    expect(body.HostConfig.Memory).toBe(256 * 1024 * 1024);
    expect(body.HostConfig.NanoCpus).toBe(500_000_000);
    expect(body.HostConfig.Binds).toEqual(['/opt/atoms-sandbox/demo:/app:ro']);
    expect(body.HostConfig.SecurityOpt).toContain('no-new-privileges:true');
    expect(body.HostConfig.CapDrop).toEqual(['ALL']);
    expect(body.HostConfig.PortBindings['3000/tcp'][0]?.HostPort).toBe('18100');
    expect(body.HostConfig.NetworkMode).toBe('atoms-apps');

    await engine.startContainer(id);
    expect(fake.containers.get('atoms-app-demo')?.status).toBe('running');
    await engine.stopContainer('atoms-app-demo');
    expect(fake.containers.get('atoms-app-demo')?.status).toBe('exited');
    await engine.removeContainer('atoms-app-demo');
    expect(fake.containers.has('atoms-app-demo')).toBe(false);
  });

  it('日志流多路复用解析', () => {
    const frame = (text: string): Buffer => {
      const payload = Buffer.from(text, 'utf8');
      const head = Buffer.alloc(8);
      head[0] = 1;
      head.writeUInt32BE(payload.length, 4);
      return Buffer.concat([head, payload]);
    };
    expect(demuxDockerLogs(Buffer.concat([frame('line1\n'), frame('line2\n')]))).toBe('line1\nline2\n');
    expect(demuxDockerLogs(Buffer.from('plain text'))).toBe('plain text');
  });

  it('密钥封装：可加密解密且密文不含明文；管理员口令可读且带分隔', () => {
    const secret = 'platform-session-secret-0123456789abcdef';
    const sealed = sealSecret('my-app-password-123', secret);
    expect(sealed).not.toContain('my-app-password-123');
    expect(openSecret(sealed, secret)).toBe('my-app-password-123');
    expect(() => openSecret(sealed, 'wrong-secret')).toThrow();
    const pw = generateAdminPassword();
    expect(pw).toMatch(/^[A-Za-z0-9]{8}-[A-Za-z0-9]{8}$/);
  });

  it('容器名与 schema 名由项目 id 稳定派生（短、合法）', () => {
    const pid = '0f0e0d0c-0b0a-0908-0706-050403020100';
    expect(sandboxContainerName(pid)).toBe('atoms-app-0f0e0d0c0b0a0908');
    expect(sandboxSchemaName(pid)).toBe('app_0f0e0d0c0b0a0908');
    expect(sandboxSchemaName(pid)).toMatch(/^app_[a-z0-9_]{4,40}$/);
  });
});
