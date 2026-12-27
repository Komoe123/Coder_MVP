import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import type { KeySource } from '@atoms/shared';
import type { AppConfig } from './config.js';
import { HttpError } from './errors.js';
import { createOpenAIProvider, type OpenAICompatibleProvider } from '../engine/openaiProvider.js';
import type { LLMProvider } from '../engine/types.js';

export interface ResolvedModel {
  provider: LLMProvider;
  keySource: KeySource;
  /** 模型接口主机（用于运行记录展示，不含 Key / 路径） */
  providerHost: string;
  /** 规范化后的 Base URL（例如 https://api.deepseek.com/v1） */
  baseUrl: string;
  model: string;
}

export interface ModelHeaders {
  byokBaseUrl?: string;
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
    byokBaseUrl: pick('x-byok-base-url')?.trim(),
    byokModel: pick('x-byok-model')?.trim(),
    byokKey: pick('x-byok-key')?.trim(),
  };
}

/** 主机白名单匹配：精确域名 / *.example.com（含自身与子域）/ *（任意公网 https 域名） */
export function isHostAllowed(host: string, allowed: readonly string[]): boolean {
  const h = host.toLowerCase();
  return allowed.some((ruleRaw) => {
    const rule = ruleRaw.trim().toLowerCase();
    if (!rule) return false;
    if (rule === '*') return true;
    if (rule.startsWith('*.')) {
      const suffix = rule.slice(2);
      return h === suffix || h.endsWith(`.${suffix}`);
    }
    return h === rule;
  });
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let out = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const n = Number(p);
    if (n > 255) return null;
    out = (out << 8) | n;
  }
  return out >>> 0;
}

function isPrivateIpv4(ip: string): boolean {
  const n = ipv4ToInt(ip);
  if (n === null) return true;
  const ranges: Array<[string, number]> = [
    ['0.0.0.0', 8],
    ['10.0.0.0', 8],
    ['100.64.0.0', 10],
    ['127.0.0.0', 8],
    ['169.254.0.0', 16],
    ['172.16.0.0', 12],
    ['192.0.0.0', 24],
    ['192.168.0.0', 16],
    ['198.18.0.0', 15],
    ['224.0.0.0', 4],
    ['240.0.0.0', 4],
  ];
  return ranges.some(([base, bits]) => {
    const b = ipv4ToInt(base);
    if (b === null) return false;
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    return (n & mask) === (b & mask);
  });
}

function expandIpv6(ip: string): string[] | null {
  const lower = ip.toLowerCase().split('%')[0] ?? '';
  const halves = lower.split('::');
  if (halves.length > 2) return null;
  const parseSide = (s: string): string[] => (s ? s.split(':') : []);
  const left = parseSide(halves[0] ?? '');
  const right = halves.length === 2 ? parseSide(halves[1] ?? '') : [];
  const missing = 8 - left.length - right.length;
  if (halves.length === 1 && missing !== 0) return null;
  if (missing < 0) return null;
  const groups = [...left, ...Array.from({ length: missing }, () => '0'), ...right];
  return groups.map((g) => g.padStart(4, '0'));
}

/** 拦截内网 / 环回 / 链路本地 / 元数据 IP；不认识的格式一律视为危险 */
export function isPrivateIp(ip: string): boolean {
  const version = isIP(ip);
  if (version === 4) return isPrivateIpv4(ip);
  if (version === 6) {
    const g = expandIpv6(ip);
    if (!g) return true;
    const first = parseInt(g[0] ?? '0', 16);
    // ::（未指定）与 ::1（环回）
    if (g.every((x) => x === '0000')) return true;
    if (g.slice(0, 7).every((x) => x === '0000') && g[7] === '0001') return true;
    // fc00::/7（唯一本地）与 fe80::/10（链路本地）
    if ((first & 0xfe00) === 0xfc00) return true;
    if ((first & 0xffc0) === 0xfe80) return true;
    // IPv4 映射 ::ffff:a.b.c.d 与 NAT64 64:ff9b::/96
    const mapped =
      g.slice(0, 5).every((x) => x === '0000') && (g[5] === 'ffff' || g[5] === '0000');
    const nat64 = g[0] === '0064' && g[1] === 'ff9b' && g.slice(2, 6).every((x) => x === '0000');
    if (mapped || nat64) {
      const tail = g.slice(6).map((h) => parseInt(h, 16));
      const v4 = `${(tail[0] ?? 0) >> 8}.${(tail[0] ?? 0) & 0xff}.${(tail[1] ?? 0) >> 8}.${(tail[1] ?? 0) & 0xff}`;
      return isPrivateIpv4(v4);
    }
    return false;
  }
  return true;
}

/**
 * 校验并规范化用户手填的模型 Base URL：
 * - 必须 https（禁止把明文 Key 发到 http 地址）
 * - 不能带账号密码、查询串、锚点
 * - 域名必须在白名单内（BYOK_ALLOWED_HOSTS），且不能是内网 / 环回 / 元数据 IP
 * 返回去掉末尾斜杠的 Base URL。
 */
