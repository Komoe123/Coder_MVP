import type { HealthResponse } from '@atoms/shared';
import { API_PATHS } from '@atoms/shared';

export type HealthState =
  | { status: 'loading' }
  | { status: 'unreachable' }
  | { status: 'degraded'; body: HealthResponse }
  | { status: 'ok'; body: HealthResponse };

/**
 * 探活：只要拿到合法 JSON 就说明 API 可达；是否健康由 body.ok 决定。
 * 不抛异常，失败归类为 unreachable，供首页直接渲染状态。
 */
export async function fetchHealth(signal?: AbortSignal): Promise<HealthState> {
  try {
    const res = await fetch(API_PATHS.health, {
      headers: { Accept: 'application/json' },
      signal,
    });
    const body = (await res.json()) as HealthResponse;
    if (body && body.ok === true && body.checks?.db === 'up') {
      return { status: 'ok', body };
    }
    return { status: 'degraded', body };
  } catch {
    return { status: 'unreachable' };
  }
}
