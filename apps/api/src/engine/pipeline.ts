import { z } from 'zod';
import type { BuildEvent, BuildPlan, BuildSpec } from '@atoms/shared';
import {
  EngineError,
  addUsage,
  zeroUsage,
  type LLMProvider,
  type LLMRequest,
  type LLMUsage,
} from './types.js';
import {
  filePrompt,
  filePathOf,
  iteratePlanPrompt,
  planPrompt,
  repairPrompt,
  specPrompt,
  type FileKey,
} from './prompts.js';
import { validateFiles, type ValidationIssue } from './validators.js';

export const specSchema = z.object({
  appName: z.string().min(1).max(60),
  tagline: z.string().max(120),
  views: z
    .array(
      z.object({
        id: z.string().min(1).max(40),
        title: z.string().min(1).max(40),
        sections: z
          .array(
            z.object({
              name: z.string(),
              purpose: z.string(),
              components: z.array(z.string()),
            }),
          )
          .min(1)
          .max(6),
      }),
    )
    .min(1)
    .max(6),
  dataModel: z
    .array(
      z.object({
        entity: z.string(),
        fields: z.array(z.object({ name: z.string(), type: z.string() })),
        seedCount: z.number().int().min(0),
      }),
    )
    .max(10),
  design: z.object({
    style: z.string(),
    primaryColor: z.string(),
    accentColor: z.string(),
    tone: z.string(),
  }),
  outOfScope: z.array(z.string()).max(10),
});

export const planSchema = z.object({
  files: z
    .array(
      z.object({
        path: z.enum([
          'public/index.html',
          'public/styles.css',
          'public/app.js',
          'public/admin.html',
          'public/admin.js',
          'server.js',
          'db/schema.sql',
        ]),
        role: z.string(),
      }),
    )
    .min(7),
  routing: z.enum(['hash', 'single-view']),
  stateShape: z.record(z.string(), z.unknown()),
  storeKeys: z.array(z.string()),
  domContract: z.array(z.object({ id: z.string(), purpose: z.string() })),
  interactions: z.array(z.string()),
  apiRoutes: z
    .array(z.object({ method: z.string(), path: z.string(), auth: z.boolean(), purpose: z.string() }))
    .optional(),
});

const iteratePlanSchema = z.object({
  changeSummary: z.string().max(200),
  affect: z.array(z.enum(['html', 'css', 'js', 'admin_html', 'admin_js', 'server', 'sql'])).min(1),
});

const FILE_ORDER: Array<{
  file: FileKey;
  path:
    | 'public/index.html'
    | 'public/styles.css'
    | 'public/app.js'
    | 'public/admin.html'
    | 'public/admin.js'
    | 'server.js'
    | 'db/schema.sql';
}> = [
  { file: 'html', path: 'public/index.html' },
  { file: 'css', path: 'public/styles.css' },
  { file: 'js', path: 'public/app.js' },
  { file: 'admin_html', path: 'public/admin.html' },
  { file: 'admin_js', path: 'public/admin.js' },
  { file: 'server', path: 'server.js' },
  { file: 'sql', path: 'db/schema.sql' },
];

const DEFAULT_ROUTES = [
  { method: 'GET', path: '/api/health', auth: false, purpose: '健康检查' },
  { method: 'GET', path: '/api/data/:collection', auth: false, purpose: '读取数据' },
  { method: 'POST', path: '/api/data/:collection', auth: true, purpose: '新增数据（需登录）' },
  { method: 'PUT', path: '/api/data/:collection/:id', auth: true, purpose: '修改数据（需登录）' },
  { method: 'DELETE', path: '/api/data/:collection/:id', auth: true, purpose: '删除数据（需登录）' },
  { method: 'POST', path: '/api/auth/login', auth: false, purpose: '后台登录' },
  { method: 'POST', path: '/api/auth/logout', auth: false, purpose: '后台退出' },
  { method: 'GET', path: '/api/auth/me', auth: false, purpose: '当前登录态' },
];

export type EmitFn = (event: BuildEvent) => void;

