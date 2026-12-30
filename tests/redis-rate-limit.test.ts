import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../server/app";
import { ConfigError, loadConfig } from "../server/config";
import { openDatabase } from "../server/db";
import { createLogger } from "../server/logger";
import { RateLimiterUnavailableError, createRateLimiter } from "../server/rate-limit";
import type { RedisEvalClient } from "../server/redis-client";
import {
  buildRedisRateLimitKey,
  createConfiguredRateLimiter,
  createRedisRateLimiter
} from "../server/redis-rate-limit";
import type { ApiErrorResponse } from "../shared/rules";

function makeFakeRedis(
  handler: () => Promise<unknown>,
  initialReady = true
): RedisEvalClient & {
  setReady: (v: boolean) => void;
  calls: number;
  closed: boolean;
} {
  let ready = initialReady;
  const readyListeners: Array<() => void> = [];
  const fake = {
    calls: 0,
    closed: false,
    get isOpen() {
      return !fake.closed;
    },
    get isReady() {
      return ready;
    },
    setReady(v: boolean) {
      const becameReady = !ready && v;
      ready = v;
      if (becameReady) {
        for (const cb of readyListeners) cb();
      }
    },
    async eval() {
      fake.calls++;
      return handler();
    },
    async connect() {
      fake.setReady(true);
    },
    async close() {
      fake.closed = true;
      ready = false;
    },
    destroy() {
      fake.closed = true;
      ready = false;
    },
    onReady(cb: () => void) {
      readyListeners.push(cb);
    }
  };
  return fake;
}

test("Redis config validation accepts safe URLs/options and never leaks secrets in errors", () => {
  const def = loadConfig({});
  assert.equal(def.redisUrl, null);
  assert.equal(def.redisKeyPrefix, "papertrail:local");
  assert.equal(def.redisRequired, false);
  assert.equal(def.redisConnectTimeoutMs, 2000);
  assert.equal(def.redisCommandTimeoutMs, 500);

  const valid = loadConfig({
    REDIS_URL: "rediss://user:secretpass@redis.example.com:6380",
    REDIS_KEY_PREFIX: "papertrail:prod-1",
    REDIS_REQUIRED: "true",
    REDIS_CONNECT_TIMEOUT_MS: "3000",
    REDIS_COMMAND_TIMEOUT_MS: "750"
  });
  assert.equal(valid.redisRequired, true);
  assert.equal(valid.redisKeyPrefix, "papertrail:prod-1");

  // Required without URL fails closed.
  assert.throws(() => loadConfig({ REDIS_REQUIRED: "true" }), ConfigError);
  assert.throws(
    () => loadConfig({ REDIS_URL: "   ", REDIS_REQUIRED: "true" }),
    ConfigError
  );

  // Bad URLs/schemes must not echo credentials.
  for (const bad of [
    "http://user:TOPSECRET@example.com",
    "not-a-url:TOPSECRET",
    "redis://"
  ]) {
    assert.throws(
      () => loadConfig({ REDIS_URL: bad }),
      (err: unknown) => err instanceof ConfigError && !err.message.includes("TOPSECRET")
    );
  }

  assert.throws(() => loadConfig({ REDIS_REQUIRED: "yes" }), ConfigError);
  assert.throws(() => loadConfig({ REDIS_KEY_PREFIX: "bad prefix*" }), ConfigError);
  assert.throws(() => loadConfig({ REDIS_CONNECT_TIMEOUT_MS: "10" }), ConfigError);
  assert.throws(() => loadConfig({ REDIS_COMMAND_TIMEOUT_MS: "5" }), ConfigError);
});

test("buildRedisRateLimitKey is deterministic across instances and omits raw IPs/PII", () => {
  const k1 = buildRedisRateLimitKey("papertrail:test", " 127.0.0.1 ");
  const k2 = buildRedisRateLimitKey("papertrail:test", "127.0.0.1");
  const k3 = buildRedisRateLimitKey("papertrail:other", "127.0.0.1");
  assert.equal(k1, k2);
  assert.notEqual(k1, k3);
  assert.ok(k1.startsWith("papertrail:test:customer-lookup:v1:"));
  assert.equal(k1.includes("127.0.0.1"), false);
});

