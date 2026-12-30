import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { openDatabase } from "../server/db";
import { createApp, type CreateAppOptions } from "../server/app";
import { createLogger } from "../server/logger";
import type {
  ApiErrorResponse,
  DashboardSummaryResponse,
  Desk,
  HistoryEntry,
  PriorityResponse,
  Row
} from "../shared/rules";

async function closeServer(server: Server) {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

async function setupServers(options: CreateAppOptions = {}) {
  const dir = mkdtempSync(join(tmpdir(), "papertrail-api-"));
  const db = await openDatabase(join(dir, "test.db"));
  const mergedOptions: CreateAppOptions = {
    logger: createLogger("silent"),
    ...options
  };
  const staff = createApp(db, true, mergedOptions).listen(0, "127.0.0.1");
  const customer = createApp(db, false, mergedOptions).listen(0, "127.0.0.1");
  await Promise.all([once(staff, "listening"), once(customer, "listening")]);
  const ops = "http://127.0.0.1:" + (staff.address() as AddressInfo).port;
  const pub = "http://127.0.0.1:" + (customer.address() as AddressInfo).port;
  async function cleanup() {
    await Promise.all([closeServer(staff), closeServer(customer)]);
    await db.$disconnect();
    rmSync(dir, { recursive: true, force: true });
  }
  return { db, ops, pub, cleanup };
}

function postJson(url: string, body: unknown, headers: Record<string, string> = {}) {
  return fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body)
  });
}

test("Group A: health, readiness, security headers, unknown API 404, and redacted logging", async (t) => {
  const logs: string[] = [];
  const logger = createLogger("info", (line) => logs.push(line));
  const env = await setupServers({ logger, webOrigin: "http://127.0.0.1:5173" });
  t.after(env.cleanup);

  const health = await fetch(env.ops + "/api/health");
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: "ok", service: "papertrail-api" });
  assert.equal(health.headers.get("x-content-type-options"), "nosniff");
  assert.equal(health.headers.get("x-frame-options"), "DENY");
  assert.equal(health.headers.get("cache-control"), "no-store");
  assert.equal(health.headers.get("referrer-policy"), "no-referrer");
  assert.equal(health.headers.get("x-powered-by"), null);
  assert.ok(health.headers.get("x-request-id"));

  const ready = await fetch(env.pub + "/api/ready");
  assert.equal(ready.status, 200);
  assert.deepEqual(await ready.json(), { status: "ready", database: "ok" });

  // Narrow CORS only echoes configured origin.
  const corsOk = await fetch(env.ops + "/api/health", {
    headers: { Origin: "http://127.0.0.1:5173" }
  });
  assert.equal(
    corsOk.headers.get("access-control-allow-origin"),
    "http://127.0.0.1:5173"
  );
  const corsDeny = await fetch(env.ops + "/api/health", {
    headers: { Origin: "https://evil.example" }
  });
  assert.equal(corsDeny.headers.get("access-control-allow-origin"), null);

  // Unknown API route returns JSON 404 even if browser requests HTML.
  const unknown = await fetch(env.ops + "/api/nonexistent", {
    headers: { Accept: "text/html,application/json" }
  });
  assert.equal(unknown.status, 404);
  assert.ok(unknown.headers.get("content-type")?.includes("application/json"));
  const unknownBody = (await unknown.json()) as ApiErrorResponse;
  assert.equal(unknownBody.error.code, "NOT_FOUND");
  assert.ok(unknownBody.error.requestId);

  // Unknown non-API browser route returns HTTP 404 (HTML when dist/ is built, JSON before first build).
  const unknownPage = await fetch(env.ops + "/does-not-exist", {
    headers: { Accept: "text/html" }
  });
  assert.equal(unknownPage.status, 404);
  const ct = unknownPage.headers.get("content-type") ?? "";
  assert.ok(ct.includes("text/html") || ct.includes("application/json"), ct);

  // Sensitive search query and lookup email never appear in structured logs.
  await fetch(env.ops + "/api/orders?search=SECRETNAME");
  await postJson(env.pub + "/api/status", {
    reference: "PT-1003",
    email: "mei.tanaka@example.com"
  });
  const combinedLogs = logs.join("\n");
  assert.equal(combinedLogs.includes("SECRETNAME"), false);
  assert.equal(combinedLogs.includes("mei.tanaka@example.com"), false);
});