/** 容错 JSON 解析：剥 markdown 围栏、截取首个平衡对象 */
export function parseJsonLoose(raw: string): unknown {
  let t = raw.trim();
  t = t.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  try {
    return JSON.parse(t);
  } catch {
    /* 继续尝试截取 */
  }
  const start = t.indexOf('{');
  if (start !== -1) {
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let i = start; i < t.length; i++) {
      const ch = t[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          try {
            return JSON.parse(t.slice(start, i + 1));
          } catch {
            break;
          }
        }
      }
    }
  }
  throw new Error('输出不是合法 JSON');
}

export function stripCodeFence(raw: string): string {
  let t = raw.trim();
  const m = /^```[a-zA-Z0-9_-]*\s*\n([\s\S]*?)\n?```\s*$/.exec(t);
  if (m && typeof m[1] === 'string') t = m[1].trim();
  return t;
}

function isAbort(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { name?: string }).name === 'AbortError';
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const err = new Error('aborted');
    err.name = 'AbortError';
    throw err;
  }
}

/** 调一次模型（流式收集），可选把 token 增量转成事件；返回完整文本与结束原因 */
async function collect(
  provider: LLMProvider,
  req: LLMRequest,
  usage: LLMUsage,
  hooks?: { onDelta?: (text: string) => void },
): Promise<{ text: string; truncated: boolean }> {
  let text = '';
  let finishReason: string | undefined;
  try {
    for await (const chunk of provider.stream(req)) {
      if (chunk.text) {
        text += chunk.text;
        hooks?.onDelta?.(chunk.text);
      }
      if (chunk.usage) addUsage(usage, chunk.usage);
      if (chunk.finishReason) finishReason = chunk.finishReason;
    }
  } catch (err) {
    if (isAbort(err)) throw err;
    if (err instanceof EngineError) throw err;
    throw new EngineError('PROVIDER_UNREACHABLE', err instanceof Error ? err.message : '模型调用失败');
  }
  return { text, truncated: finishReason === 'length' };
}

/**
 * 重试时给模型的补充提示：上一次输出被 max_tokens 截断（常见于带思考过程的推理模型）。
 * 不把截断的半截 JSON 回灌，只告知原因并要求更精简地输出同一结构。
 */
const TRUNCATED_RETRY_HINT =
  '\n\n注意：你上一次的输出因长度达到上限被截断，JSON 不完整。这次必须完整闭合 JSON：内容要更精简（role / purpose 控制在 30 字以内，减少 domContract、interactions 的条数），不要输出任何 JSON 之外的文字。';

// ---------------- Spec（Emma） ----------------

export async function generateSpec(
  provider: LLMProvider,
  idea: string,
  emit: EmitFn,
  signal?: AbortSignal,
): Promise<{ spec: BuildSpec; usage: LLMUsage }> {
  const usage = zeroUsage();
  emit({ type: 'stage_started', stage: 'spec' });
  let hint = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    throwIfAborted(signal);
    const base = specPrompt(idea);
    if (hint) base.messages = base.messages.map((m, i) => (i === base.messages.length - 1 ? { ...m, content: m.content + hint } : m));
    const { text: raw, truncated } = await collect(
      provider,
      { ...base, stage: 'spec', signal, payload: { idea } },
      usage,
      attempt === 0 ? { onDelta: (text) => emit({ type: 'delta', stage: 'spec', text }) } : undefined,
    );
    try {
      const spec = specSchema.parse(parseJsonLoose(raw)) as BuildSpec;
      emit({ type: 'stage_done', stage: 'spec', summary: `${spec.appName} · ${spec.views.length} 个视图` });
      emit({ type: 'spec_ready', spec });
      return { spec, usage };
    } catch (err) {
      if (attempt === 1) {
        throw new EngineError(
          'MODEL_OUTPUT_INVALID',
          truncated
            ? '方案输出被上限截断（JSON 不完整），请换用上下文/输出更长的模型或重试'
            : `方案格式不合法：${err instanceof Error ? err.message : '解析失败'}`,
        );
      }
      hint = truncated ? TRUNCATED_RETRY_HINT : '';
    }
  }
  throw new EngineError('MODEL_OUTPUT_INVALID', '方案格式不合法');
}

