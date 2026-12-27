import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { HttpError } from '../../lib/errors.js';

/**
 * 内置 Git MCP（git_mcp）：
 * - 平台自带、随 API 进程运行；工具：git_whoami / git_ensure_repo / git_commit_files / git_push；
 * - 通过 GitHub 官方 REST API 查仓 / 建仓，通过 git CLI 写入 / 提交 / 推送；
 * - Token 只在本次调用的内存与子进程环境变量里使用：不写进 URL、不写 .git/config、不进日志；
 * - 推流逻辑同时在 mcp/git/stdio.ts 中以 MCP(JSON-RPC) 形式暴露，其它 Agent 可复用。
 */

export type GitPlatformId = 'github';

export interface GitPlatformInfo {
  id: GitPlatformId;
  label: string;
  host: string;
  apiBase: string;
}

export const GIT_PLATFORMS: Record<GitPlatformId, GitPlatformInfo> = {
  github: { id: 'github', label: 'GitHub', host: 'github.com', apiBase: 'https://api.github.com' },
};

export function resolveGitPlatform(platform: string | undefined, allowedHosts: string[]): GitPlatformInfo {
  const info = platform ? GIT_PLATFORMS[platform as GitPlatformId] : undefined;
  if (!info || !allowedHosts.includes(info.host)) {
    throw new HttpError(400, 'GIT_HOST_NOT_ALLOWED', '当前仅支持白名单内的 Git 平台（GitHub）');
  }
  return info;
}

export function redactSecrets(text: string, secrets: string[]): string {
  let out = text;
  for (const s of secrets) {
    if (!s) continue;
    out = out.split(s).join('[REDACTED]');
    const basic = Buffer.from(`x-access-token:${s}`).toString('base64');
    out = out.split(basic).join('[REDACTED]');
  }
  return out;
}

/** 把 Token 注入为 git 子进程的 http.extraHeader（经 GIT_CONFIG_* 环境变量，不出现在命令行与配置文件里） */
export function authConfigEnv(token: string): Record<string, string> {
  const basic = Buffer.from(`x-access-token:${token}`).toString('base64');
  return {
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'http.extraHeader',
    GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}`,
  };
}

export function mapGitFailure(stderr: string, timedOut: boolean): HttpError {
  if (timedOut) return new HttpError(504, 'GIT_UNREACHABLE', '连接 Git 操作超时，请稍后重试');
  const t = stderr.toLowerCase();
  if (/authentication failed|could not read username|invalid username or password|permission denied|returned error: 401|returned error: 403/.test(t)) {
    return new HttpError(400, 'GIT_AUTH_FAILED', 'Token 无效或没有该仓库的写权限');
  }
  if (/repository not found|returned error: 404/.test(t)) {
    return new HttpError(404, 'GIT_REPO_NOT_FOUND', '仓库不存在或 Token 无权访问');
  }
  if (/rejected|non-fast-forward|protected branch|fetch first|failed to push/.test(t)) {
    return new HttpError(409, 'GIT_PUSH_REJECTED', '远端有新提交或分支受保护，请稍后重试');
  }
  return new HttpError(502, 'GIT_UNREACHABLE', '无法完成 Git 操作，请稍后重试');
}

interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

function runGit(args: string[], opts: { cwd: string; env?: Record<string, string>; timeoutMs?: number }): Promise<GitResult> {
  return new Promise((resolve) => {
    execFile(
      'git',
      args,
      {
        cwd: opts.cwd,
        timeout: opts.timeoutMs ?? 30_000,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '/bin/echo', ...opts.env },
      },
      (err, stdout, stderr) => {
        const errCode = err ? ((err as { code?: unknown }).code as number | string | undefined) : 0;
        const code = err ? (typeof errCode === 'number' ? errCode : 1) : 0;
        const timedOut = Boolean(err && (err as { killed?: boolean }).killed);
        if (err && code === 0) {
          // 超时被杀时 code 可能为 null：统一视为失败
          resolve({ code: 1, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') || String(err.message), timedOut });
          return;
        }
        resolve({ code, stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), timedOut });
      },
    );
  });
}

async function githubApi(
  info: GitPlatformInfo,
  token: string,
  method: 'GET' | 'POST',
  apiPath: string,
  body?: Record<string, unknown>,
): Promise<{ status: number; data: unknown }> {
  let res: Response;
  try {
    res = await fetch(`${info.apiBase}${apiPath}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'atoms-mvp',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new HttpError(502, 'GIT_UNREACHABLE', '无法连接 GitHub，请稍后重试');
  }
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    /* 非 JSON 响应 */
  }
  return { status: res.status, data };
}

/** 工具 git_whoami：校验 Token 并返回账号信息（不返回 Token） */
export async function gitWhoami(info: GitPlatformInfo, token: string): Promise<{ login: string; name: string | null }> {
  if (!token.trim()) throw new HttpError(400, 'GIT_AUTH_FAILED', '请填写 Git Token');
  const { status, data } = await githubApi(info, token, 'GET', '/user');
  if (status === 401 || status === 403) {
    throw new HttpError(400, 'GIT_AUTH_FAILED', 'Token 无效、已过期或没有权限');
  }
  if (status !== 200) throw new HttpError(502, 'GIT_UNREACHABLE', `GitHub 返回异常（HTTP ${status}）`);
  const u = data as { login?: unknown; name?: unknown };
  if (typeof u.login !== 'string' || !u.login) throw new HttpError(502, 'GIT_UNREACHABLE', 'GitHub 返回数据异常');
  return { login: u.login, name: typeof u.name === 'string' ? u.name : null };
}

export interface EnsuredRepo {
  fullName: string;
  htmlUrl: string;
  cloneUrl: string;
  created: boolean;
}