test("Group A: readiness returns 503 when database is unavailable", async () => {
  // Prisma 6 lazily reconnects after $disconnect(), so inject a failing ping to verify the 503 branch.
  const failingDb = {
    $queryRawUnsafe: async () => {
      throw new Error("Simulated database outage");
    }
  } as unknown as Parameters<typeof createApp>[0];
  const server = createApp(failingDb, false, { logger: createLogger("silent") }).listen(
    0,
    "127.0.0.1"
  );
  await once(server, "listening");
  const url = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  try {
    const res = await fetch(url + "/api/ready");
    assert.equal(res.status, 503);
    const body = (await res.json()) as ApiErrorResponse;
    assert.equal(body.error.code, "SERVICE_UNAVAILABLE");
    assert.equal(JSON.stringify(body).includes("Simulated database outage"), false);
  } finally {
    await closeServer(server);
  }
});

test("Group B, C, D: listing, filtering, search, sorting, pagination, and dashboard summary", async (t) => {
  const env = await setupServers();
  t.after(env.cleanup);

  const summary = (await (
    await fetch(env.ops + "/api/dashboard/summary")
  ).json()) as DashboardSummaryResponse;
  assert.equal(summary.businessDate, "2027-01-11");
  assert.equal(summary.totalOrders, 12);
  assert.equal(summary.openOrders, 11);
  assert.equal(summary.lateOrders, 4);
  assert.equal(summary.atRiskOrders, 4);
  assert.equal(summary.onTrackOrders, 3);
  assert.equal(summary.deliveredOrders, 1);
  assert.equal(summary.onHoldOrders, 2);
  assert.deepEqual(summary.byStage, {
    RECEIVED: 4,
    DOCS_CHECKED: 2,
    SUBMITTED: 2,
    ISSUED: 1,
    DELIVERED: 1,
    ON_HOLD: 2
  });

  const all = (await (await fetch(env.ops + "/api/orders")).json()) as Desk;
  assert.equal(all.orders.length, 12);
  assert.equal(all.queue.length, 10);
  assert.equal(all.meta?.total, 12);
  assert.ok(!JSON.stringify(all).includes("@example.com"));
  assert.deepEqual(all.orders.find((o) => o.reference === "PT-1007")?.similar, [
    "PT-1008"
  ]);
  assert.deepEqual(all.orders.find((o) => o.reference === "PT-1001")?.allowedActions, [
    "advance",
    "hold"
  ]);

  // Combined filters + global queue unaffected by filters!
  const lateHold = (await (
    await fetch(env.ops + "/api/orders?stage=ON_HOLD&risk=LATE")
  ).json()) as Desk;
  assert.deepEqual(
    lateHold.orders.map((o) => o.reference),
    ["PT-1009"]
  );
  assert.equal(lateHold.queue.length, 10);
  assert.equal(lateHold.meta?.total, 1);

  const policeLate = (await (
    await fetch(env.ops + "/api/orders?service=POLICE_CERT&risk=LATE")
  ).json()) as Desk;
  assert.deepEqual(policeLate.orders.map((o) => o.reference).sort(), [
    "PT-1001",
    "PT-1009"
  ]);

  const deliveredLate = (await (
    await fetch(env.ops + "/api/orders?stage=DELIVERED&risk=LATE")
  ).json()) as Desk;
  assert.equal(deliveredLate.orders.length, 0);
  assert.equal(deliveredLate.meta?.total, 0);

  // Search Priya returns both distinct orders; email search returns nothing.
  const priya = (await (
    await fetch(env.ops + "/api/orders?search=%20priya%20")
  ).json()) as Desk;
  assert.deepEqual(priya.orders.map((o) => o.reference).sort(), ["PT-1007", "PT-1008"]);
  const emailSearch = (await (
    await fetch(env.ops + "/api/orders?search=mei.tanaka@example.com")
  ).json()) as Desk;
  assert.equal(emailSearch.orders.length, 0);
  // Due date is not searchable (MUT-31 regression).
  const dueSearch = (await (
    await fetch(env.ops + "/api/orders?search=2027-01-07")
  ).json()) as Desk;
  assert.equal(dueSearch.orders.length, 0);
  // Search length boundary: empty, 1, 79, 80 accepted, 81 rejected (MUT-36 / PT-UX-001).
  for (const okSearch of [
    "",
    "P",
    "A".repeat(79),
    "A".repeat(80),
    encodeURIComponent("José"),
    encodeURIComponent("田中"),
    encodeURIComponent("O'Brien-Smith")
  ]) {
    assert.equal(
      (await fetch(env.ops + "/api/orders?search=" + okSearch)).status,
      200,
      `Expected 200 for search=${okSearch.slice(0, 20)}`
    );
  }
  assert.equal(
    (await fetch(env.ops + "/api/orders?search=" + "A".repeat(81))).status,
    400
  );
  // Disallowed control chars rejected consistently with ref/email validation (PT-CODE-001).
  for (const badSearch of [
    "%00",
    "foo%00bar",
    "%07",
    "foo%0A",
    "%0Abar",
    "%1F",
    "%7F"
  ]) {
    const res = await fetch(env.ops + "/api/orders?search=" + badSearch);
    assert.equal(res.status, 400, `Expected 400 for search=${badSearch}`);
    const body = (await res.json()) as ApiErrorResponse;
    assert.equal(body.error.code, "INVALID_FILTER");
  }
  assert.equal(await env.db.order.count(), 12);
  // Empty page/pageSize are treated as unset, consistent with other query params (AUTO-BE-004).
  assert.equal((await fetch(env.ops + "/api/orders?page=&pageSize=")).status, 200);

  // All 7 shared ORDER_SORT_FIELDS work asc & desc with deterministic reference tie-break (PT-DOC-003).
  const { ORDER_SORT_FIELDS } = await import("../shared/rules");
  for (const field of ORDER_SORT_FIELDS) {
    for (const dir of ["asc", "desc"] as const) {
      const res = await fetch(env.ops + `/api/orders?sortBy=${field}&sortOrder=${dir}`);
      assert.equal(res.status, 200, `sortBy=${field}&sortOrder=${dir}`);
      const body = (await res.json()) as Desk;
      assert.equal(body.orders.length, 12);
      if (field === "neededBy") continue;
      for (let i = 1; i < body.orders.length; i++) {
        const prev = body.orders[i - 1]!;
        const curr = body.orders[i]!;
        const cmp =
          prev[field].localeCompare(curr[field]) ||
          prev.reference.localeCompare(curr.reference);
        assert.ok(
          dir === "asc" ? cmp <= 0 : cmp >= 0,
          `Sort order violated for ${field} ${dir}: ${prev.reference} vs ${curr.reference}`
        );
      }
    }
  }

  // Filtering before pagination on 4 LATE orders, pageSize=2.
  const p1 = (await (
    await fetch(env.ops + "/api/orders?risk=LATE&sortBy=reference&page=1&pageSize=2")
  ).json()) as Desk;
  const p2 = (await (
    await fetch(env.ops + "/api/orders?risk=LATE&sortBy=reference&page=2&pageSize=2")
  ).json()) as Desk;
  const p3 = (await (
    await fetch(env.ops + "/api/orders?risk=LATE&sortBy=reference&page=3&pageSize=2")
  ).json()) as Desk;
  assert.equal(p1.meta?.total, 4);
  assert.equal(p1.meta?.totalPages, 2);
  assert.deepEqual(
    [...p1.orders, ...p2.orders].map((o) => o.reference),
    ["PT-1001", "PT-1009", "PT-1010", "PT-1012"]
  );
  assert.equal(p3.orders.length, 0);

  // Sorting by neededBy puts ALL null values strictly after ALL non-null values (asc & desc, MUT-32).
  for (const dir of ["asc", "desc"] as const) {
    const byNeed = (await (
      await fetch(env.ops + `/api/orders?sortBy=neededBy&sortOrder=${dir}`)
    ).json()) as Desk;
    const firstNull = byNeed.orders.findIndex((o) => o.neededBy === null);
    assert.ok(firstNull > 0, `Expected non-null orders before nulls (${dir})`);
    assert.ok(
      byNeed.orders.slice(firstNull).every((o) => o.neededBy === null),
      `Non-null order found after null (${dir})`
    );
    if (dir === "asc") assert.equal(byNeed.orders[0]?.reference, "PT-1007");
    if (dir === "desc") assert.equal(byNeed.orders[0]?.reference, "PT-1006");
  }

  // Invalid query parameters rejected with 400.
  for (const qs of [
    "?stage=NOPE",
    "?risk=UNKNOWN",
    "?service=VISA",
    "?sortBy=email",
    "?sortOrder=sideways",
    "?page=0",
    "?page=1.5",
    "?pageSize=101",
    "?unknown=1",
    "?stage=RECEIVED&stage=ISSUED"
  ]) {
    const res = await fetch(env.ops + "/api/orders" + qs);
    assert.equal(res.status, 400, qs);
  }
});

