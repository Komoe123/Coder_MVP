import type { KeySource } from '@atoms/shared';
import type { AppConfig, ByokProviderConfig } from './config.js';
import { HttpError } from './errors.js';
import { createOpenAIProvider, type OpenAICompatibleProvider } from '../engine/openaiProvider.js';
import type { LLMProvider } from '../engine/types.js';

export interface ResolvedModel {
  provider: LLMProvider;
  keySource: KeySource;
  providerId: string;
  model: string;
}

export interface ModelHeaders {
  byokProvider?: string;
  byokModel?: string;
  byokKey?: string;
}

type HeadersLike = Record<string, string | string[] | undefined>;

export function readModelHeaders(headers: HeadersLike): ModelHeaders {
  const pick = (k: string): string | undefined => {
    const v = headers[k];
    return Array.isArray(v) ? v[0] : v;
  };
  return {
    byokProvider: pick('x-byok-provider')?.trim(),
    byokModel: pick('x-byok-model')?.trim(),
    byokKey: pick('x-byok-key')?.trim(),
  };
}

export function buildByokProvider(providerConfig: ByokProviderConfig, apiKey: string, model: string): OpenAICompatibleProvider {
  return createOpenAIProvider({ baseUrl: providerConfig.baseUrl, apiKey, model, keySource: 'byok' });
}

export function requireByokInputs(
  headers: ModelHeaders,
  config: AppConfig,
): { providerConfig: ByokProviderConfig; model: string; apiKey: string } {
  const providerConfig = config.byokProviders.find((p) => p.id === headers.byokProvider);
  if (!providerConfig) {
    throw new HttpError(400, 'API_KEY_REQUIRED', '未选择模型服务商（或不在平台白名单内），请到「设置 → 模型接入」重新配置');
  }
  const model = (headers.byokModel ?? '').trim();
  const apiKey = (headers.byokKey ?? '').trim();
  if (!model) throw new HttpError(400, 'API_KEY_REQUIRED', '尚未填写模型名称，请到「设置 → 模型接入」填写');
  if (!apiKey) throw new HttpError(400, 'API_KEY_REQUIRED', '尚未填写大模型 API Key，请到「设置 → 模型接入」填写');
  return { providerConfig, model, apiKey };
}

/**
 * 解析本次运行使用的模型：MVP 不设平台额度，只接受请求头里的用户自带 Key。
 * Key 仅在本进程内存中使用，不写入数据库、不写入日志、不进入 prompt。
 */
export function resolveActiveModel(headers: ModelHeaders, config: AppConfig): ResolvedModel {
  const { providerConfig, model, apiKey } = requireByokInputs(headers, config);
  return {
    provider: buildByokProvider(providerConfig, apiKey, model),
    keySource: 'byok',
    providerId: providerConfig.id,
    model,
  };
}

export function maskSecret(secret: string): string {
  if (secret.length <= 8) return '****';
  return `${secret.slice(0, 3)}…${secret.slice(-4)}`;
}
