import http from 'node:http';

/**
 * Docker Engine API 轻量客户端（T14）：走 /var/run/docker.sock 的 HTTP over Unix socket。
 * 只封装平台需要的少数端点（网络 / 容器 / 日志），不引第三方 Docker SDK。
 * 传输层可注入，便于单测（FakeDockerTransport）。
 */
export interface DockerResponse {
  status: number;
  body: string;
  /** 原始字节（日志流是二进制帧，不能用 utf8 解码后的字符串再转回） */
  raw?: Buffer;
}

export interface DockerTransport {
  request(method: string, path: string, body?: unknown): Promise<DockerResponse>;
}

export class DockerApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'DockerApiError';
  }
}

export class UnixSocketDockerTransport implements DockerTransport {
  constructor(private readonly socketPath: string) {}

  request(method: string, path: string, body?: unknown): Promise<DockerResponse> {
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? null : JSON.stringify(body);
      const req = http.request(
        {
          socketPath: this.socketPath,
          path,
          method,
          headers: {
            Host: 'localhost',
            ...(payload
              ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
              : {}),
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            const raw = Buffer.concat(chunks);
            resolve({ status: res.statusCode ?? 0, body: raw.toString('utf8'), raw });
          });
        },
      );
      req.on('error', (err) => reject(new DockerApiError(0, `Docker socket 不可用：${err.message}`)));
      req.setTimeout(30_000, () => {
        req.destroy(new DockerApiError(0, 'Docker API 请求超时'));
      });
      if (payload) req.write(payload);
      req.end();
    });
  }
}

/** 解析 Docker multiplexed 日志流（8 字节帧头 + 内容）；非 multiplexed 时原样返回 */
export function demuxDockerLogs(buf: Buffer): string {
  if (buf.length < 8) return buf.toString('utf8');
  let out = '';
  let offset = 0;
  let parsedFrames = 0;
  while (offset + 8 <= buf.length) {
    const size = buf.readUInt32BE(offset + 4);
    if (size === 0) break;
    const start = offset + 8;
    const end = start + size;
    if (end > buf.length) break;
    out += buf.subarray(start, end).toString('utf8');
    offset = end;
    parsedFrames++;
  }
  return parsedFrames > 0 ? out : buf.toString('utf8');
}

export interface ContainerCreateSpec {
  name: string;
  image: string;
  env: string[];
  cmd?: string[];
  hostPort: number;
  containerPort: number;
  bindSource: string;
  bindTarget: string;
  network: string;
  memoryMb: number;
  cpus: number;
  pidsLimit?: number;
  tmpfs?: string[];
  labels?: Record<string, string>;
  user?: string;
}

export class DockerEngine {
  constructor(private readonly transport: DockerTransport) {}

  async ping(): Promise<boolean> {
    try {
      const res = await this.transport.request('GET', '/_ping');
      return res.status === 200;
    } catch {
      return false;
    }
  }

  async ensureNetwork(name: string, internal: boolean): Promise<void> {
    const res = await this.transport.request(
      'GET',
      `/networks?filters=${encodeURIComponent(JSON.stringify({ name: [name] }))}`,
    );
    if (res.status === 200) {
      try {
        const list = JSON.parse(res.body) as Array<{ Name: string }>;
        if (list.some((n) => n.Name === name)) return;
      } catch {
        /* 继续尝试创建 */
      }
    }
    const create = await this.transport.request('POST', '/networks/create', {
      Name: name,
      Driver: 'bridge',
      Internal: internal,
      CheckDuplicate: true,
    });
    if (create.status >= 400 && !/already exists/i.test(create.body)) {
      throw new DockerApiError(create.status, `创建沙箱网络失败：${create.body.slice(0, 200)}`);
    }
  }

  /** 把平台 api 容器接入沙箱网络（幂等），以便用容器名探活应用 */
  async connectContainerToNetwork(
    network: string,
    containerIdOrName: string,
    aliases: string[] = [],
  ): Promise<void> {
    const res = await this.transport.request(
      'POST',
      `/networks/${encodeURIComponent(network)}/connect`,
      {
        Container: containerIdOrName,
        ...(aliases.length > 0 ? { EndpointConfig: { Aliases: aliases } } : {}),
      },
    );
    // 409 = 已在该网络；404 = 网络尚未创建（无需报错，下次启动再试）
    if (res.status >= 400 && res.status !== 409 && res.status !== 404) {
      throw new DockerApiError(res.status, `接入沙箱网络失败：${res.body.slice(0, 200)}`);
    }
  }