// ---------------- Plan（Bob） ----------------

export async function generatePlan(
  provider: LLMProvider,
  idea: string,
  spec: BuildSpec,
  emit: EmitFn,
  signal?: AbortSignal,
): Promise<{ plan: BuildPlan; usage: LLMUsage }> {
  const usage = zeroUsage();
  emit({ type: 'stage_started', stage: 'plan' });
  let hint = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    throwIfAborted(signal);
    const base = planPrompt(idea, spec);
    if (hint) base.messages = base.messages.map((m, i) => (i === base.messages.length - 1 ? { ...m, content: m.content + hint } : m));
    const { text: raw, truncated } = await collect(
      provider,
      { ...base, stage: 'plan', signal, payload: { idea, spec } },
      usage,
      attempt === 0 ? { onDelta: (text) => emit({ type: 'delta', stage: 'plan', text }) } : undefined,
    );
    try {
      const parsed = planSchema.parse(parseJsonLoose(raw)) as BuildPlan;
      // 保证五文件齐全（宽容处理模型少写/重复）
      const files = FILE_ORDER.map(({ path }) => {
        const hit = parsed.files.find((f) => f.path === path);
        return { path, role: hit?.role ?? `负责 ${path}` };
      });
      const plan: BuildPlan = {
        ...parsed,
        files,
        apiRoutes: parsed.apiRoutes && parsed.apiRoutes.length > 0 ? parsed.apiRoutes : DEFAULT_ROUTES,
      };
      emit({ type: 'stage_done', stage: 'plan', summary: '7 个文件 · 前台 + 后台 + Express 服务端 + Postgres 数据表' });
      return { plan, usage };
    } catch (err) {
      if (attempt === 1) {
        throw new EngineError(
          'MODEL_OUTPUT_INVALID',
          truncated
            ? '架构计划输出被上限截断（JSON 不完整），请换用输出上限更高的模型或重试'
            : `架构计划格式不合法：${err instanceof Error ? err.message : '解析失败'}`,
        );
      }
      // 截断重试：提示精简输出；否则用原有提示重试一次
      hint = truncated ? TRUNCATED_RETRY_HINT : '';
    }
  }
  throw new EngineError('MODEL_OUTPUT_INVALID', '架构计划格式不合法');
}

// ---------------- Files（Alex） ----------------