test("Group E, F, G, I: details, workflow lifecycle, hold/resume, rollback, and concurrency", async (t) => {
  const env = await setupServers();
  t.after(env.cleanup);

  // Details & legacy warnings.
  const pt1009 = (await (await fetch(env.ops + "/api/orders/pt-1009")).json()) as Row;
  assert.equal(pt1009.reference, "PT-1009");
  assert.equal(pt1009.missingHoldReason, true);
  assert.equal(pt1009.heldFrom, "DOCS_CHECKED");
  assert.equal((await fetch(env.ops + "/api/orders/PT-9999")).status, 404);
  assert.deepEqual(
    await (await fetch(env.ops + "/api/orders/PT-1009/history")).json(),
    []
  );

  // Static /api/orders/priorities must NOT be caught by :reference and stays global despite filters.
  const initialPriorities = (await (
    await fetch(env.ops + "/api/orders/priorities")
  ).json()) as PriorityResponse;
  assert.equal(initialPriorities.meta.businessDate, "2027-01-11");
  assert.equal(initialPriorities.meta.capacity, 10);
  assert.equal(initialPriorities.meta.openOrders, 11);
  assert.equal(initialPriorities.meta.selectedOrders, 10);
  assert.equal(initialPriorities.meta.remainingOrders, 1);
  assert.equal(initialPriorities.meta.lateInSelection, 4);
  assert.deepEqual(
    initialPriorities.data.map((item) => item.reference),
    [
      "PT-1009",
      "PT-1001",
      "PT-1012",
      "PT-1010",
      "PT-1002",
      "PT-1003",
      "PT-1007",
      "PT-1008",
      "PT-1011",
      "PT-1006"
    ]
  );
  assert.equal(JSON.stringify(initialPriorities).includes("@example.com"), false);
  assert.equal(JSON.stringify(initialPriorities).includes("Passport"), false);
  assert.equal((await fetch(env.pub + "/api/orders/priorities")).status, 404);

  // Scenario 2: Advance PT-1010 (ISSUED -> DELIVERED) and check summary + priority refresh.
  const deliver = await postJson(env.ops + "/api/orders/PT-1010/changes", {
    actor: "Ari",
    action: "advance",
    version: 0
  });
  assert.equal(deliver.status, 200);
  const deliveredBody = (await deliver.json()) as {
    stage: string;
    version: number;
    allowedActions: string[];
  };
  assert.equal(deliveredBody.stage, "DELIVERED");
  assert.equal(deliveredBody.version, 1);
  assert.deepEqual(deliveredBody.allowedActions, []);
  const postDeliverPriorities = (await (
    await fetch(env.ops + "/api/orders/priorities")
  ).json()) as PriorityResponse;
  assert.equal(postDeliverPriorities.meta.openOrders, 10);
  assert.equal(postDeliverPriorities.meta.selectedOrders, 10);
  assert.equal(postDeliverPriorities.meta.remainingOrders, 0);
  assert.equal(postDeliverPriorities.meta.lateInSelection, 3);
  assert.equal(
    postDeliverPriorities.data.some((item) => item.reference === "PT-1010"),
    false
  );
  assert.equal(postDeliverPriorities.data[9]?.reference, "PT-1004");
  const postDeliverSummary = (await (
    await fetch(env.ops + "/api/dashboard/summary")
  ).json()) as DashboardSummaryResponse;
  assert.equal(postDeliverSummary.openOrders, 10);
  assert.equal(postDeliverSummary.lateOrders, 3);
  assert.equal(postDeliverSummary.deliveredOrders, 2);
  assert.equal(
    (
      await postJson(env.ops + "/api/orders/PT-1010/changes", {
        actor: "Ari",
        action: "advance",
        version: 1
      })
    ).status,
    422
  );

  // Scenario 3: Hold -> customer sees paused (no reason!) -> resume -> advance.
  const base = env.ops + "/api/orders/PT-1002";
  const change = (fields: object) =>
    postJson(base + "/changes", { actor: "Ari", version: 0, ...fields });
  assert.equal((await change({ action: "advance", stage: "DELIVERED" })).status, 400);
  assert.equal((await change({ action: "resume" })).status, 422);
  assert.equal((await change({ action: "hold", reason: "  " })).status, 400);
  assert.equal(
    (await change({ action: "hold", reason: "TopSecretScanNote" })).status,
    200
  );
  const pausedView = await postJson(env.pub + "/api/status", {
    reference: "PT-1002",
    email: "daniel.okoro@example.com"
  });
  assert.equal(pausedView.status, 200);
  const pausedText = await pausedView.text();
  assert.equal(pausedText.includes("Temporarily paused"), true);
  assert.equal(pausedText.includes("TopSecretScanNote"), false);

  assert.equal((await change({ action: "advance", version: 1 })).status, 422);
  assert.equal((await change({ action: "resume", version: 1 })).status, 200);
  assert.equal((await change({ action: "advance" })).status, 409);
  assert.equal((await change({ action: "advance", version: 2 })).status, 200);

  const history = (await (await fetch(base + "/history")).json()) as HistoryEntry[];
  assert.equal(history.length, 3);
  assert.equal(history[0]?.after, "SUBMITTED");
  assert.equal(history[1]?.after, "DOCS_CHECKED");
  assert.equal(history[2]?.actor, "Ari");
  assert.equal(history[2]?.reason, "TopSecretScanNote");
  assert.equal(history[2]?.action, "hold");
  assert.equal(history[2]?.orderVersion, 1);

  // Overlapping concurrent HTTP advances on PT-1003 v0: strictly one 200, 24x 409, zero 500s.
  const burst = await Promise.all(
    Array.from({ length: 25 }, (_, i) =>
      postJson(env.ops + "/api/orders/PT-1003/changes", {
        actor: `Writer-${i}`,
        action: "advance",
        version: 0
      })
    )
  );
  assert.equal(burst.filter((r) => r.status === 200).length, 1);
  assert.equal(burst.filter((r) => r.status === 409).length, 24);
  assert.equal(burst.filter((r) => r.status >= 500).length, 0);
  const pt1003Hist = (await (
    await fetch(env.ops + "/api/orders/PT-1003/history")
  ).json()) as HistoryEntry[];
  assert.equal(pt1003Hist.length, 1);

  // Overlapping concurrent HTTP writes on distinct orders (PT-1001, PT-1004, PT-1006, PT-1009, PT-1011, PT-1012): all 200, zero 500s.
  const distinctBurst = await Promise.all([
    postJson(env.ops + "/api/orders/PT-1001/changes", {
      actor: "W1",
      action: "advance",
      version: 0
    }),
    postJson(env.ops + "/api/orders/PT-1004/changes", {
      actor: "W2",
      action: "resume",
      version: 0
    }),
    postJson(env.ops + "/api/orders/PT-1006/changes", {
      actor: "W3",
      action: "advance",
      version: 0
    }),
    postJson(env.ops + "/api/orders/PT-1009/changes", {
      actor: "W4",
      action: "resume",
      version: 0
    }),
    postJson(env.ops + "/api/orders/PT-1011/changes", {
      actor: "W5",
      action: "advance",
      version: 0
    }),
    postJson(env.ops + "/api/orders/PT-1012/changes", {
      actor: "W6",
      action: "advance",
      version: 0
    })
  ]);
  assert.equal(
    distinctBurst.filter((r) => r.status === 200).length,
    6,
    `Expected 6x 200, got ${distinctBurst.map((r) => r.status).join(",")}`
  );

  // Duplicate-looking pair independence (PT-1007 updated, PT-1008 unchanged).
  await postJson(env.ops + "/api/orders/PT-1007/changes", {
    actor: "Sam",
    action: "advance",
    version: 0
  });
  const pt1008 = (await (await fetch(env.ops + "/api/orders/PT-1008")).json()) as Row;
  assert.equal(pt1008.stage, "RECEIVED");
  assert.equal(pt1008.version, 0);

  // Rollback test via temporary trigger -> 500 INTERNAL_ERROR, state unchanged.
  await env.db.$executeRawUnsafe(
    "CREATE TRIGGER fail_log BEFORE INSERT ON Change BEGIN SELECT RAISE(ABORT, 'test rollback'); END"
  );
  const failed = await change({ action: "advance", version: 3 });
  assert.equal(failed.status, 500);
  const failedBody = (await failed.json()) as ApiErrorResponse;
  assert.equal(failedBody.error.code, "INTERNAL_ERROR");
  assert.equal(JSON.stringify(failedBody).includes("fail_log"), false);
  const check = await env.db.order.findUniqueOrThrow({
    where: { reference: "PT-1002" }
  });
  assert.equal(check.stage, "SUBMITTED");
  assert.equal(check.version, 3);
});

