import test from "node:test";
import assert from "node:assert/strict";
import { createRateLimiter } from "../server/rate-limit";

test("in-memory limiter enforces fixed window, independent clients, and non-extending Retry-After", async () => {
  let clock = 1_000_000;
  const limiter = createRateLimiter({
    max: 3,
    windowMs: 10_000,
    now: () => clock
  });

  assert.equal(limiter.getMode?.(), "memory");
  assert.equal(limiter.isHealthy?.(), true);

  // Requests 1..3 allowed.
  assert.deepEqual(await limiter.check("client-a"), {
    allowed: true,
    retryAfterSeconds: 0
  });
  clock += 2_000;
  assert.deepEqual(await limiter.check("client-a"), {
    allowed: true,
    retryAfterSeconds: 0
  });
  assert.deepEqual(await limiter.check("client-a"), {
    allowed: true,
    retryAfterSeconds: 0
  });

  // 4th request rejected with rounded-up remaining window (8s left).
  const blocked1 = await limiter.check("client-a");
  assert.equal(blocked1.allowed, false);
  assert.equal(blocked1.retryAfterSeconds, 8);

  // Independent client unaffected.
  assert.deepEqual(await limiter.check("client-b"), {
    allowed: true,
    retryAfterSeconds: 0
  });

  // Repeated blocked retry does not extend expiration (5s elapsed -> 5s left).
  clock += 3_000;
  const blocked2 = await limiter.check("client-a");
  assert.equal(blocked2.allowed, false);
  assert.equal(blocked2.retryAfterSeconds, 5);

  // Window expires at +10s from first request -> new bucket admitted.
  clock += 5_000;
  assert.deepEqual(await limiter.check("client-a"), {
    allowed: true,
    retryAfterSeconds: 0
  });

  limiter.reset();
  assert.deepEqual(await limiter.check("client-a"), {
    allowed: true,
    retryAfterSeconds: 0
  });
});

test("in-memory limiter rounds fractional remaining seconds up to at least 1s", async () => {
  let clock = 500_000;
  const limiter = createRateLimiter({
    max: 1,
    windowMs: 5_000,
    now: () => clock
  });
  assert.equal((await limiter.check("c")).allowed, true);
  clock += 4_900;
  const blocked = await limiter.check("c");
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.retryAfterSeconds, 1);
});