/** 工具 git_ensure_repo：查账号下是否已有该仓库，没有则自动创建（默认私有、空仓以便首推快进） */
export async function gitEnsureRepo(
  info: GitPlatformInfo,
  creds: { account: string; token: string },
  repoName: string,
  visibility: 'private' | 'public',
): Promise<EnsuredRepo> {
  const who = await gitWhoami(info, creds.token);
  const account = creds.account.trim();
  const get = await githubApi(info, creds.token, 'GET', `/repos/${encodeURIComponent(account)}/${encodeURIComponent(repoName)}`);
  if (get.status === 200) {
    const r = (get.data ?? {}) as { full_name?: unknown; html_url?: unknown; clone_url?: unknown };
    return {
      fullName: typeof r.full_name === 'string' ? r.full_name : `${account}/${repoName}`,
      htmlUrl: typeof r.html_url === 'string' ? r.html_url : `https://${info.host}/${account}/${repoName}`,
      cloneUrl: typeof r.clone_url === 'string' ? r.clone_url : `https://${info.host}/${account}/${repoName}.git`,
      created: false,
    };
  }
  if (get.status === 401 || get.status === 403) {
    throw new HttpError(400, 'GIT_AUTH_FAILED', 'Token 无效或无权访问该账户');
  }
  if (get.status !== 404) {
    throw new HttpError(502, 'GIT_UNREACHABLE', `GitHub 返回异常（HTTP ${get.status}）`);
  }

  const isOrg = who.login.toLowerCase() !== account.toLowerCase();
  const createPath = isOrg ? `/orgs/${encodeURIComponent(account)}/repos` : '/user/repos';
  const created = await githubApi(info, creds.token, 'POST', createPath, {
    name: repoName,
    private: visibility !== 'public',
    auto_init: false,
  });
  if (created.status === 201) {
    const r = (created.data ?? {}) as { full_name?: unknown; html_url?: unknown; clone_url?: unknown };
    return {
      fullName: typeof r.full_name === 'string' ? r.full_name : `${account}/${repoName}`,
      htmlUrl: typeof r.html_url === 'string' ? r.html_url : `https://${info.host}/${account}/${repoName}`,
      cloneUrl: typeof r.clone_url === 'string' ? r.clone_url : `https://${info.host}/${account}/${repoName}.git`,
      created: true,
    };
  }
  if (created.status === 401 || created.status === 403) {
    throw new HttpError(403, 'GIT_REPO_CREATE_FAILED', '无法自动创建仓库：请确认 Token 有建仓权限（classic 勾 repo，或 fine-grained 给 Administration 读写）');
  }
  if (created.status === 422) {
    throw new HttpError(400, 'GIT_REPO_CREATE_FAILED', '无法自动创建仓库：仓库名可能已被占用或不可用，请换一个仓库名');
  }
  throw new HttpError(502, 'GIT_UNREACHABLE', `GitHub 建仓失败（HTTP ${created.status}）`);
}

export interface GitPushOutcome {
  status: 'pushed' | 'unchanged';
  commitSha: string | null;
}

/** 工具 git_commit_files + git_push：把白名单文件提交并推送到远端分支（不删除仓库里已有的其它文件） */
export async function gitCommitAndPush(opts: {
  info: GitPlatformInfo;
  token: string;
  fullName: string;
  branch: string;
  files: Record<string, string>;
  message: string;
  author: { name: string; email: string };
}): Promise<GitPushOutcome> {
  const { info, token, fullName, branch, files, message, author } = opts;
  const dir = await mkdtemp(path.join(tmpdir(), 'atoms-git-'));
  const env = authConfigEnv(token);

  const run = async (args: string[]): Promise<GitResult> => {
    const res = await runGit(args, { cwd: dir, env });
    if (res.code !== 0) {
      // 仅把脱敏后的 stderr 用于错误归类；不把原始 stderr 抛给调用方
      throw mapGitFailure(redactSecrets(res.stderr, [token]), res.timedOut);
    }
    return res;
  };

  try {
    await run(['init', '-q']);
    await run(['symbolic-ref', 'HEAD', `refs/heads/${branch}`]);
    await run(['remote', 'add', 'origin', `https://${info.host}/${fullName}.git`]);

    // 尝试取远端现有分支：空仓 / 新仓会失败，视为全新开始
    let hasRemote = true;
    const fetchRes = await runGit(['fetch', '--depth=1', 'origin', branch], { cwd: dir, env });
    if (fetchRes.code !== 0) {
      const errText = redactSecrets(fetchRes.stderr, [token]).toLowerCase();
      const emptyRemote = /couldn't find remote ref|not found|does not exist|no such remote|empty repository/.test(errText);
      if (!emptyRemote) {
        throw mapGitFailure(redactSecrets(fetchRes.stderr, [token]), fetchRes.timedOut);
      }
      hasRemote = false;
    }
    if (hasRemote) await run(['checkout', '-q', '-B', branch, 'FETCH_HEAD']);

    for (const [name, content] of Object.entries(files)) {
      await writeFile(path.join(dir, name), content, 'utf8');
    }
    await run(['add', '--', ...Object.keys(files)]);

    const diffRes = await runGit(['diff', '--cached', '--quiet'], { cwd: dir, env });
    const hasChanges = diffRes.code !== 0;
    if (!hasChanges && hasRemote) {
      return { status: 'unchanged', commitSha: null };
    }

    await run([
      '-c',
      `user.name=${author.name}`,
      '-c',
      `user.email=${author.email}`,
      'commit',
      '-q',
      '-m',
      message,
    ]);
    await run(['push', '-q', 'origin', `HEAD:refs/heads/${branch}`]);
    const shaRes = await run(['rev-parse', '--short', 'HEAD']);
    return { status: 'pushed', commitSha: shaRes.stdout.trim() || null };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