async function generateOneFile(
  provider: LLMProvider,
  file: FileKey,
  ctx: { idea: string; spec: BuildSpec; plan: BuildPlan; existingFiles?: Record<string, string>; instruction?: string },
  emit: EmitFn,
  usage: LLMUsage,
  signal?: AbortSignal,
): Promise<string> {
  const path = filePathOf(file);
  emit({ type: 'stage_started', stage: 'code', file: path });
  const base = filePrompt(file, ctx);
  // 输出 token 不设上限（不向服务商传 max_tokens）；仍保留对 finish_reason=length 的识别与一次精简重试，
  // 以兼容服务商自身对单次输出有硬上限（如推理模型 reasoning tokens 挤占输出）的情况。
  const FILE_TRUNCATED_HINT =
    '\n\n注意：你上一次输出因达到输出长度上限被截断，文件不完整。这次请在保持功能与结构完整的前提下更精简（合并重复规则、去掉冗余注释与重复选择器，控制在 300 行以内），确保输出完整结束。';
  let text = '';
  let truncated = false;
  for (let attempt = 0; attempt < 2; attempt++) {
    throwIfAborted(signal);
    const prompt =
      attempt === 0
        ? base
        : {
            ...base,
            messages: base.messages.map((m, i) =>
              i === base.messages.length - 1 ? { ...m, content: m.content + FILE_TRUNCATED_HINT } : m,
            ),
          };
    const req = {
      ...prompt,
      stage: file,
      signal,
      payload: {
        idea: ctx.idea,
        spec: ctx.spec,
        plan: ctx.plan,
        existing: ctx.existingFiles?.[path],
        instruction: ctx.instruction,
      },
    };
    // 第一次正常流式转发 delta；重试时先缓冲，只有结果完整才以外层 text 一次性替换展示（applyEvent 为追加式）
    const first = attempt === 0;
    text = '';
    let streamed = '';
    let r: { text: string; truncated: boolean };
    try {
      r = await collect(
        provider,
        req,
        usage,
        first
          ? { onDelta: (delta) => emit({ type: 'delta', stage: 'code', file: path, text: delta }) }
          : {
              onDelta: (delta) => {
                streamed += delta;
              },
            },
      );
    } catch (err) {
      // 网络/服务商在流式中途断开：先重试一次，第二次仍失败再抛出
      if (attempt === 0 && err instanceof EngineError && err.code === 'PROVIDER_UNREACHABLE') continue;
      throw err;
    }
    text = r.text;
    truncated = r.truncated;
    if (!truncated && text.trim().length > 0) break;
    if (!first) {
      // 第二次仍截断：交给 validator/repair 或直接报错前，尽量保留已有内容
      text = streamed || text;
    }
  }
  const cleaned = stripCodeFence(text).trim();
  if (!cleaned) throw new EngineError('MODEL_OUTPUT_INVALID', `${path} 生成结果为空`);
  if (truncated) {
    throw new EngineError(
      'MODEL_OUTPUT_INVALID',
      `${path} 生成内容被模型输出上限截断，请换用输出上限更高的模型或重试`,
    );
  }
  emit({ type: 'file_done', path, bytes: Buffer.byteLength(cleaned, 'utf8') });
  return cleaned;
}

export async function generateFiles(
  provider: LLMProvider,
  ctx: { idea: string; spec: BuildSpec; plan: BuildPlan },
  emit: EmitFn,
  signal?: AbortSignal,
): Promise<{ files: Record<string, string>; usage: LLMUsage }> {
  const usage = zeroUsage();
  const files: Record<string, string> = {};
  for (const { file, path } of FILE_ORDER) {
    throwIfAborted(signal);
    files[path] = await generateOneFile(provider, file, ctx, emit, usage, signal);
  }
  emit({ type: 'stage_done', stage: 'code', summary: '七个文件已生成' });
  return { files, usage };
}

// ---------------- Iterate（迭代） ----------------

/**
 * 运行栈固定：产物只有七个文件，后端必为 Node.js + Express。
 * 模型有时会顺着「改用 Python」这类指令把 changeSummary 写成「已改为 Python」，但实际代码没换栈。
 * 这里做一道兜底：若说明声称换到了非 Node 栈，而 server.js 仍是 express 实现，就把说明改成如实表述。
 */