test("Group H & J: customer privacy, boundary separation, content types, size limit, and rate limit", async (t) => {
  const env = await setupServers({
    customerRateLimit: 3,
    customerRateWindowMs: 60_000
  });
  t.after(env.cleanup);

  // Customer listener blocks all staff endpoints.
  for (const path of [
    "/api/orders",
    "/api/dashboard/summary",
    "/api/orders/PT-1001",
    "/api/orders/PT-1001/history"
  ]) {
    assert.equal((await fetch(env.pub + path)).status, 404, path);
  }
  assert.equal(
    (
      await postJson(env.pub + "/api/orders/PT-1001/changes", {
        actor: "Hack",
        action: "advance",
        version: 0
      })
    ).status,
    404
  );

  // Wrong Content-Type -> 415; malformed JSON -> 400; oversized body -> 413.
  const wrongType = await fetch(env.ops + "/api/orders/PT-1001/changes", {
    method: "POST",
    headers: { "Content-Type": "text/plain" },
    body: "hello"
  });
  assert.equal(wrongType.status, 415);

  const badJson = await fetch(env.ops + "/api/orders/PT-1001/changes", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{bad json"
  });
  assert.equal(badJson.status, 400);

  const huge = await fetch(env.ops + "/api/orders/PT-1001/changes", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      actor: "A",
      action: "hold",
      version: 0,
      reason: "x".repeat(9000)
    })
  });
  assert.equal(huge.status, 413);

  // Customer lookup normalization + generic anti-enumeration + rate limit (limit=3).
  const ok = await postJson(env.pub + "/api/status", {
    reference: " pt-1003 ",
    email: "  MEI.tanaka@example.COM "
  });
  assert.equal(ok.status, 200);
  assert.deepEqual(Object.keys(await ok.json()).sort(), [
    "message",
    "reference",
    "service",
    "status"
  ]);

  const miss1 = (await (
    await postJson(env.pub + "/api/status", {
      reference: "PT-1003",
      email: "wrong@example.com"
    })
  ).json()) as ApiErrorResponse;
  const miss2 = (await (
    await postJson(env.pub + "/api/status", {
      reference: "PT-9999",
      email: "wrong@example.com"
    })
  ).json()) as ApiErrorResponse;
  assert.equal(miss1.error.code, "CUSTOMER_LOOKUP_FAILED");
  assert.equal(miss1.error.message, miss2.error.message);

  // 4th attempt hits rate limit -> 429 + Retry-After header.
  const limited = await postJson(env.pub + "/api/status", {
    reference: "PT-1003",
    email: "mei.tanaka@example.com"
  });
  assert.equal(limited.status, 429);
  assert.ok(limited.headers.get("retry-after"));
  assert.equal(
    ((await limited.json()) as ApiErrorResponse).error.code,
    "RATE_LIMIT_EXCEEDED"
  );
});

