import type { ErrorCode } from '@atoms/shared';

/** 业务错误：带上 HTTP 状态码与统一错误码，由 app.ts 的错误处理器转成 { code, message } */
export class HttpError extends Error {
  readonly statusCode: number;
  readonly code: ErrorCode;

  constructor(statusCode: number, code: ErrorCode, message: string) {
    super(message);
    this.name = 'HttpError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function notFound(message = '资源不存在'): HttpError {
  return new HttpError(404, 'NOT_FOUND', message);
}

export function badRequest(message: string): HttpError {
  return new HttpError(400, 'VALIDATION_FAILED', message);
}