export function sanitizeRuntimeSummary(summary: string, files: Record<string, string>): string {
  const server = files['server.js'] ?? '';
  const stillNode = /require\(["']express["']\)|from\s+["']express["']/.test(server);
  if (!stillNode) return summary;
  const claimsOtherStack =
    /(python|django|flask|fastapi|java|spring|golang|\bgo\b|rust|ruby|rails|php|laravel|node\s*改为|改为\s*python|换成\s*python)/i.test(
      summary,
    ) && /(改|换|迁移|重写|实现|采用|使用|用)/.test(summary);
  const alreadyHonest = /(固定|无法更换|不能更换|无法更改)/.test(summary);
  if (!claimsOtherStack || alreadyHonest) return summary;
  return '平台运行栈固定为 Node.js + Express（前端原生 JS），无法更换；已用现有栈实现指令要求的功能，后端仍为 server.js';
}

export async function iterateFiles(
  provider: LLMProvider,
  ctx: { idea: string; spec: BuildSpec; plan: BuildPlan; files: Record<string, string>; instruction: string },
  emit: EmitFn,
  signal?: AbortSignal,
): Promise<{ files: Record<string, string>; changeSummary: string; changed: string[]; usage: LLMUsage }> {
  const usage = zeroUsage();
  emit({ type: 'stage_started', stage: 'iterate' });
  const p = iteratePlanPrompt(ctx);
  const { text: raw } = await collect(
    provider,
    { ...p, stage: 'iterate', signal, payload: { idea: ctx.idea, files: ctx.files, instruction: ctx.instruction } },
    usage,
    { onDelta: (text) => emit({ type: 'delta', stage: 'iterate', text }) },
  );
  let affect: FileKey[];
  let changeSummary: string;
  try {
    const parsed = iteratePlanSchema.parse(parseJsonLoose(raw));
    affect = parsed.affect;
    changeSummary = parsed.changeSummary || `已更新：${ctx.instruction.slice(0, 60)}`;
  } catch {
    affect = ['html', 'css', 'js'];
    changeSummary = `已更新：${ctx.instruction.slice(0, 60)}`;
  }
  emit({ type: 'stage_done', stage: 'iterate', summary: changeSummary });

  const files: Record<string, string> = { ...ctx.files };
  const changed: string[] = [];
  for (const { file, path } of FILE_ORDER) {
    if (!affect.includes(file)) continue;
    throwIfAborted(signal);
    files[path] = await generateOneFile(
      provider,
      file,
      {
        idea: ctx.idea,
        spec: ctx.spec,
        plan: ctx.plan,
        existingFiles: ctx.files,
        instruction: ctx.instruction,
      },
      emit,
      usage,
      signal,
    );
    changed.push(path);
  }
  emit({ type: 'stage_done', stage: 'code', summary: `已更新 ${changed.length} 个文件` });
  return { files, changeSummary: sanitizeRuntimeSummary(changeSummary, files), changed, usage };
}

// ---------------- Validate + Repair（自动修复 ≤2 轮） ----------------

export async function validateAndRepair(
  provider: LLMProvider,
  ctx: { idea: string; spec: BuildSpec; plan: BuildPlan; files: Record<string, string> },
  emit: EmitFn,
  signal?: AbortSignal,
  maxRounds = 2,
): Promise<{ files: Record<string, string>; rounds: number; usage: LLMUsage }> {
  const usage = zeroUsage();
  let files = { ...ctx.files };
  emit({ type: 'stage_started', stage: 'review' });

  for (let round = 0; round <= maxRounds; round++) {
    throwIfAborted(signal);
    const issues: ValidationIssue[] = validateFiles(files);
    if (issues.length === 0) {
      emit({
        type: 'stage_done',
        stage: 'review',
        summary: round === 0 ? '校验通过，无需修复' : `第 ${round} 轮修复后校验通过`,
      });
      return { files, rounds: round, usage };
    }
    if (round === maxRounds) {
      throw new EngineError(
        'VALIDATION_FAILED',
        `自动修复 ${maxRounds} 轮后仍有问题：${issues.slice(0, 3).map((i) => `${i.file} ${i.message}`).join('；')}`,
      );
    }
    emit({ type: 'repair', round: round + 1, issues: issues.map((i) => `${i.file}: ${i.message}`) });

    const byFile = new Map<string, string[]>();
    for (const issue of issues) {
      const list = byFile.get(issue.file) ?? [];
      list.push(issue.message);
      byFile.set(issue.file, list);
    }
    for (const { file, path } of FILE_ORDER) {
      const fileIssues = byFile.get(path);
      if (!fileIssues || fileIssues.length === 0) continue;
      emit({ type: 'stage_started', stage: 'review', file: path });
      const base = repairPrompt(file, files[path] ?? '', fileIssues);
      const { text: raw } = await collect(
        provider,
        {
          ...base,
          stage: 'repair',
          signal,
          payload: { idea: ctx.idea, spec: ctx.spec, plan: ctx.plan, file: path, content: files[path] ?? '', issues: fileIssues },
        },
        usage,
        { onDelta: (delta) => emit({ type: 'delta', stage: 'code', file: path, text: delta }) },
      );
      const cleaned = stripCodeFence(raw).trim();
      if (cleaned) files[path] = cleaned;
    }
    files = { ...files };
  }
  return { files, rounds: maxRounds, usage };
}
