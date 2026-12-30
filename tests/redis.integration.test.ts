import test from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClient } from "redis";
import { createApp } from "../server/app";
import { openDatabase } from "../server/db";
import { createLogger } from "../server/logger";
import { RateLimiterUnavailableError } from "../server/rate-limit";
import {
  buildRedisRateLimitKey,
  createConfiguredRateLimiter,
  createRedisRateLimiter
} from "../server/redis-rate-limit";
import { connectManagedRedisClient } from "../server/redis-client";

async function getFreePort(): Promise<number> {
  const srv = createServer();
  srv.listen(0, "127.0.0.1");
  await once(srv, "listening");
  const port = (srv.address() as AddressInfo).port;
  await new Promise<void>((r) => srv.close(() => r()));
  return port;
}

async function waitForRedis(url: string, timeoutMs = 6000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const c = createClient({
      url,
      socket: { connectTimeout: 400, reconnectStrategy: false }
    });
    c.on("error", () => undefined);
    try {
      await c.connect();
      await c.ping();
      await c.close();
      return;
    } catch {
      try {
        c.destroy();
      } catch {
        // Ignore cleanup failure during polling.
      }
      await new Promise((r) => setTimeout(r, 120));
    }
  }
  throw new Error(`Redis did not become ready within ${timeoutMs}ms`);
}

function startLocalRedis(port: number): ChildProcess {
  const bin = existsSync("/opt/homebrew/bin/redis-server")
    ? "/opt/homebrew/bin/redis-server"
    : "redis-server";
  return spawn(
    bin,
    [
      "--port",
      String(port),
      "--bind",
      "127.0.0.1",
      "--save",
      "",
      "--appendonly",
      "no",
      "--loglevel",
      "warning"
    ],
    { stdio: "ignore" }
  );
}

async function stopLocalRedis(proc: ChildProcess | null): Promise<void> {
  if (!proc || proc.exitCode !== null) return;
  proc.kill("SIGTERM");
  await Promise.race([
    once(proc, "exit"),
    new Promise<void>((r) => setTimeout(r, 3000).unref?.())
  ]);
  if (proc.exitCode === null) proc.kill("SIGKILL");
}

function hasRedisServerBinary(): boolean {
  return (
    existsSync("/opt/homebrew/bin/redis-server") ||
    existsSync("/usr/bin/redis-server") ||
    existsSync("/usr/local/bin/redis-server")
  );
}