export function validateByokBaseUrl(raw: string | undefined, allowedHosts: readonly string[]): string {
  const input = (raw ?? '').trim();
  if (!input) {
    throw new HttpError(400, 'API_KEY_REQUIRED', '尚未填写 Base URL，请到「设置 → 模型接入」填写（例如 https://api.deepseek.com/v1）');
  }
  if (input.length > 300) {
    throw new HttpError(400, 'BASE_URL_NOT_ALLOWED', 'Base URL 过长，请检查是否填写正确');
  }
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new HttpError(400, 'BASE_URL_NOT_ALLOWED', 'Base URL 格式不正确，应为 https://域名/路径，例如 https://api.deepseek.com/v1');
  }
  if (url.protocol !== 'https:') {
    throw new HttpError(400, 'BASE_URL_NOT_ALLOWED', 'Base URL 必须以 https:// 开头（避免 API Key 以明文传输）');
  }
  if (url.username || url.password) {
    throw new HttpError(400, 'BASE_URL_NOT_ALLOWED', 'Base URL 不能包含账号或密码');
  }
  if (url.search || url.hash) {
    throw new HttpError(400, 'BASE_URL_NOT_ALLOWED', 'Base URL 不能带查询参数或 # 锚点');
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (!host) {
    throw new HttpError(400, 'BASE_URL_NOT_ALLOWED', 'Base URL 缺少域名');
  }
  if (isIP(host) !== 0) {
    throw new HttpError(400, 'BASE_URL_NOT_ALLOWED', 'Base URL 不能直接使用 IP 地址，请填写域名');
  }
  if (!isHostAllowed(host, allowedHosts)) {
    throw new HttpError(
      400,
      'BASE_URL_NOT_ALLOWED',
      `Base URL 域名 ${host} 不在平台允许的列表内，请联系部署者把它加入 BYOK_ALLOWED_HOSTS`,
    );
  }
  const pathname = url.pathname.replace(/\/+$/, '');
  return `${url.origin}${pathname}`;
}

type LookupFn = (host: string) => Promise<Array<{ address: string; family: number }>>;

const defaultLookup: LookupFn = async (host) =>
  lookup(host, { all: true, verbatim: true }) as unknown as Array<{ address: string; family: number }>;

/**
 * 出站前再做一次 DNS 解析检查，防止白名单域名被指向内网 / 云元数据地址（DNS rebinding 类 SSRF）。
 * DNS 解析失败直接报错（该域名当前不可达）。
 */
export async function assertByokTargetResolvesPublic(baseUrl: string, lookupFn: LookupFn = defaultLookup): Promise<void> {
  const host = new URL(baseUrl).hostname.toLowerCase();
  let addresses: Array<{ address: string }>;
  try {
    addresses = await lookupFn(host);
  } catch {
    throw new HttpError(400, 'BASE_URL_NOT_ALLOWED', `Base URL 的域名 ${host} 无法解析，请检查是否填写正确`);
  }
  if (addresses.length === 0) {
    throw new HttpError(400, 'BASE_URL_NOT_ALLOWED', `Base URL 的域名 ${host} 无法解析，请检查是否填写正确`);
  }
  if (addresses.some((a) => isPrivateIp(a.address))) {
    throw new HttpError(400, 'BASE_URL_NOT_ALLOWED', `Base URL 的域名 ${host} 指向内网地址，已被拒绝`);
  }
}

export function buildByokProvider(baseUrl: string, apiKey: string, model: string): OpenAICompatibleProvider {
  return createOpenAIProvider({ baseUrl, apiKey, model, keySource: 'byok' });
}

export interface ByokInputs {
  baseUrl: string;
  host: string;
  model: string;
  apiKey: string;
}

/** 从请求头解析用户自带的 Base URL / 模型 / Key，并做完整校验（不发起网络请求） */
export function requireByokInputs(headers: ModelHeaders, config: AppConfig): ByokInputs {
  const baseUrl = validateByokBaseUrl(headers.byokBaseUrl, config.byokAllowedHosts);
  const model = (headers.byokModel ?? '').trim();
  const apiKey = (headers.byokKey ?? '').trim();
  if (!model) throw new HttpError(400, 'API_KEY_REQUIRED', '尚未填写模型名称，请到「设置 → 模型接入」填写');
  if (!apiKey) throw new HttpError(400, 'API_KEY_REQUIRED', '尚未填写大模型 API Key，请到「设置 → 模型接入」填写');
  if (model.length > 200) throw new HttpError(400, 'VALIDATION_FAILED', '模型名称过长，请检查是否填写正确');
  if (apiKey.length > 500) throw new HttpError(400, 'VALIDATION_FAILED', 'API Key 过长，请检查是否填写正确');
  return { baseUrl, host: new URL(baseUrl).hostname.toLowerCase(), model, apiKey };
}

/**
 * 解析本次运行使用的模型：MVP 不设平台额度，只接受请求头里用户自带的 Key 与 Base URL。
 * Key 仅在本进程内存中使用，不写入数据库、不写入日志、不进入 prompt。
 */
export function resolveActiveModel(headers: ModelHeaders, config: AppConfig): ResolvedModel {
  const { baseUrl, host, model, apiKey } = requireByokInputs(headers, config);
  return {
    provider: buildByokProvider(baseUrl, apiKey, model),
    keySource: 'byok',
    providerHost: host,
    baseUrl,
    model,
  };
}

export function maskSecret(secret: string): string {
  if (secret.length <= 8) return '****';
  return `${secret.slice(0, 3)}…${secret.slice(-4)}`;
}