test("Group K: narrow P2028 classification and customer lookup extra-key rejection", async (t) => {
  const env = await setupServers();
  t.after(env.cleanup);
  const extraKeyLookup = await postJson(env.pub + "/api/status", {
    reference: "PT-1003",
    email: "mei.tanaka@example.com",
    stage: "DELIVERED"
  });
  assert.equal(extraKeyLookup.status, 400);
  assert.equal(
    ((await extraKeyLookup.json()) as ApiErrorResponse).error.code,
    "VALIDATION_ERROR"
  );

  const { DatabaseBusyError, executeOrderAction } = await import("../server/orders");
  const makeFakeDb = (code: string, message: string) =>
    ({
      $transaction: async () => {
        const err = Object.assign(new Error(message), { code });
        throw err;
      }
    }) as unknown as Parameters<typeof executeOrderAction>[0];

  await assert.rejects(
    () =>
      executeOrderAction(
        makeFakeDb("P2028", "Unable to start a transaction in the given time."),
        "PT-1003",
        { actor: "QA", action: "advance", version: 0 },
        "2027-01-11"
      ),
    DatabaseBusyError
  );

  // P1008 timeout also maps to DatabaseBusyError (MUT-33 regression).
  await assert.rejects(
    () =>
      executeOrderAction(
        makeFakeDb("P1008", "Operations timed out after 5000ms"),
        "PT-1003",
        { actor: "QA", action: "advance", version: 0 },
        "2027-01-11"
      ),
    DatabaseBusyError
  );

  await assert.rejects(
    () =>
      executeOrderAction(
        makeFakeDb("P2028", "Transaction already closed: programmer misuse."),
        "PT-1003",
        { actor: "QA", action: "advance", version: 0 },
        "2027-01-11"
      ),
    (err: unknown) => !(err instanceof DatabaseBusyError)
  );
});