test("real Redis integration: all 12 scenarios (isolated namespace, zero FLUSHALL/FLUSHDB)", async (t) => {
  const externalUrl = process.env.REDIS_TEST_URL?.trim();
  let ownedProc: ChildProcess | null = null;
  let port = 0;
  let url = externalUrl ?? "";

  if (!url) {
    if (!hasRedisServerBinary()) {
      t.skip("No REDIS_TEST_URL configured and redis-server binary not installed.");
      return;
    }
    port = await getFreePort();
    url = `redis://127.0.0.1:${port}`;
    ownedProc = startLocalRedis(port);
    await waitForRedis(url);
  } else {
    await waitForRedis(url);
  }

  const prefix = `papertrail:it:${randomUUID().slice(0, 12)}`;
  const admin = createClient({ url, socket: { connectTimeout: 1000 } });
  admin.on("error", () => undefined);
  await admin.connect();

  t.after(async () => {
    try {
      // Narrowly scoped cleanup of ONLY this test run's prefix — never FLUSHALL/FLUSHDB.
      for await (const keys of admin.scanIterator({
        MATCH: `${prefix}:*`,
        COUNT: 100
      })) {
        const list = Array.isArray(keys) ? keys : [keys];
        for (const k of list) {
          if (String(k).startsWith(`${prefix}:`)) await admin.del(String(k));
        }
      }
    } finally {
      if (admin.isOpen) await admin.close();
      await stopLocalRedis(ownedProc);
    }
  });

  const silent = createLogger("silent");

  // TEST 1 & 2: Connectivity, initial counter, and TTL set atomically
  const c1 = await connectManagedRedisClient({
    url,
    connectTimeoutMs: 1500,
    required: true,
    logger: silent
  });
  const limA = createRedisRateLimiter({
    client: c1,
    keyPrefix: prefix,
    max: 3,
    windowMs: 1_500,
    required: false,
    commandTimeoutMs: 500,
    logger: silent
  });
  assert.deepEqual(await limA.check("10.0.0.1"), {
    allowed: true,
    retryAfterSeconds: 0
  });
  const key1 = buildRedisRateLimitKey(prefix, "10.0.0.1");
  assert.equal(await admin.get(key1), "1");
  const initialTtl = await admin.pTTL(key1);
  assert.ok(initialTtl > 0 && initialTtl <= 1_500, `Unexpected TTL ${initialTtl}`);

  // TEST 3 & 8: Limit 3 -> 4th rejected, rejected retry does NOT extend TTL
  assert.equal((await limA.check("10.0.0.1")).allowed, true);
  assert.equal((await limA.check("10.0.0.1")).allowed, true);
  const ttlBeforeBlock = await admin.pTTL(key1);
  const blk = await limA.check("10.0.0.1");
  assert.equal(blk.allowed, false);
  assert.ok(blk.retryAfterSeconds >= 1 && blk.retryAfterSeconds <= 2);
  await new Promise((r) => setTimeout(r, 80));
  const blk2 = await limA.check("10.0.0.1");
  assert.equal(blk2.allowed, false);
  const ttlAfterRetry = await admin.pTTL(key1);
  assert.ok(
    ttlAfterRetry <= ttlBeforeBlock,
    `Rejected retry extended TTL (${ttlAfterRetry} > ${ttlBeforeBlock})`
  );

  // TEST 5: Independent client unaffected
  assert.equal((await limA.check("10.0.0.2")).allowed, true);

  // TEST 4: Expiration admits new request
  await new Promise((r) => setTimeout(r, 1_550));
  assert.equal((await limA.check("10.0.0.1")).allowed, true);

  // TEST 6: Shared counters across two independent clients/limiters
  const c2 = await connectManagedRedisClient({
    url,
    connectTimeoutMs: 1500,
    required: true,
    logger: silent
  });
  const limB = createRedisRateLimiter({
    client: c2,
    keyPrefix: prefix,
    max: 3,
    windowMs: 5_000,
    required: false,
    commandTimeoutMs: 500,
    logger: silent
  });
  assert.equal((await limA.check("shared-ip")).allowed, true); // 1
  assert.equal((await limB.check("shared-ip")).allowed, true); // 2
  assert.equal((await limA.check("shared-ip")).allowed, true); // 3
  assert.equal((await limB.check("shared-ip")).allowed, false); // 4 rejected!

  // TEST 7: Concurrency — 20 simultaneous requests, max 10 -> strictly 10 allowed, 10 rejected, valid TTL
  const concLim = createRedisRateLimiter({
    client: c1,
    keyPrefix: prefix,
    max: 10,
    windowMs: 5_000,
    required: true,
    commandTimeoutMs: 1_000,
    logger: silent
  });
  const burst = await Promise.all(
    Array.from({ length: 20 }, () => concLim.check("burst-ip"))
  );
  assert.equal(burst.filter((d) => d.allowed).length, 10);
  assert.equal(burst.filter((d) => !d.allowed).length, 10);
  assert.ok(burst.filter((d) => !d.allowed).every((d) => d.retryAfterSeconds >= 1));
  const burstKey = buildRedisRateLimitKey(prefix, "burst-ip");
  const burstTtl = await admin.pTTL(burstKey);
  assert.ok(burstTtl > 0 && burstTtl <= 5_000);

  // TEST 10: Application restart while Redis stays active preserves active counter
  const dbDir = mkdtempSync(join(tmpdir(), "papertrail-it-db-"));
  const db = await openDatabase(join(dbDir, "it.db"));
  const restartPrefix = `${prefix}:restart`;
  const rl1 = await createConfiguredRateLimiter({
    redisUrl: url,
    redisKeyPrefix: restartPrefix,
    redisRequired: true,
    redisConnectTimeoutMs: 1500,
    redisCommandTimeoutMs: 500,
    max: 2,
    windowMs: 10_000,
    logger: silent
  });
  const srv1 = createApp(db, false, { logger: silent, rateLimiter: rl1 }).listen(
    0,
    "127.0.0.1"
  );
  await once(srv1, "listening");
  const u1 = `http://127.0.0.1:${(srv1.address() as AddressInfo).port}`;
  const reqBody = JSON.stringify({
    reference: "PT-1003",
    email: "mei.tanaka@example.com"
  });
  assert.equal(
    (
      await fetch(u1 + "/api/status", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: reqBody
      })
    ).status,
    200
  );
  assert.equal(
    (
      await fetch(u1 + "/api/status", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: reqBody
      })
    ).status,
    200
  );
  await new Promise<void>((r) => srv1.close(() => r()));
  await rl1.close?.();

  // New app instance, fresh Redis client -> 3rd request still rejected (429)!
  const rl2 = await createConfiguredRateLimiter({
    redisUrl: url,
    redisKeyPrefix: restartPrefix,
    redisRequired: true,
    redisConnectTimeoutMs: 1500,
    redisCommandTimeoutMs: 500,
    max: 2,
    windowMs: 10_000,
    logger: silent
  });
  const srv2 = createApp(db, false, { logger: silent, rateLimiter: rl2 }).listen(
    0,
    "127.0.0.1"
  );
  await once(srv2, "listening");
  const u2 = `http://127.0.0.1:${(srv2.address() as AddressInfo).port}`;
  const afterRestart = await fetch(u2 + "/api/status", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: reqBody
  });
  assert.equal(afterRestart.status, 429);
  await new Promise<void>((r) => srv2.close(() => r()));
  await rl2.close?.();
  await db.$disconnect();
  rmSync(dbDir, { recursive: true, force: true });

  // TEST 11: Data isolation — only namespaced hashed keys exist, zero emails/refs/PII
  const scannedKeys: string[] = [];
  for await (const keys of admin.scanIterator({
    MATCH: `${prefix}*`,
    COUNT: 100
  })) {
    const list = Array.isArray(keys) ? keys : [keys];
    for (const k of list) scannedKeys.push(String(k));
  }
  assert.ok(scannedKeys.length >= 3);
  for (const k of scannedKeys) {
    assert.ok(k.includes(":customer-lookup:v1:"));
    assert.equal(k.toLowerCase().includes("mei.tanaka"), false);
    assert.equal(k.toLowerCase().includes("pt-1003"), false);
    assert.equal(k.includes("10.0.0.1"), false);
  }

  // TEST 12: Missing TTL repair — unexpected persistent counter gets bounded TTL on next check
  const persistKey = buildRedisRateLimitKey(prefix, "no-ttl-ip");
  await admin.set(persistKey, "5");
  assert.equal(await admin.pTTL(persistKey), -1);
  const repaired = await limA.check("no-ttl-ip");
  assert.equal(repaired.allowed, false);
  const repairedTtl = await admin.pTTL(persistKey);
  assert.ok(repairedTtl > 0 && repairedTtl <= 1_500);

  // TEST 9: Outage & automatic recovery (only when using disposable owned redis-server!)
  if (ownedProc) {
    const outageLogs: string[] = [];
    const outageLogger = createLogger("info", (line) => outageLogs.push(line));
    const optClient = await connectManagedRedisClient({
      url,
      connectTimeoutMs: 1000,
      required: false,
      logger: outageLogger
    });
    const optLim = createRedisRateLimiter({
      client: optClient,
      keyPrefix: `${prefix}:outage`,
      max: 2,
      windowMs: 10_000,
      required: false,
      commandTimeoutMs: 300,
      logger: outageLogger
    });
    const reqOutLim = createRedisRateLimiter({
      client: optClient,
      keyPrefix: `${prefix}:outage-req`,
      max: 2,
      windowMs: 10_000,
      required: true,
      commandTimeoutMs: 300,
      logger: outageLogger
    });
    assert.equal((await optLim.check("out-ip")).allowed, true);
    await stopLocalRedis(ownedProc);
    ownedProc = null;
    await new Promise((r) => setTimeout(r, 200));

    // Optional falls back cleanly; required fails closed
    assert.equal((await optLim.check("out-ip")).allowed, true);
    assert.equal(optLim.getMode?.(), "memory-fallback");
    await assert.rejects(() => reqOutLim.check("out-ip"), RateLimiterUnavailableError);

    // Restart Redis on same disposable port -> auto reconnect & recover
    ownedProc = startLocalRedis(port);
    await waitForRedis(url);
    let recovered = false;
    for (let i = 0; i < 30; i++) {
      if (optClient.isReady) {
        const res = await optLim.check("out-ip");
        if (res.allowed && optLim.getMode?.() === "redis") {
          recovered = true;
          break;
        }
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    assert.equal(recovered, true, "Expected optional Redis limiter to recover");
    await optLim.close?.();
  }

  await limB.close?.();
  await limA.close?.();
});
