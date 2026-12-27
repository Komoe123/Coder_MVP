import type { KeySource } from '@atoms/shared';
import type { AppConfig, ByokProviderConfig } from './config.js';
import { HttpError } from './errors.js';
import { MockProvider } from '../engine/mockProvider.js';
import { createOpenAIProvider, type OpenAICompatibleProvider } from '../engine/openaiProvider.js';
import type { LLMProvider } from '../engine/types.js';

export interface ResolvedModel {
  provider: LLMProvider;
  keySource: KeySource;
  providerId: string;
  model: string;
}

export interface ModelHeaders {
  keySource?: string;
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
    keySource: pick('x-key-source'),
    byokProvider: pick('x-byok-provider'),
    byokModel: pick('x-byok-model'),
    byokKey: pick('x-byok-key'),
  };
}

export function buildByokProvider(providerConfig: ByokProviderConfig, apiKey: string, model: string): OpenAICompatibleProvider {
  return createOpenAIProvider({ baseUrl: providerConfig.baseUrl, apiKey, model, keySource: 'byok' });
}

export function requireByokInputs(
  headers: Pick<ModelHeaders, 'byokProvider' | 'byokModel' | 'byokKey'>,
  config: AppConfig,
): { providerConfig: ByokProviderConfig; model: string; apiKey: string } {
  const providerConfig = config.byokProviders.find((p) => p.id === headers.byokProvider);
  if (!providerConfig) throw new HttpError(400, 'VALIDATION_FAILED', 'BYOK 服务商不在白名单内');
  const model = (headers.byokModel ?? '').trim();
  const apiKey = (headers.byokKey ?? '').trim();
  if (!model) throw new HttpError(400, 'VALIDATION_FAILED', '缺少 BYOK 模型名称');
  if (!apiKey) throw new HttpError(400, 'VALIDATION_FAILED', '缺少 BYOK API Key');
  return { providerConfig, model, apiKey };
}

/** 按请求头决定本次运行用哪条模型通道（平台额度 / 用户自带 Key） */
export function resolveActiveModel(headers: ModelHeaders, config: AppConfig): ResolvedModel {
  if (headers.keySource === 'byok') {
    const { providerConfig, model, apiKey } = requireByokInputs(headers, config);
    return {
      provider: buildByokProvider(providerConfig, apiKey, model),
      keySource: 'byok',
      providerId: providerConfig.id,
      model,
    };
  }
  if (config.platform.mode === 'mock') {
    return {
      provider: new MockProvider(config.platform.defaultModel),
      keySource: 'platform',
      providerId: 'platform',
      model: config.platform.defaultModel,
    };
  }
  return {
    provider: createOpenAIProvider({
      baseUrl: config.platform.baseUrl ?? '',
      apiKey: config.platform.apiKey ?? '',
      model: config.platform.defaultModel,
      keySource: 'platform',
    }),
    keySource: 'platform',
    providerId: 'platform',
    model: config.platform.defaultModel,
  };
}

export function resolvePlatformModel(config: AppConfig): ResolvedModel {
  return resolveActiveModel({}, config);
}

export function maskSecret(secret: string): string {
  if (secret.length <= 8) return '****';
  return `${secret.slice(0, 3)}…${secret.slice(-4)}`;
}