test("Group L: control-char rejection on JSON payloads and safe root route response", async (t) => {
  const env = await setupServers();
  t.after(env.cleanup);

  const nulHold = await postJson(env.ops + "/api/orders/PT-1001/changes", {
    actor: "QA",
    action: "hold",
    version: 0,
    reason: "bad\u0000note"
  });
  assert.equal(nulHold.status, 400);
  assert.equal(
    ((await nulHold.json()) as ApiErrorResponse).error.code,
    "INVALID_INPUT"
  );

  const nulLookup = await postJson(env.pub + "/api/status", {
    reference: "PT-1003\u0000",
    email: "mei.tanaka@example.com"
  });
  assert.equal(nulLookup.status, 400);
  assert.equal(
    ((await nulLookup.json()) as ApiErrorResponse).error.code,
    "VALIDATION_ERROR"
  );

  // Multi-line hold reason with LF/TAB remains accepted.
  const multilineHold = await postJson(env.ops + "/api/orders/PT-1001/changes", {
    actor: "QA",
    action: "hold",
    version: 0,
    reason: "Line 1\nLine 2\tdetail"
  });
  assert.equal(multilineHold.status, 200);

  // Root route and favicon return 200 (built dist/) or clean 404 JSON (unbuilt), never 500
  // — including when the repository resides inside a dot-prefixed directory (AUTO-BE-001/007).
  const rootRes = await fetch(env.ops + "/");
  assert.ok(rootRes.status === 200 || rootRes.status === 404, String(rootRes.status));
  const favRes = await fetch(env.ops + "/favicon.svg");
  assert.ok(favRes.status === 200 || favRes.status === 404, String(favRes.status));
});
