import 'fastify';

declare module 'fastify' {
  interface FastifyRequest {
    /** 当前请求的访客 id（由 onRequest 会话钩子解析 / 签发）；仅 /api/* 路由保证非空 */
    visitorId: string | null;
  }
}
