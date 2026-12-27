import { describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BuildEvent } from '@atoms/shared';
import { MockProvider } from '../src/engine/mockProvider.js';
import * as pipeline from '../src/engine/pipeline.js';
import * as prompts from '../src/engine/prompts.js';
import { validateFiles } from '../src/engine/validators.js';
import { createOpenAIProvider } from '../src/engine/openaiProvider.js';
import { EngineError, type LLMProvider, type LLMRequest } from '../src/engine/types.js';
import { PUBLISH_CSP, buildPublishedHtml } from '../src/lib/publishHtml.js';
import {
  authConfigEnv,
  mapGitFailure,
  redactSecrets,
  resolveGitPlatform,
} from '../src/mcp/git/index.js';
import { HttpError } from '../src/lib/errors.js';
import { readModelHeaders, resolveActiveModel } from '../src/lib/modelResolver.js';
import { makeByokTestConfig } from './testConfig.js';

const IDEA = '帮我做一个社区咖啡店官网，有菜单和预约表单';

describe('内置演示引擎跑通完整流水线', () => {
  it('spec → plan → 七文件（全栈）→ 校验 → 颜色迭代', async () => {
    const provider = new MockProvider('mock-builder-v1');
    const events: BuildEvent[] = [];
    const emit = (e: BuildEvent): void => {
      events.push(e);
    };

    const { spec } = await pipeline.generateSpec(provider, IDEA, emit);
    expect(spec.appName).toBe('社区咖啡店');
    expect(spec.views.length).toBeGreaterThanOrEqual(2);
    expect(events.some((e) => e.type === 'spec_ready')).toBe(true);

    const { plan } = await pipeline.generatePlan(provider, IDEA, spec, emit);
    expect(plan.files.map((f) => f.path)).toEqual([
      'public/index.html',
      'public/styles.css',
      'public/app.js',
      'public/admin.html',
      'public/admin.js',
      'server.js',
      'db/schema.sql',
    ]);

    const { files } = await pipeline.generateFiles(provider, { idea: IDEA, spec, plan }, emit);
    expect(Object.keys(files).sort()).toEqual([
      'db/schema.sql',
      'public/admin.html',
      'public/admin.js',
      'public/app.js',
      'public/index.html',
      'public/styles.css',
      'server.js',
    ]);
    expect(validateFiles(files)).toEqual([]);
    expect(files['server.js']).toContain('/api/health');
    expect(files['db/schema.sql']).toContain('CREATE TABLE');
    expect(events.filter((e) => e.type === 'file_done')).toHaveLength(7);

    const iter = await pipeline.iterateFiles(
      provider,
      { idea: IDEA, spec, plan, files, instruction: '把主色改成墨绿' },
      emit,
    );
    expect(iter.changed).toEqual(['public/styles.css']);
    expect(iter.files['public/styles.css']).toContain('--primary: #047857');
    expect(validateFiles(iter.files)).toEqual([]);
    expect(iter.changeSummary).toContain('墨绿');
  });

  it('校验能发现缺文件 / JS 语法错 / CSS 花括号不配对 / 后端缺健康检查', () => {
    const bad = validateFiles({
      'public/index.html': '<html><body><div id="app"></div></body></html>',
      'public/styles.css': 'body { color: red; ',
      'public/app.js': 'function broken( {',
      'public/admin.html': '<html><body><input type="password" /></body></html>',
      'public/admin.js': 'function broken( {',
      'server.js': 'const x = 1;',
      'db/schema.sql': '-- empty',
    });
    const files = bad.map((b) => b.file);
    expect(files).toContain('public/index.html');
    expect(files).toContain('public/styles.css');
    expect(files).toContain('public/app.js');
    expect(files).toContain('server.js');
    expect(files).toContain('db/schema.sql');
    const missing = validateFiles({});
    expect(missing.map((i) => i.message).join('|')).toContain('缺少');
  });

  it('校验能发现生成物的接口契约缺陷：前台调用需登录写接口、id 按数字校验、NOT NULL 无 DEFAULT', () => {
    const base = new MockProvider('mock-builder-v1');
    const baseFiles = async () => {
      const provider = new MockProvider('mock-builder-v1');
      const emit = (): void => undefined;
      const { spec } = await pipeline.generateSpec(provider, IDEA, emit);
      const { plan } = await pipeline.generatePlan(provider, IDEA, spec, emit);
      const { files } = await pipeline.generateFiles(provider, { idea: IDEA, spec, plan }, emit);
      return files;
    };
    return baseFiles().then((files) => {
      // 前台公开脚本里用 POST /api/data/<collection>（需登录）→ 应报错
      const appJs = `${files['public/app.js']}\nfetch('/api/data/reservations', { method: 'POST', body: '{}' });`;
      const a = validateFiles({ ...files, 'public/app.js': appJs });
      expect(a.some((i) => i.file === 'public/app.js' && /公开|未登录|api\/public/.test(i.message))).toBe(true);

      // GET /api/data/... 读 + POST /api/public/... 公开写 → 不应误报
      const goodJs = `${files['public/app.js']}\nfetch('/api/data/menuItems?limit=200');\nfetch('/api/public/reservations', { method: 'POST', body: JSON.stringify({ name: 'x' }) });`;
      const g = validateFiles({ ...files, 'public/app.js': goodJs });
      expect(g.some((i) => i.file === 'public/app.js' && /未登录会 401/.test(i.message))).toBe(false);

      // server.js 把 uuid 主键按纯数字校验 → 应报错
      const srv = `${files['server.js']}\nfunction parseId(value) {\n  if (!/^\\d{1,15}$/.test(String(value))) return null;\n  return Number(value);\n}\n`;
      const b = validateFiles({ ...files, 'server.js': srv });
      expect(b.some((i) => i.file === 'server.js' && /uuid/.test(i.message))).toBe(true);

      // schema 里 NOT NULL 但无 DEFAULT 的列 → 应报错
      const sql = `${files['db/schema.sql']}\nCREATE TABLE IF NOT EXISTS notes (\n  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),\n  title text NOT NULL,\n  body text DEFAULT ''\n);\n`;
      const c = validateFiles({ ...files, 'db/schema.sql': sql });
      expect(c.some((i) => i.file === 'db/schema.sql' && /NOT NULL/.test(i.message) && /title/.test(i.message))).toBe(true);

      // Mock 产物本身应全部通过
      expect(validateFiles(files)).toEqual([]);
    });
  });

  it('自动修复：第一次生成坏了，修复一轮后通过', async () => {
    const base = new MockProvider('mock-builder-v1');
    const events: BuildEvent[] = [];
    const emit = (e: BuildEvent): void => {
      events.push(e);
    };
    const idea = IDEA;
    const { spec } = await pipeline.generateSpec(base, idea, emit);
    const { plan } = await pipeline.generatePlan(base, idea, spec, emit);

    let brokenOnce = true;
    const flaky: LLMProvider = {
      keySource: 'byok',
      model: 'flaky',
      async *stream(req: LLMRequest) {
        if (req.stage === 'js' && brokenOnce) {
          brokenOnce = false;
          yield { text: 'function broken( {' };
          return;
        }
        yield* base.stream(req);
      },
    };

    const { files } = await pipeline.generateFiles(flaky, { idea, spec, plan }, emit);
    expect(validateFiles(files).length).toBeGreaterThan(0);

    const rep = await pipeline.validateAndRepair(base, { idea, spec, plan, files }, emit);
    expect(rep.rounds).toBe(1);
    expect(validateFiles(rep.files)).toEqual([]);
    expect(events.some((e) => e.type === 'repair')).toBe(true);
  });

  it('模型流式中途中断（PROVIDER_UNREACHABLE）：单个文件生成自动重试一次后成功', async () => {
    const base = new MockProvider('mock-builder-v1');
    const events: BuildEvent[] = [];
    const emit = (e: BuildEvent): void => {
      events.push(e);
    };
    const { spec } = await pipeline.generateSpec(base, IDEA, emit);
    const { plan } = await pipeline.generatePlan(base, IDEA, spec, emit);

    let cssCalls = 0;
    const flaky: LLMProvider = {
      keySource: 'byok',
      model: 'flaky-stream',
      async *stream(req: LLMRequest) {
        if (req.stage === 'css') {
          cssCalls++;
          if (cssCalls === 1) {
            yield { text: 'body { color: red;' };
            throw new EngineError('PROVIDER_UNREACHABLE', '模型流式响应中断，请重试');
          }
        }
        yield* base.stream(req);
      },
    };

    const { files } = await pipeline.generateFiles(flaky, { idea: IDEA, spec, plan }, emit);
    expect(cssCalls).toBe(2);
    expect(files['public/styles.css']).toContain('--primary');
    expect(validateFiles(files)).toEqual([]);
  });

  it('推理模型截断重试：plan 首次被 max_tokens 截断（finish_reason=length），带着精简提示重试后成功', async () => {
    const base = new MockProvider('mock-builder-v1');
    const events: BuildEvent[] = [];
    const emit = (e: BuildEvent): void => {
      events.push(e);
    };
    const { spec } = await pipeline.generateSpec(base, IDEA, emit);

    let planCalls = 0;
    let retryPrompt = '';
    const reasoning: LLMProvider = {
      keySource: 'byok',
      model: 'reasoning-m',
      async *stream(req: LLMRequest) {
        if (req.stage === 'plan') {
          planCalls++;
          if (planCalls === 1) {
            yield { text: '{"files":[{"path":"public/index.html","role":"截断的半截 JSON' };
            yield { finishReason: 'length' };
            return;
          }
          retryPrompt = req.messages[req.messages.length - 1]?.content ?? '';
        }
        yield* base.stream(req);
      },
    };

    const { plan } = await pipeline.generatePlan(reasoning, IDEA, spec, emit);
    expect(planCalls).toBe(2);
    expect(retryPrompt).toContain('长度达到上限被截断');
    expect(plan.files).toHaveLength(7);
  });

  it('截断重试仍失败：报 MODEL_OUTPUT_INVALID 且说明被上限截断', async () => {
    const base = new MockProvider('mock-builder-v1');
    const events: BuildEvent[] = [];
    const emit = (e: BuildEvent): void => {
      events.push(e);
    };
    const { spec } = await pipeline.generateSpec(base, IDEA, emit);
    const alwaysTruncated: LLMProvider = {
      keySource: 'byok',
      model: 'tiny',
      async *stream(req: LLMRequest) {
        if (req.stage === 'plan') {
          yield { text: '{"files":[' };
          yield { finishReason: 'length' };
          return;
        }
        yield* base.stream(req);
      },
    };
    let caught: unknown;
    try {
      await pipeline.generatePlan(alwaysTruncated, IDEA, spec, emit);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(EngineError);
    expect((caught as EngineError).code).toBe('MODEL_OUTPUT_INVALID');
    expect((caught as EngineError).message).toContain('截断');
  });
});

describe('发布页 HTML 拼装', () => {
  it('内联 CSS/JS、去掉外链引用、注入 appStore 运行时、内容里的 $ 不被当成替换模式', () => {
    const files = {
      'index.html':
        '<!doctype html><html><head><link rel="stylesheet" href="styles.css" /></head><body><div id="app"></div><script src="app.js"></script></body></html>',
      'styles.css': 'body { color: red; } /* $& $1 $$ */',
      'app.js': 'window.__x = "a$&b"; console.log("ok");',
    };
    const out = buildPublishedHtml(files);
    expect(out).not.toContain('href="styles.css"');
    expect(out).not.toContain('src="app.js"');
    expect(out).toContain('<style>');
    expect(out).toContain('/* $& $1 $$ */');
    expect(out).toContain('window.__x = "a$&b"');
    expect(out).toContain('window.appStore');
    expect(PUBLISH_CSP).toContain('sandbox allow-scripts');
  });
});

describe('OpenAI 兼容 Provider（SSE 解析）', () => {
  it('不设输出上限：默认请求体不带 max_tokens；仅调用方显式指定时才带', async () => {
    const seen: Array<Record<string, unknown>> = [];
    const server = createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        seen.push(JSON.parse(raw) as Record<string, unknown>);
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n');
        res.write('data: [DONE]\n\n');
        res.end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    try {
      const p = createOpenAIProvider({
        baseUrl: `http://127.0.0.1:${port}/v1`,
        apiKey: 'k',
        model: 'm',
        keySource: 'byok',
      });
      const drain = async (req: { maxTokens?: number }) => {
        for await (const _ of p.stream({ stage: 'spec', system: 's', messages: [{ role: 'user', content: 'hi' }], ...req })) {
          void _;
        }
      };
      await drain({});
      await drain({ maxTokens: 2048 });
      expect(seen).toHaveLength(2);
      expect('max_tokens' in (seen[0] ?? {})).toBe(false);
      expect(seen[1]?.max_tokens).toBe(2048);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('各阶段提示词均不携带 maxTokens（输出不设限）', () => {
    const spec = {
      appName: '测试',
      tagline: 'x',
      views: [{ id: 'home', title: '首页', sections: [{ name: 'a', purpose: 'b', components: ['c'] }] }],
      dataModel: [],
      design: { style: 's', primaryColor: '#000', accentColor: '#111', tone: 't' },
      outOfScope: [],
    };
    const plan = {
      files: [],
      routing: 'hash',
      stateShape: {},
      storeKeys: [],
      domContract: [],
      interactions: [],
      apiRoutes: [],
    };
    expect(prompts.specPrompt(IDEA).maxTokens).toBeUndefined();
    expect(prompts.planPrompt(IDEA, spec).maxTokens).toBeUndefined();
    expect(
      prompts.filePrompt('css', { idea: IDEA, spec, plan, existingFiles: { 'public/styles.css': 'body{}' }, instruction: '改色' }).maxTokens,
    ).toBeUndefined();
    expect(prompts.iteratePlanPrompt({ idea: IDEA, spec, files: {}, instruction: '改色' }).maxTokens).toBeUndefined();
    expect(prompts.repairPrompt('css', 'body{}', ['x']).maxTokens).toBeUndefined();
  });

  it('迭代提示词声明运行栈固定：要求换 Python/框架时不得改栈、不得谎称已改', () => {
    const spec = {
      appName: 'x',
      tagline: '',
      views: [],
      dataModel: [],
      design: { style: 's', primaryColor: '#000', accentColor: '#111', tone: 't' },
      outOfScope: [],
    };
    const plan = { files: [], routing: 'hash', stateShape: {}, storeKeys: [], domContract: [], interactions: [], apiRoutes: [] };
    const iter = prompts.iteratePlanPrompt({ idea: IDEA, spec, files: {}, instruction: '后端用python实现吧' });
    expect(iter.system).toContain('Node.js + Express');
    expect(iter.system).toContain('Python');
    expect(iter.system).toMatch(/无法更换|固定/);
    const file = prompts.filePrompt('server', { idea: IDEA, spec, plan, existingFiles: { 'server.js': 'x' }, instruction: '后端用python实现吧' });
    expect(file.messages[0]?.content).toContain('运行栈固定');
    expect(file.messages[0]?.content).toContain('Node.js + Express');
  });

  it('变更说明兜底：谎称已改为 Python 但 server.js 仍是 express 时，改成如实表述', () => {
    const nodeFiles = { 'server.js': "const express = require('express');\nconst app = express();" };
    const claims = pipeline.sanitizeRuntimeSummary('后端实现语言由 Node.js/Express 改为 Python，接口契约不变', nodeFiles);
    expect(claims).toContain('运行栈固定');
    expect(claims).toContain('Node.js + Express');
    expect(claims).not.toMatch(/改为 Python/);
    // 已经如实说明的不重复改写
    const honest = '平台运行栈固定为 Node.js + Express，无法更换；功能保持不变';
    expect(pipeline.sanitizeRuntimeSummary(honest, nodeFiles)).toBe(honest);
    // 普通说明（不涉及换栈）保持原样
    const normal = '把主色改为墨绿，并新增本周活动区块';
    expect(pipeline.sanitizeRuntimeSummary(normal, nodeFiles)).toBe(normal);
    // 真的不是 express 实现时不动（例如内部测试/未来扩展）
    const other = { 'server.js': 'from flask import Flask' };
    expect(pipeline.sanitizeRuntimeSummary('后端改为 Python', other)).toBe('后端改为 Python');
  });

  it('流式解析文本与 usage；401 映射为 PROVIDER_AUTH_FAILED', async () => {
    const server = createServer((req, res) => {
      if (req.headers.authorization !== 'Bearer test-key') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end('{"error":{"message":"bad key"}}');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"content":"你"}}]}\n\n');
      res.write('data: {"choices":[{"delta":{"content":"好"}}]}\n\n');
      res.write('data: {"choices":[],"usage":{"prompt_tokens":5,"completion_tokens":2}}\n\n');
      res.write('data: [DONE]\n\n');
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;

    try {
      const ok = createOpenAIProvider({
        baseUrl: `http://127.0.0.1:${port}/v1`,
        apiKey: 'test-key',
        model: 'm',
        keySource: 'byok',
      });
      let text = '';
      let prompt = 0;
      let completion = 0;
      for await (const chunk of ok.stream({ stage: 'spec', system: 's', messages: [{ role: 'user', content: 'hi' }] })) {
        if (chunk.text) text += chunk.text;
        if (chunk.usage) {
          prompt += chunk.usage.prompt;
          completion += chunk.usage.completion;
        }
      }
      expect(text).toBe('你好');
      expect(prompt).toBe(5);
      expect(completion).toBe(2);

      const bad = createOpenAIProvider({
        baseUrl: `http://127.0.0.1:${port}/v1`,
        apiKey: 'wrong-key',
        model: 'm',
        keySource: 'byok',
      });
      let caught: unknown;
      try {
        for await (const _ of bad.stream({ stage: 'spec', system: 's', messages: [{ role: 'user', content: 'hi' }] })) {
          void _;
        }
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(EngineError);
      expect((caught as EngineError).code).toBe('PROVIDER_AUTH_FAILED');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('内置 git_mcp 纯函数', () => {
  it('脱敏、鉴权注入、平台白名单与错误映射', () => {
    const redacted = redactSecrets('fatal: Authentication failed for abc-secret-token', ['abc-secret-token']);
    expect(redacted).not.toContain('abc-secret-token');
    const env = authConfigEnv('tok123');
    const decoded = Buffer.from(String(env.GIT_CONFIG_VALUE_0).replace('Authorization: Basic ', ''), 'base64').toString('utf8');
    expect(decoded).toBe('x-access-token:tok123');
    expect(env.GIT_CONFIG_KEY_0).toBe('http.extraHeader');

    expect(resolveGitPlatform('github', ['github.com']).host).toBe('github.com');
    let err: unknown;
    try {
      resolveGitPlatform('github', []);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(HttpError);
    expect((err as HttpError).code).toBe('GIT_HOST_NOT_ALLOWED');

    expect(mapGitFailure('remote: Authentication failed for user', false).code).toBe('GIT_AUTH_FAILED');
    expect(mapGitFailure('! [rejected] main -> main (fetch first)', false).code).toBe('GIT_PUSH_REJECTED');
    expect(mapGitFailure('Could not resolve host: github.com', false).code).toBe('GIT_UNREACHABLE');
  });
});
