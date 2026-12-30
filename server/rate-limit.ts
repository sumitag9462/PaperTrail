export type RateLimitOptions = {
  max: number;
  windowMs: number;
  now?: () => number;
};

export type RateLimitDecision = {
  allowed: boolean;
  retryAfterSeconds: number;
};

export type RateLimiterMode = "memory" | "redis" | "memory-fallback";

export interface RateLimiter {
  check(key: string): Promise<RateLimitDecision>;
  close?(): Promise<void>;
  getMode?(): RateLimiterMode;
  isHealthy?(): boolean;
}

export class RateLimiterUnavailableError extends Error {
  readonly code = "SERVICE_UNAVAILABLE";
  constructor(message = "Order tracking is temporarily unavailable.") {
    super(message);
    this.name = "RateLimiterUnavailableError";
  }
}

type Bucket = {
  count: number;
  resetAt: number;
};

// In-memory fixed-window limiter used by default for single-process local evaluation
// and as the graceful fallback when optional Redis is temporarily unavailable.
export function createRateLimiter(
  options: RateLimitOptions
): RateLimiter & { reset(): void } {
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
    async check(key: string): Promise<RateLimitDecision> {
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
    },
    getMode(): RateLimiterMode {
      return "memory";
    },
    isHealthy(): boolean {
      return true;
    }
  };
}
