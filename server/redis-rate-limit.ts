import { createHash } from "node:crypto";
import type { Logger } from "./logger";
import {
  RateLimiterUnavailableError,
  createRateLimiter,
  type RateLimitDecision,
  type RateLimiter,
  type RateLimiterMode
} from "./rate-limit";
import {
  connectManagedRedisClient,
  withTimeout,
  type RedisEvalClient
} from "./redis-client";

// Constant Lua script executed atomically inside Redis's single-threaded engine.
// Prevents lost increments under concurrency and guarantees every active key has a TTL.
// Does NOT extend the window when a blocked client retries.
export const FIXED_WINDOW_LUA = `
local key = KEYS[1]
local maxRequests = tonumber(ARGV[1])
local windowMs = tonumber(ARGV[2])

local current = tonumber(redis.call('GET', key) or '0')
if current >= maxRequests then
  local pttl = redis.call('PTTL', key)
  if pttl < 0 then
    redis.call('PEXPIRE', key, windowMs)
    pttl = windowMs
  end
  return { 0, pttl }
end

local nextCount = redis.call('INCR', key)
local pttl = redis.call('PTTL', key)
if nextCount == 1 or pttl < 0 then
  redis.call('PEXPIRE', key, windowMs)
  pttl = windowMs
end
return { 1, 0 }
`;

export function buildRedisRateLimitKey(prefix: string, rawClientKey: string): string {
  const normalized = rawClientKey.trim().toLowerCase() || "local";
  // Hash client IP before placing it in Redis keys so raw identifiers are not stored directly.
  const token = createHash("sha256")
    .update(`${prefix}:customer-lookup:v1:${normalized}`)
    .digest("hex")
    .slice(0, 32);
  return `${prefix}:customer-lookup:v1:${token}`;
}

function parseScriptReply(reply: unknown, windowMs: number): RateLimitDecision {
  if (!Array.isArray(reply) || reply.length !== 2) {
    throw new Error("Invalid Redis rate-limit script reply.");
  }
  const allowedNum = Number(reply[0]);
  const pttlMs = Number(reply[1]);
  if (!Number.isFinite(allowedNum) || !Number.isFinite(pttlMs)) {
    throw new Error("Non-numeric Redis rate-limit script reply.");
  }
  if (allowedNum === 1) {
    return { allowed: true, retryAfterSeconds: 0 };
  }
  if (allowedNum === 0) {
    const boundedMs = pttlMs > 0 ? pttlMs : windowMs;
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil(boundedMs / 1000))
    };
  }
  throw new Error("Unexpected Redis rate-limit status value.");
}

export type RedisRateLimiterOptions = {
  client: RedisEvalClient;
  keyPrefix: string;
  max: number;
  windowMs: number;
  required: boolean;
  commandTimeoutMs?: number;
  logger?: Logger;
  fallback?: RateLimiter;
};

export function createRedisRateLimiter(options: RedisRateLimiterOptions): RateLimiter {
  const max = options.max;
  const windowMs = options.windowMs;
  const commandTimeoutMs = options.commandTimeoutMs ?? 500;
  const fallback = options.fallback ?? createRateLimiter({ max, windowMs });
  let degraded = false;
  let degradedReason: "disconnect" | "command" | null = null;

  function markDegraded(reason: "disconnect" | "command") {
    degradedReason = reason;
    if (!degraded) {
      degraded = true;
      options.logger?.log({
        level: "warn",
        message: options.required
          ? "redis_rate_limiter_unavailable"
          : "redis_rate_limiter_fallback_active"
      });
    }
  }

  function markRecovered() {
    degradedReason = null;
    if (degraded) {
      degraded = false;
      options.logger?.log({
        level: "info",
        message: "redis_rate_limiter_recovered"
      });
    }
  }

  // Clear outage state when the managed Redis client reconnects so /api/ready
  // recovers without waiting for customer traffic to hit POST /api/status.
  options.client.onReady?.(() => {
    markRecovered();
  });

  return {
    async check(key: string): Promise<RateLimitDecision> {
      if (
        !Number.isSafeInteger(max) ||
        max < 1 ||
        !Number.isSafeInteger(windowMs) ||
        windowMs < 1000
      ) {
        throw new Error("Invalid rate limiter bounds.");
      }

      if (!options.client.isReady) {
        markDegraded("disconnect");
        if (options.required) throw new RateLimiterUnavailableError();
        return fallback.check(key);
      }

      const redisKey = buildRedisRateLimitKey(options.keyPrefix, key);
      try {
        // Do NOT replay timed-out eval commands — Redis may already have incremented the counter.
        const reply = await withTimeout(
          options.client.eval(FIXED_WINDOW_LUA, {
            keys: [redisKey],
            arguments: [String(max), String(windowMs)]
          }),
          commandTimeoutMs,
          "redis_eval"
        );
        const decision = parseScriptReply(reply, windowMs);
        markRecovered();
        return decision;
      } catch {
        markDegraded(options.client.isReady ? "command" : "disconnect");
        if (options.required) throw new RateLimiterUnavailableError();
        return fallback.check(key);
      }
    },
    async close() {
      await options.client.close();
    },
    getMode(): RateLimiterMode {
      if (!degraded && options.client.isReady) return "redis";
      return options.required ? "redis" : "memory-fallback";
    },
    isHealthy(): boolean {
      if (!options.required) return true;
      if (!options.client.isReady) return false;
      if (degraded && degradedReason === "command") return false;
      return true;
    }
  };
}

export type ConfiguredRateLimiterInput = {
  redisUrl: string | null;
  redisKeyPrefix: string;
  redisRequired: boolean;
  redisConnectTimeoutMs: number;
  redisCommandTimeoutMs: number;
  max: number;
  windowMs: number;
  logger: Logger;
};

export async function createConfiguredRateLimiter(
  input: ConfiguredRateLimiterInput
): Promise<RateLimiter> {
  if (!input.redisUrl) {
    return createRateLimiter({ max: input.max, windowMs: input.windowMs });
  }
  const client = await connectManagedRedisClient({
    url: input.redisUrl,
    connectTimeoutMs: input.redisConnectTimeoutMs,
    required: input.redisRequired,
    logger: input.logger
  });
  return createRedisRateLimiter({
    client,
    keyPrefix: input.redisKeyPrefix,
    max: input.max,
    windowMs: input.windowMs,
    required: input.redisRequired,
    commandTimeoutMs: input.redisCommandTimeoutMs,
    logger: input.logger
  });
}
