import type { KeySource } from '@atoms/shared';
import { EngineError, type LLMChunk, type LLMProvider, type LLMRequest } from './types.js';

export interface OpenAIProviderOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  keySource: KeySource;
  fetchImpl?: typeof fetch;
}

function mapHttpStatus(status: number): { code: EngineError['code']; message: string } {
  if (status === 401 || status === 403) {
    return { code: 'PROVIDER_AUTH_FAILED', message: 'API Key 无效、已过期或没有权限' };
  }
  if (status === 429) return { code: 'PROVIDER_RATE_LIMITED', message: '模型服务商限流，请稍后重试' };
  if (status === 402) return { code: 'PROVIDER_BALANCE_EXHAUSTED', message: '模型账户余额不足' };
  if (status === 404) {
    return {
      code: 'PROVIDER_UNREACHABLE',
      message: '接口返回 404，请检查 Base URL 是否正确（通常需要以 /v1 结尾，例如 https://api.deepseek.com/v1）',
    };
  }
  return { code: 'PROVIDER_UNREACHABLE', message: `模型服务商返回错误（HTTP ${status}）` };
}

function isAbort(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as { name?: string }).name === 'AbortError'
  );
}

/** 任意 OpenAI 兼容服务商（平台自备 Key 与 BYOK 共用） */
export class OpenAICompatibleProvider implements LLMProvider {
  readonly keySource: KeySource;
  readonly model: string;
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: OpenAIProviderOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, '');
    this.apiKey = opts.apiKey;
    this.model = opts.model;
    this.keySource = opts.keySource;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  async listModels(): Promise<string[]> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}/models`, {
        headers: { Authorization: `Bearer ${this.apiKey}`, Accept: 'application/json' },
        // 禁止跟随重定向：防止 Base URL 通过 30x 把请求（含 Authorization）带到内网 / 未知地址
        redirect: 'error',
      });
    } catch {
      throw new EngineError('PROVIDER_UNREACHABLE', '无法连接模型服务商，请检查 Base URL 或网络');
    }
    if (!res.ok) {
      const m = mapHttpStatus(res.status);
      throw new EngineError(m.code, m.message);
    }
    const data = (await res.json()) as { data?: Array<{ id?: unknown }> };
    return (data.data ?? [])
      .map((m) => m.id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0);
  }

  async *stream(req: LLMRequest): AsyncIterable<LLMChunk> {
    const body: Record<string, unknown> = {
      model: this.model,
      messages: [{ role: 'system', content: req.system }, ...req.messages],
      stream: true,
      stream_options: { include_usage: true },
    };
    // 不设输出 token 上限：不传 max_tokens，由模型/服务商自身决定最大输出（仅当调用方显式指定时才带）
    if (req.maxTokens != null) body.max_tokens = req.maxTokens;
    if (req.json) body.response_format = { type: 'json_object' };

    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.apiKey}`,
          Accept: 'text/event-stream',
        },
        body: JSON.stringify(body),
        signal: req.signal,
        redirect: 'error',
      });
    } catch (err) {
      if (isAbort(err)) throw err;
      throw new EngineError('PROVIDER_UNREACHABLE', '无法连接模型服务商，请检查 Base URL 或网络');
    }

    if (!res.ok || !res.body) {
      // 部分服务商不支持 response_format：400 时去掉该字段重试一次（由容错 JSON 解析兜底）
      if (res.status === 400 && req.json) {
        yield* this.stream({ ...req, json: false });
        return;
      }
      const m = mapHttpStatus(res.status);
      throw new EngineError(m.code, m.message);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let nl = buffer.indexOf('\n');
        while (nl !== -1) {
          const line = buffer.slice(0, nl).trim();
          buffer = buffer.slice(nl + 1);
          nl = buffer.indexOf('\n');
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload) continue;
          if (payload === '[DONE]') return;
          let parsed: unknown;
          try {
            parsed = JSON.parse(payload);
          } catch {
            continue;
          }
          const obj = parsed as {
            choices?: Array<{ delta?: { content?: unknown }; finish_reason?: unknown }>;
            usage?: { prompt_tokens?: unknown; completion_tokens?: unknown };
          };
          const delta = obj.choices?.[0]?.delta?.content;
          if (typeof delta === 'string' && delta.length > 0) yield { text: delta };
          const finishReason = obj.choices?.[0]?.finish_reason;
          if (typeof finishReason === 'string' && finishReason.length > 0) yield { finishReason };
          if (obj.usage && typeof obj.usage === 'object') {
            yield {
              usage: {
                prompt: Number(obj.usage.prompt_tokens) || 0,
                completion: Number(obj.usage.completion_tokens) || 0,
              },
            };
          }
        }
      }
    } catch (err) {
      if (isAbort(err)) throw err;
      throw new EngineError('PROVIDER_UNREACHABLE', '模型流式响应中断，请重试');
    } finally {
      try {
        await reader.cancel();
      } catch {
        /* ignore */
      }
    }
  }
}

export function createOpenAIProvider(opts: OpenAIProviderOptions): OpenAICompatibleProvider {
  return new OpenAICompatibleProvider(opts);
}
