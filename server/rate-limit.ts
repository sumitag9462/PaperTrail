export type RateLimitOptions = {
  max: number;
  windowMs: number;
  now?: () => number;
};

export type RateLimitDecision = {
  allowed: boolean;
  retryAfterSeconds: number;
};

type Bucket = {
  count: number;
  resetAt: number;
};

// In-memory fixed-window limiter suitable for single-process local evaluation.
// Multi-instance production hosting requires a shared store (e.g. Redis).
export function createRateLimiter(options: RateLimitOptions) {
  const max = options.max;
  const windowMs = options.windowMs;
  const now = options.now ?? Date.now;
  const buckets = new Map<string, Bucket>();

  function pruneExpired(ts: number) {
    if (buckets.size < 500) return;
    for (const [key, bucket] of buckets) {
      if (bucket.resetAt <= ts) buckets.delete(key);
    }
  }

  return {
    check(key: string): RateLimitDecision {
      const ts = now();
      pruneExpired(ts);
      const current = buckets.get(key);
      if (!current || current.resetAt <= ts) {
        buckets.set(key, { count: 1, resetAt: ts + windowMs });
        return { allowed: true, retryAfterSeconds: 0 };
      }
      if (current.count >= max) {
        const remainingMs = Math.max(1000, current.resetAt - ts);
        return {
          allowed: false,
          retryAfterSeconds: Math.ceil(remainingMs / 1000)
        };
      }
      current.count++;
      return { allowed: true, retryAfterSeconds: 0 };
    },
    reset() {
      buckets.clear();
    }
  };
}
