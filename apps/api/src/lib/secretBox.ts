import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

/**
 * 应用级密钥加解密（T14）：
 * 每个生成应用需要自己的后台管理员口令与会话签名密钥，平台用 SESSION_SECRET 派生 AES-256-GCM 密钥加密后存库，
 * 仅用于重建容器时注入环境变量；源码 / 导出包 / 发布页 / prompt 里都不出现明文。
 */
function deriveKey(platformSecret: string): Buffer {
  return createHash('sha256').update(`atoms-app-secret:${platformSecret}`).digest();
}

export function sealSecret(plain: string, platformSecret: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', deriveKey(platformSecret), iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1.${iv.toString('base64url')}.${tag.toString('base64url')}.${enc.toString('base64url')}`;
}

export function openSecret(sealed: string, platformSecret: string): string {
  const parts = sealed.split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') throw new Error('密文格式不正确');
  const iv = Buffer.from(parts[1] ?? '', 'base64url');
  const tag = Buffer.from(parts[2] ?? '', 'base64url');
  const data = Buffer.from(parts[3] ?? '', 'base64url');
  const decipher = createDecipheriv('aes-256-gcm', deriveKey(platformSecret), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

/** 生成应用的管理员口令：可读、便于用户手输（去掉易混淆字符） */
export function generateAdminPassword(): string {
  const alphabet = 'abcdefghjkmnpqrstuvwxyzACDEFGHJKLMNPQRSTUVWXYZ23456789';
  const buf = randomBytes(16);
  let out = '';
  for (let i = 0; i < 16; i++) {
    out += alphabet[(buf[i] ?? 0) % alphabet.length];
    if (i === 7) out += '-';
  }
  return out;
}

export function generateSessionSecret(): string {
  return randomBytes(32).toString('hex');
}