test("createConfiguredRateLimiter selects pure memory when REDIS_URL is absent with zero logs", async () => {
  const logs: string[] = [];
  const limiter = await createConfiguredRateLimiter({
    redisUrl: null,
    redisKeyPrefix: "papertrail:local",
    redisRequired: false,
    redisConnectTimeoutMs: 500,
    redisCommandTimeoutMs: 200,
    max: 2,
    windowMs: 10_000,
    logger: createLogger("info", (line) => logs.push(line))
  });
  assert.equal(limiter.getMode?.(), "memory");
  assert.equal(logs.length, 0);
  assert.equal((await limiter.check("ip1")).allowed, true);
  await limiter.close?.();
});

test("optional Redis limiter degrades once to persistent in-memory fallback and recovers automatically", async () => {
  const logs: string[] = [];
  const logger = createLogger("info", (line) => logs.push(line));
  let shouldFail = false;
  const fake = makeFakeRedis(async () => {
    if (shouldFail) throw new Error("secret://user:pass@redis");
    return [1, 0];
  });
  const fallback = createRateLimiter({ max: 2, windowMs: 10_000 });
  const limiter = createRedisRateLimiter({
    client: fake,
    keyPrefix: "papertrail:unit",
    max: 2,
    windowMs: 10_000,
    required: false,
    logger,
    fallback
  });

  // Healthy Redis
  assert.equal((await limiter.check("ip")).allowed, true);
  assert.equal(limiter.getMode?.(), "redis");

  // Outage -> fallback stays alive across calls and logs warning ONCE without secrets
  shouldFail = true;
  assert.equal((await limiter.check("ip")).allowed, true);
  assert.equal(limiter.getMode?.(), "memory-fallback");
  assert.equal((await limiter.check("ip")).allowed, true);
  assert.equal((await limiter.check("ip")).allowed, false);
  const combined = logs.join("\n");
  assert.equal(combined.includes("secret://"), false);
  assert.equal(combined.includes("pass@"), false);
  assert.equal(
    logs.filter((l) => l.includes("redis_rate_limiter_fallback_active")).length,
    1
  );

  // Recovery -> switches back to Redis and logs recovery once
  shouldFail = false;
  assert.equal((await limiter.check("ip")).allowed, true);
  assert.equal(limiter.getMode?.(), "redis");
  assert.equal(
    logs.filter((l) => l.includes("redis_rate_limiter_recovered")).length,
    1
  );
  await limiter.close?.();
});

test("required Redis limiter fails closed (no bypass) on disconnect, malformed reply, and timeout without replay", async () => {
  // 1. Disconnected
  const disc = makeFakeRedis(async () => [1, 0], false);
  const reqDisc = createRedisRateLimiter({
    client: disc,
    keyPrefix: "papertrail:req",
    max: 2,
    windowMs: 10_000,
    required: true
  });
  await assert.rejects(() => reqDisc.check("ip"), RateLimiterUnavailableError);
  assert.equal(reqDisc.isHealthy?.(), false);

  // 2. Malformed reply never fails open
  const badReply = makeFakeRedis(async () => ["bogus"]);
  const reqBad = createRedisRateLimiter({
    client: badReply,
    keyPrefix: "papertrail:req",
    max: 2,
    windowMs: 10_000,
    required: true
  });
  await assert.rejects(() => reqBad.check("ip"), RateLimiterUnavailableError);

  // 3. Timeout does NOT replay eval
  const slow = makeFakeRedis(
    () => new Promise((resolve) => setTimeout(() => resolve([1, 0]), 300).unref?.())
  );
  const reqSlow = createRedisRateLimiter({
    client: slow,
    keyPrefix: "papertrail:req",
    max: 2,
    windowMs: 10_000,
    required: true,
    commandTimeoutMs: 50
  });
  await assert.rejects(() => reqSlow.check("ip"), RateLimiterUnavailableError);
  assert.equal(slow.calls, 1);
  // Command failure while socket remains ready keeps isHealthy() false until check() succeeds.
  assert.equal(reqSlow.isHealthy?.(), false);

  // 4. Disconnect outage clears automatically on reconnect without requiring customer traffic.
  const logs: string[] = [];
  const flappy = makeFakeRedis(async () => [1, 0], false);
  const reqFlappy = createRedisRateLimiter({
    client: flappy,
    keyPrefix: "papertrail:req",
    max: 2,
    windowMs: 10_000,
    required: true,
    logger: createLogger("info", (line) => logs.push(line))
  });
  await assert.rejects(() => reqFlappy.check("ip"), RateLimiterUnavailableError);
  assert.equal(reqFlappy.isHealthy?.(), false);
  flappy.setReady(true);
  assert.equal(reqFlappy.isHealthy?.(), true);
  assert.equal(reqFlappy.getMode?.(), "redis");
  assert.equal(
    logs.filter((l) => l.includes("redis_rate_limiter_recovered")).length,
    1
  );
});

