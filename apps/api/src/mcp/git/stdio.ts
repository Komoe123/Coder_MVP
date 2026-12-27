/**
 * 内置 git_mcp 的 MCP(JSON-RPC 2.0 over stdio) 入口：
 *   node dist/mcp/git/stdio.js
 * 支持方法：initialize / tools/list / tools/call（git_whoami / git_ensure_repo / git_commit_push）。
 * 平台自身走进程内调用（mcp/git/index.ts），这个入口用于把它作为标准 MCP Server 暴露给其它 Agent。
 */
import { createInterface } from 'node:readline';
import { gitCommitAndPush, gitEnsureRepo, gitWhoami, resolveGitPlatform } from './index.js';

interface JsonRpcRequest {
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

const allowedHosts = (process.env.GIT_ALLOWED_HOSTS ?? 'github.com')
  .split(',')
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);
const defaultAuthor = process.env.GIT_COMMIT_AUTHOR ?? 'Atoms Builder <builder@atoms.local>';

const TOOLS = [
  {
    name: 'git_whoami',
    description: '校验 Git Token 并返回账号信息（不返回 Token）',
    inputSchema: {
      type: 'object',
      properties: { platform: { type: 'string', default: 'github' }, token: { type: 'string' } },
      required: ['token'],
    },
  },
  {
    name: 'git_ensure_repo',
    description: '查询账号下是否已有目标仓库，没有则自动创建（默认私有）',
    inputSchema: {
      type: 'object',
      properties: {
        platform: { type: 'string', default: 'github' },
        account: { type: 'string' },
        token: { type: 'string' },
        repoName: { type: 'string' },
        visibility: { type: 'string', enum: ['private', 'public'] },
      },
      required: ['account', 'token', 'repoName'],
    },
  },
  {
    name: 'git_commit_push',
    description: '确保仓库存在，写入白名单文件并 commit + push 到指定分支',
    inputSchema: {
      type: 'object',
      properties: {
        platform: { type: 'string', default: 'github' },
        account: { type: 'string' },
        token: { type: 'string' },
        repoName: { type: 'string' },
        branch: { type: 'string', default: 'main' },
        visibility: { type: 'string', enum: ['private', 'public'] },
        message: { type: 'string' },
        files: { type: 'object', additionalProperties: { type: 'string' } },
        authorName: { type: 'string' },
        authorEmail: { type: 'string' },
      },
      required: ['account', 'token', 'repoName', 'message', 'files'],
    },
  },
];

function send(msg: unknown): void {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

async function handleCall(name: string, args: Record<string, unknown>): Promise<unknown> {
  const platform = typeof args.platform === 'string' ? args.platform : 'github';
  const info = resolveGitPlatform(platform, allowedHosts);
  const token = String(args.token ?? '');

  if (name === 'git_whoami') {
    return gitWhoami(info, token);
  }
  if (name === 'git_ensure_repo') {
    return gitEnsureRepo(
      info,
      { account: String(args.account ?? ''), token },
      String(args.repoName ?? ''),
      args.visibility === 'public' ? 'public' : 'private',
    );
  }
  if (name === 'git_commit_push') {
    const who = await gitWhoami(info, token);
    const repo = await gitEnsureRepo(
      info,
      { account: String(args.account ?? ''), token },
      String(args.repoName ?? ''),
      args.visibility === 'public' ? 'public' : 'private',
    );
    const files = (args.files ?? {}) as Record<string, string>;
    const allowed: Record<string, string> = {};
    for (const f of ['index.html', 'styles.css', 'app.js', 'README.md']) {
      if (typeof files[f] === 'string') allowed[f] = files[f];
    }
    const author =
      typeof args.authorName === 'string' && typeof args.authorEmail === 'string'
        ? { name: args.authorName, email: args.authorEmail }
        : (() => {
            const m = /^(.*)\s+<(.+)>$/.exec(defaultAuthor);
            return { name: m?.[1] ?? who.name ?? who.login, email: m?.[2] ?? `${who.login}@users.noreply.github.com` };
          })();
    const outcome = await gitCommitAndPush({
      info,
      token,
      fullName: repo.fullName,
      branch: typeof args.branch === 'string' && args.branch ? args.branch : 'main',
      files: allowed,
      message: String(args.message ?? 'Update from Atoms Builder'),
      author,
    });
    return { ...outcome, repoFullName: repo.fullName, repoUrl: repo.htmlUrl, createdRepo: repo.created };
  }
  throw new Error(`未知工具：${name}`);
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let req: JsonRpcRequest;
  try {
    req = JSON.parse(trimmed) as JsonRpcRequest;
  } catch {
    send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    return;
  }
  const id = req.id ?? null;
  if (req.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        serverInfo: { name: 'atoms-git-mcp', version: '0.1.0' },
        capabilities: { tools: {} },
      },
    });
    return;
  }
  if (req.method === 'tools/list') {
    send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
    return;
  }
  if (req.method === 'tools/call') {
    const params = req.params ?? {};
    const name = String(params.name ?? '');
    const args = (params.arguments ?? {}) as Record<string, unknown>;
    handleCall(name, args)
      .then((result) => {
        send({
          jsonrpc: '2.0',
          id,
          result: { content: [{ type: 'text', text: JSON.stringify(result) }] },
        });
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : 'tool call failed';
        send({ jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: message }] } });
      });
    return;
  }
  if (req.method === 'notifications/initialized') return;
  send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${String(req.method)}` } });
});
