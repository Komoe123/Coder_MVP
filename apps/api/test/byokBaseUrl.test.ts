import { describe, expect, it } from 'vitest';
import {
  assertByokTargetResolvesPublic,
  isPrivateIp,
  readModelHeaders,
  requireByokInputs,
  resolveActiveModel,
  validateByokBaseUrl,
} from '../src/lib/modelResolver.js';
import { HttpError } from '../src/lib/errors.js';
import { makeByokTestConfig } from './testConfig.js';

function expectHttpError(fn: () => unknown, code: string, messageRe?: RegExp): void {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(HttpError);
  expect((caught as HttpError).code).toBe(code);
  if (messageRe) expect((caught as HttpError).message).toMatch(messageRe);
}

describe('BYOK Base URL：不设域名白名单，保留 https 与 SSRF 防护', () => {
  it('合法 https 地址 → 去掉末尾斜杠返回；任意公网域名均允许（含自定义网关 / 百炼专属域名）', () => {
    expect(validateByokBaseUrl('https://api.deepseek.com/v1/')).toBe('https://api.deepseek.com/v1');
    expect(validateByokBaseUrl('https://api.deepseek.com')).toBe('https://api.deepseek.com');
    expect(validateByokBaseUrl('https://llm-3x715glj3l9unaez.cn-beijing.maas.aliyuncs.com/compatible-mode/v1')).toBe(
      'https://llm-3x715glj3l9unaez.cn-beijing.maas.aliyuncs.com/compatible-mode/v1',
    );
    expect(validateByokBaseUrl('https://anything.example.org/v1')).toBe('https://anything.example.org/v1');
  });

  it('非 https / 带账号密码 / 带查询串 / IP → 400 BASE_URL_NOT_ALLOWED', () => {
    expectHttpError(() => validateByokBaseUrl('http://api.deepseek.com/v1'), 'BASE_URL_NOT_ALLOWED', /https/);
    expectHttpError(() => validateByokBaseUrl('https://user:pass@api.deepseek.com/v1'), 'BASE_URL_NOT_ALLOWED', /账号|密码/);
    expectHttpError(() => validateByokBaseUrl('https://api.deepseek.com/v1?x=1'), 'BASE_URL_NOT_ALLOWED', /查询/);
    expectHttpError(() => validateByokBaseUrl('https://127.0.0.1/v1'), 'BASE_URL_NOT_ALLOWED', /IP/);
  });

  it('未填 Base URL → 400 API_KEY_REQUIRED', () => {
    expectHttpError(() => validateByokBaseUrl(''), 'API_KEY_REQUIRED', /Base URL/);
    expectHttpError(() => validateByokBaseUrl('not a url'), 'BASE_URL_NOT_ALLOWED');
  });

  it('缺模型名 / 缺 Key / 缺 Base URL 均返回 API_KEY_REQUIRED', () => {
    const cfg = makeByokTestConfig();
    const headers = readModelHeaders({
      'x-byok-base-url': 'https://api.deepseek.com/v1',
      'x-byok-model': 'deepseek-chat',
      'x-byok-key': 'sk-test',
    });
    expect(requireByokInputs(headers, cfg)).toMatchObject({
      baseUrl: 'https://api.deepseek.com/v1',
      host: 'api.deepseek.com',
      model: 'deepseek-chat',
    });
    expectHttpError(() => requireByokInputs({ ...headers, byokBaseUrl: undefined }, cfg), 'API_KEY_REQUIRED', /Base URL/);
    expectHttpError(() => requireByokInputs({ ...headers, byokModel: undefined }, cfg), 'API_KEY_REQUIRED', /模型/);
    expectHttpError(() => requireByokInputs({ ...headers, byokKey: undefined }, cfg), 'API_KEY_REQUIRED', /API Key/);
  });

  it('resolveActiveModel 用用户手填的 Base URL 构建 provider，并记录 providerHost（不限域名）', () => {
    const cfg = makeByokTestConfig();
    const model = resolveActiveModel(
      { byokBaseUrl: 'https://api.openai.com/v1/', byokModel: 'gpt-4o-mini', byokKey: 'sk-x' },
      cfg,
    );
    expect(model.keySource).toBe('byok');
    expect(model.providerHost).toBe('api.openai.com');
    expect(model.baseUrl).toBe('https://api.openai.com/v1');
    expect(model.model).toBe('gpt-4o-mini');
    expect(model.provider.model).toBe('gpt-4o-mini');

    const custom = resolveActiveModel(
      {
        byokBaseUrl: 'https://llm-3x715glj3l9unaez.cn-beijing.maas.aliyuncs.com/compatible-mode/v1',
        byokModel: 'deepseek-v4.1-flash',
        byokKey: 'sk-x',
      },
      cfg,
    );
    expect(custom.providerHost).toBe('llm-3x715glj3l9unaez.cn-beijing.maas.aliyuncs.com');
    expect(custom.baseUrl).toBe('https://llm-3x715glj3l9unaez.cn-beijing.maas.aliyuncs.com/compatible-mode/v1');

    expectHttpError(
      () => resolveActiveModel({ byokBaseUrl: 'https://10.0.0.1/v1', byokModel: 'm', byokKey: 'k' }, cfg),
      'BASE_URL_NOT_ALLOWED',
    );
  });

  it('内网 / 环回 / 元数据 IP 判定', () => {
    for (const ip of ['127.0.0.1', '10.0.0.1', '172.16.5.4', '192.168.1.1', '169.254.169.254', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1']) {
      expect(isPrivateIp(ip), ip).toBe(true);
    }
    for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111']) {
      expect(isPrivateIp(ip), ip).toBe(false);
    }
  });

  it('DNS 解析到内网地址 / 解析失败 → 拒绝', async () => {
    const pub = async () => [{ address: '8.8.8.8', family: 4 }];
    await expect(assertByokTargetResolvesPublic('https://api.deepseek.com/v1', pub)).resolves.toBeUndefined();

    const priv = async () => [{ address: '169.254.169.254', family: 4 }];
    await expect(assertByokTargetResolvesPublic('https://api.deepseek.com/v1', priv)).rejects.toMatchObject({
      code: 'BASE_URL_NOT_ALLOWED',
    });

    const fail = async (): Promise<Array<{ address: string; family: number }>> => {
      throw new Error('ENOTFOUND');
    };
    await expect(assertByokTargetResolvesPublic('https://api.deepseek.com/v1', fail)).rejects.toMatchObject({
      code: 'BASE_URL_NOT_ALLOWED',
    });
  });

  it('DNS 偶发抖动：前两次解析失败、第三次成功 → 允许通过', async () => {
    let calls = 0;
    const flaky = async () => {
      calls++;
      if (calls < 3) throw new Error('EAI_AGAIN');
      return [{ address: '8.8.8.8', family: 4 }];
    };
    await expect(assertByokTargetResolvesPublic('https://api.deepseek.com/v1', flaky)).resolves.toBeUndefined();
    expect(calls).toBe(3);
  });
});