test("HTTP integration shares injected limiter across staff and customer listeners, blocks DB lookup on 429, and returns 503 when required limiter is unavailable", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "papertrail-rl-http-"));
  const db = await openDatabase(join(dir, "test.db"));
  let dbLookups = 0;
  const origFindFirst = db.order.findFirst.bind(db.order);
  db.order.findFirst = ((args: Parameters<typeof origFindFirst>[0]) => {
    dbLookups++;
    return origFindFirst(args);
  }) as typeof db.order.findFirst;

  const sharedLimiter = createRateLimiter({ max: 2, windowMs: 30_000 });
  const staff: Server = createApp(db, true, {
    logger: createLogger("silent"),
    rateLimiter: sharedLimiter
  }).listen(0, "127.0.0.1");
  const customer: Server = createApp(db, false, {
    logger: createLogger("silent"),
    rateLimiter: sharedLimiter
  }).listen(0, "127.0.0.1");
  await Promise.all([once(staff, "listening"), once(customer, "listening")]);
  const opsUrl = `http://127.0.0.1:${(staff.address() as AddressInfo).port}`;
  const pubUrl = `http://127.0.0.1:${(customer.address() as AddressInfo).port}`;

  t.after(async () => {
    await Promise.all([
      new Promise<void>((r) => staff.close(() => r())),
      new Promise<void>((r) => customer.close(() => r()))
    ]);
    await db.$disconnect();
    rmSync(dir, { recursive: true, force: true });
  });

  const post = (base: string) =>
    fetch(base + "/api/status", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        reference: "PT-1003",
        email: "mei.tanaka@example.com"
      })
    });

  // Request 1 via ops listener, Request 2 via customer listener -> share same bucket!
  assert.equal((await post(opsUrl)).status, 200);
  assert.equal((await post(pubUrl)).status, 200);
  assert.equal(dbLookups, 2);

  // Request 3 rejected BEFORE DB lookup!
  const blocked = await post(pubUrl);
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers.get("retry-after")) >= 1);
  assert.equal(dbLookups, 2);
  const blockedBody = (await blocked.json()) as ApiErrorResponse;
  assert.equal(blockedBody.error.code, "RATE_LIMIT_EXCEEDED");
  assert.equal(JSON.stringify(blockedBody).toLowerCase().includes("redis"), false);

  // Required Redis outage returns 503 on both /api/status and /api/ready without leaking internals.
  const downLimiter = createRedisRateLimiter({
    client: makeFakeRedis(async () => [1, 0], false),
    keyPrefix: "papertrail:down",
    max: 5,
    windowMs: 10_000,
    required: true
  });
  const downSrv: Server = createApp(db, false, {
    logger: createLogger("silent"),
    rateLimiter: downLimiter
  }).listen(0, "127.0.0.1");
  await once(downSrv, "listening");
  const downUrl = `http://127.0.0.1:${(downSrv.address() as AddressInfo).port}`;
  try {
    const r503 = await post(downUrl);
    assert.equal(r503.status, 503);
    const body503 = (await r503.json()) as ApiErrorResponse;
    assert.equal(body503.error.code, "SERVICE_UNAVAILABLE");
    assert.equal(JSON.stringify(body503).toLowerCase().includes("redis"), false);
    const ready503 = await fetch(downUrl + "/api/ready");
    assert.equal(ready503.status, 503);
  } finally {
    await new Promise<void>((r) => downSrv.close(() => r()));
  }
});
