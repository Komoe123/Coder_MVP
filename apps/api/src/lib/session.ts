import { createHash, randomBytes } from 'node:crypto';

/** 访客会话 Cookie 名与有效期（180 天） */
export const VISITOR_COOKIE = 'vsid';
export const VISITOR_COOKIE_MAX_AGE = 60 * 60 * 24 * 180;

/** 生成 128-bit 随机访客令牌（hex 形式 32 字节 = 64 hex 字符） */
export function generateVisitorToken(): string {
  return randomBytes(32).toString('hex');
}

/** Cookie 中只存明文令牌，数据库只存它的 sha256 哈希 */
export function hashVisitorToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** 仅当对外地址是 https 时才给 Cookie 加 Secure（本地纯 HTTP 调试也能用） */
export function isSecureBaseUrl(appBaseUrl: string): boolean {
  return /^https:\/\//i.test(appBaseUrl);
}