  /** 按名称片段查找容器（返回容器 ID；找不到返回 null） */
  async findContainerByNameFragment(fragment: string): Promise<string | null> {
    const res = await this.transport.request(
      'GET',
      `/containers/json?all=1&filters=${encodeURIComponent(JSON.stringify({ name: [fragment] }))}`,
    );
    if (res.status !== 200) return null;
    try {
      const list = JSON.parse(res.body) as Array<{ Id: string; Names?: string[] }>;
      if (!Array.isArray(list) || list.length === 0) return null;
      // 优先精确匹配 /fragment，其次取第一个
      const exact = list.find((c) => (c.Names ?? []).some((n) => n === `/${fragment}`));
      return (exact ?? list[0])?.Id ?? null;
    } catch {
      return null;
    }
  }

  async createContainer(spec: ContainerCreateSpec): Promise<string> {
    const name = encodeURIComponent(spec.name);
    // 同名旧容器先清理（幂等）
    await this.transport.request('DELETE', `/containers/${name}?force=true`);

    const res = await this.transport.request('POST', `/containers/create?name=${name}`, {
      Image: spec.image,
      Cmd: spec.cmd,
      Env: spec.env,
      User: spec.user ?? '1000:1000',
      Labels: spec.labels ?? { 'atoms.sandbox': '1' },
      WorkingDir: '/app',
      Tty: false,
      OpenStdin: false,
      HostConfig: {
        Memory: spec.memoryMb * 1024 * 1024,
        NanoCpus: Math.floor(spec.cpus * 1_000_000_000),
        PidsLimit: spec.pidsLimit ?? 128,
        ReadonlyRootfs: true,
        NetworkMode: spec.network,
        PortBindings: {
          [`${spec.containerPort}/tcp`]: [{ HostIp: '0.0.0.0', HostPort: String(spec.hostPort) }],
        },
        Binds: [`${spec.bindSource}:${spec.bindTarget}:ro`],
        Tmpfs: {
          '/tmp': 'rw,size=16m',
          ...Object.fromEntries((spec.tmpfs ?? []).map((p) => [p, 'rw,size=8m'])),
        },
        SecurityOpt: ['no-new-privileges:true'],
        CapDrop: ['ALL'],
        RestartPolicy: { Name: 'no' },
      },
      ExposedPorts: { [`${spec.containerPort}/tcp`]: {} },
    });
    if (res.status >= 400) {
      throw new DockerApiError(res.status, `创建应用容器失败：${res.body.slice(0, 300)}`);
    }
    const data = JSON.parse(res.body) as { Id?: string };
    if (!data.Id) throw new DockerApiError(500, '创建应用容器失败：未返回容器 ID');
    return data.Id;
  }

  async startContainer(id: string): Promise<void> {
    const res = await this.transport.request('POST', `/containers/${encodeURIComponent(id)}/start`);
    if (res.status >= 400 && res.status !== 304) {
      throw new DockerApiError(res.status, `启动应用容器失败：${res.body.slice(0, 200)}`);
    }
  }

  async stopContainer(id: string, timeoutSeconds = 5): Promise<void> {
    const res = await this.transport.request(
      'POST',
      `/containers/${encodeURIComponent(id)}/stop?t=${timeoutSeconds}`,
    );
    if (res.status >= 400 && res.status !== 304) {
      // 已停止或不存在都视为成功
      if (!/No such container|is not running/i.test(res.body)) {
        throw new DockerApiError(res.status, `停止应用容器失败：${res.body.slice(0, 200)}`);
      }
    }
  }

  async removeContainer(id: string, force = true): Promise<void> {
    const res = await this.transport.request(
      'DELETE',
      `/containers/${encodeURIComponent(id)}?force=${force ? 'true' : 'false'}&v=true`,
    );
    if (res.status >= 400 && !/No such container/i.test(res.body)) {
      throw new DockerApiError(res.status, `删除应用容器失败：${res.body.slice(0, 200)}`);
    }
  }

  async inspectContainer(id: string): Promise<{ running: boolean; status: string } | null> {
    const res = await this.transport.request('GET', `/containers/${encodeURIComponent(id)}/json`);
    if (res.status === 404) return null;
    if (res.status >= 400) throw new DockerApiError(res.status, `查询应用容器失败：${res.body.slice(0, 200)}`);
    const data = JSON.parse(res.body) as { State?: { Running?: boolean; Status?: string } };
    return { running: Boolean(data.State?.Running), status: String(data.State?.Status ?? 'unknown') };
  }

  async getLogs(id: string, tail = 120): Promise<string> {
    const res = await this.transport.request(
      'GET',
      `/containers/${encodeURIComponent(id)}/logs?stdout=true&stderr=true&tail=${tail}`,
    );
    if (res.status >= 400) return '';
    return demuxDockerLogs(res.raw ?? Buffer.from(res.body, 'utf8'));
  }
}
