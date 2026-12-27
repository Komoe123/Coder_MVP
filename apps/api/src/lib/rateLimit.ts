/** 极简滑动窗口限流（单实例内存，够客户试用期用） */
export class SlidingWindowLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}

  /** 允许则记一次并返回 true；超限返回 false 且不记录 */
  allow(key: string, now = Date.now()): boolean {
    const cutoff = now - this.windowMs;
    const list = (this.hits.get(key) ?? []).filter((t) => t > cutoff);
    if (list.length >= this.limit) {
      this.hits.set(key, list);
      return false;
    }
    list.push(now);
    this.hits.set(key, list);
    // 防止 Map 无限增长：条目过多时清理过期 key
    if (this.hits.size > 5000) {
      for (const [k, arr] of this.hits) {
        if (arr.length === 0 || arr[arr.length - 1]! <= cutoff) this.hits.delete(k);
      }
    }
    return true;
  }

  reset(): void {
    this.hits.clear();
  }
}
