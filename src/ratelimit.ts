/**
 * Sliding-window counter kept in isolate memory.
 *
 * Limitation (v1): state is per Worker isolate and is lost on restart /
 * eviction, and is not shared across isolates or colos. Good enough to slow
 * down casual room-code guessing; not a hard global quota.
 */
export class SlidingWindowLimiter {
  private hits = new Map<string, number[]>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly maxKeys = 10_000,
  ) {}

  /** Record an attempt for `key`; returns false when the limit is exceeded. */
  allow(key: string, now = Date.now()): boolean {
    const cutoff = now - this.windowMs;
    let arr = this.hits.get(key);
    if (!arr) {
      if (this.hits.size >= this.maxKeys) this.evictStale(cutoff);
      arr = [];
      this.hits.set(key, arr);
    }
    // Drop timestamps that slid out of the window.
    let i = 0;
    while (i < arr.length && arr[i]! <= cutoff) i++;
    if (i > 0) arr.splice(0, i);
    if (arr.length >= this.limit) return false;
    arr.push(now);
    return true;
  }

  private evictStale(cutoff: number): void {
    for (const [k, arr] of this.hits) {
      if (arr.length === 0 || arr[arr.length - 1]! <= cutoff) this.hits.delete(k);
    }
    // Still full: drop oldest-inserted keys.
    if (this.hits.size >= this.maxKeys) {
      const drop = Math.ceil(this.maxKeys / 10);
      let n = 0;
      for (const k of this.hits.keys()) {
        this.hits.delete(k);
        if (++n >= drop) break;
      }
    }
  }
}

export function clientIp(request: Request): string {
  return (
    request.headers.get("CF-Connecting-IP") ||
    request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() ||
    "unknown"
  );
}
