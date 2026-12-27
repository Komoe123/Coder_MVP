import type { ErrorCode, KeySource } from '@atoms/shared';

export type EngineStage =
  | 'spec'
  | 'plan'
  | 'html'
  | 'css'
  | 'js'
  | 'admin_html'
  | 'admin_js'
  | 'server'
  | 'sql'
  | 'iterate'
  | 'repair';

export interface LLMRequest {
  stage: EngineStage;
  system: string;
  messages: Array<{ role: 'user' | 'assistant'; content: string }>;
  json?: boolean;
  maxTokens?: number;
  signal?: AbortSignal;
  /** 结构化上下文：真实模型从 messages 读；内置演示引擎（mock）从这里读，保证离线可跑 */
  payload?: Record<string, unknown>;
}

export interface LLMUsage {
  prompt: number;
  completion: number;
}

export interface LLMChunk {
  text?: string;
  usage?: LLMUsage;
  /** OpenAI 兼容响应里的 finish_reason（stop / length / content_filter …），用于识别输出被 max_tokens 截断 */
  finishReason?: string;
}

export interface LLMProvider {
  readonly keySource: KeySource;
  readonly model: string;
  stream(req: LLMRequest): AsyncIterable<LLMChunk>;
}

export class EngineError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = 'EngineError';
    this.code = code;
  }
}

export function zeroUsage(): LLMUsage {
  return { prompt: 0, completion: 0 };
}

export function addUsage(target: LLMUsage, delta: LLMUsage | undefined): LLMUsage {
  if (delta) {
    target.prompt += delta.prompt;
    target.completion += delta.completion;
  }
  return target;
}
