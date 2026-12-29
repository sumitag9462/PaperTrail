import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { openDatabase } from "../server/db";
import { createApp } from "../server/app";
import type { Desk } from "../shared/rules";

test("real HTTP requests and a disposable SQLite database", async t => {
  const dir = mkdtempSync(join(tmpdir(), "papertrail-"));
  const db = await openDatabase(join(dir, "test.db"));
  const staff = createApp(db, true).listen(0, "127.0.0.1");
  const customer = createApp(db, false).listen(0, "127.0.0.1");
  t.after(async () => {
    staff.close();
    customer.close();
    await db.$disconnect();
    rmSync(dir, { recursive: true, force: true });
  });
  await Promise.all([once(staff, "listening"), once(customer, "listening")]);
  const ops = "http://127.0.0.1:" + (staff.address() as AddressInfo).port;
  const pub = "http://127.0.0.1:" + (customer.address() as AddressInfo).port;
  const post = (url: string, body: unknown) => fetch(url, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
  });
  const data: Desk = await (await fetch(ops + "/api/orders")).json();
  assert.equal(data.orders.length, 12);
  assert.deepEqual(data.orders[6].similar, ["PT-1008"]);
  assert.ok(!JSON.stringify(data).includes("@example.com"));
  assert.equal((await fetch(pub + "/api/orders")).status, 404);
  const lookup = (reference: string, email: string) => post(pub + "/api/status", { reference, email });
  const found = await lookup(" pt-1003 ", "  MEI.tanaka@example.COM ");
  assert.equal(found.status, 200);
  assert.deepEqual(Object.keys(await found.json()).sort(), ["message","reference","service","status"]);
  const miss = await lookup("PT-1003", "wrong@example.com");
  assert.equal(miss.status, 404);
  assert.deepEqual(await miss.json(), await (await lookup("PT-9999", "wrong@example.com")).json());

  const base = ops + "/api/orders/PT-1002";
  const change = (fields: object) => post(base + "/changes", { actor: "Ari", version: 0, ...fields });
  assert.equal((await change({ action: "advance", stage: "DELIVERED" })).status, 400);
  assert.equal((await change({ action: "resume" })).status, 400);
  assert.equal((await change({ action: "hold", reason: "  " })).status, 400);
  assert.equal((await change({ action: "hold", reason: "Check scan" })).status, 200);
  assert.equal((await change({ action: "advance", version: 1 })).status, 400);
  assert.equal((await change({ action: "resume", version: 1 })).status, 200);
  assert.equal((await change({ action: "advance" })).status, 409);
  assert.equal((await change({ action: "advance", version: 2 })).status, 200);
  const history = await (await fetch(base + "/history")).json();
  assert.equal(history.length, 3);
  assert.equal(history[0].after, "SUBMITTED");
  assert.equal(history[1].after, "DOCS_CHECKED");
  assert.equal(history[2].actor, "Ari");
  assert.equal(history[2].reason, "Check scan");
  assert.ok(Date.parse(history[2].at));

  // Force an audit insert failure. The prior stage update must roll back.
  await db.$executeRawUnsafe("CREATE TRIGGER fail_log BEFORE INSERT ON Change BEGIN SELECT RAISE(ABORT, 'test rollback'); END");
  assert.equal((await change({ action: "advance", version: 3 })).status, 500);
  const check = await db.order.findUniqueOrThrow({ where: { reference: "PT-1002" } });
  assert.equal(check.stage, "SUBMITTED");
  assert.equal(check.version, 3);
});
