import { createHmac, timingSafeEqual } from 'node:crypto';
import type { AppConfig } from './config.js';

export const TRIAL_COOKIE = 'tpass';
export const TRIAL_COOKIE_MAX_AGE = 60 * 60 * 24 * 30;

export function expectedTrialToken(sessionSecret: string, code: string): string {
  return createHmac('sha256', sessionSecret).update(`trial:${code}`).digest('hex');
}

/** 未配置 TRIAL_ACCESS_CODE 时视为不需要访问码；否则校验签名 Cookie 是否匹配 */
export function isAccessGranted(cookieVal: string | undefined, config: Pick<AppConfig, 'trialAccessCode' | 'sessionSecret'>): boolean {
  if (!config.trialAccessCode) return true;
  if (!cookieVal) return false;
  const expected = expectedTrialToken(config.sessionSecret, config.trialAccessCode);
  const a = Buffer.from(cookieVal);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function verifyAccessCode(input: string, config: Pick<AppConfig, 'trialAccessCode' | 'sessionSecret'>): boolean {
  if (!config.trialAccessCode) return true;
  const a = Buffer.from(input);
  const b = Buffer.from(config.trialAccessCode);
  return a.length === b.length && timingSafeEqual(a, b);
}
