import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import raw from "../orders.json";
import { openDatabase } from "../server/db";
import {
  Conflict,
  MissingOrder,
  advanceOrder,
  findCustomerOrder,
  findOrderByReference,
  getDashboardSummary,
  getOpenOrders,
  getOrderDetails,
  getOrderHistory,
  getPriorityCandidates,
  holdOrder,
  listOrders,
  resumeOrder
} from "../server/orders";
import { SeedImportError, seedOrders, validateSeedBatch } from "../server/seed";

function makeTempDb() {
  const dir = mkdtempSync(join(tmpdir(), "papertrail-db-"));
  return { dir, file: join(dir, "test.db") };
}

test("Group F: migrations, idempotent seeding, constraints, and persistence across reopen", async (t) => {
  const { dir, file } = makeTempDb();
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const db1 = await openDatabase(file);
  assert.equal(db1.seedSummary?.read, 12);
  assert.equal(db1.seedSummary?.inserted, 12);
  assert.equal(db1.seedSummary?.skipped, 0);
  assert.equal(db1.seedSummary?.normalised, 1); // PT-1003 email
  assert.equal(db1.seedSummary?.rejected.length, 0);
  assert.equal(db1.seedSummary?.warnings.length, 1);
  assert.equal(db1.seedSummary?.warnings[0]?.reference, "PT-1009");

  // Mutate PT-1002 and verify PT-1009 + PT-1007/08 state.
  await holdOrder(db1, "PT-1002", "Ari", 0, "Need clearer scan", "2027-01-11");
  await resumeOrder(db1, "PT-1002", "Ari", 1, "2027-01-11");
  await advanceOrder(db1, "PT-1002", "Ari", 2, "2027-01-11");
  await db1.$disconnect();

  // Reopen & reseed: zero duplicates, modified PT-1002 and history preserved!
  const db2 = await openDatabase(file);
  t.after(() => db2.$disconnect());
  assert.equal(db2.seedSummary?.inserted, 0);
  assert.equal(db2.seedSummary?.skipped, 12);
  const pt1002 = await findOrderByReference(db2, "pt-1002");
  assert.equal(pt1002?.stage, "SUBMITTED");
  assert.equal(pt1002?.version, 3);
  const hist = await getOrderHistory(db2, "PT-1002");
  assert.equal(hist.length, 3);
  assert.equal(hist[0]?.action, "advance");
  assert.equal(hist[0]?.orderVersion, 3);
  assert.equal(hist[1]?.action, "resume");
  assert.equal(hist[1]?.orderVersion, 2);
  assert.equal(hist[2]?.action, "hold");
  assert.equal(hist[2]?.reason, "Need clearer scan");
  assert.equal(hist[2]?.workDate, "2027-01-11");
  assert.equal(hist[2]?.orderVersion, 1);

  // Confirm DB-level foreign-key and CHECK constraints are actually enforced.
  const fk =
    await db2.$queryRawUnsafe<Array<{ foreign_keys: bigint | number }>>(
      "PRAGMA foreign_keys;"
    );
  assert.equal(Number(fk[0]?.foreign_keys), 1);
  await assert.rejects(() =>
    db2.$executeRawUnsafe(
      `INSERT INTO "Change" ("reference","action","before","after","actor","orderVersion","workDate")
       VALUES ('PT-9999','advance','RECEIVED','DOCS_CHECKED','Bot',1,'2027-01-11')`
    )
  );
  await assert.rejects(() =>
    db2.$executeRawUnsafe(
      `INSERT INTO "Order" ("reference","customerName","email","service","receivedOn","stage","stageSince","updatedAt")
       VALUES ('PT-BAD','Bad','b@example.com','APOSTILLE','2027-01-01','ON_HOLD','2027-01-01',CURRENT_TIMESTAMP)`
    )
  );
  // Deleting an order that owns history must be blocked (ON DELETE RESTRICT).
  await assert.rejects(() => db2.order.delete({ where: { reference: "PT-1002" } }));
  // Duplicate (reference, orderVersion) must be rejected by unique index.
  await assert.rejects(() =>
    db2.change.create({
      data: {
        reference: "PT-1002",
        action: "advance",
        before: "DOCS_CHECKED",
        after: "SUBMITTED",
        actor: "Dup",
        orderVersion: 3,
        workDate: "2027-01-11"
      }
    })
  );

  // PT-DATA-001: SQLite date CHECK constraints reject non-ISO/out-of-range dates while allowing valid leap days & NULL neededBy.
  for (const [col, badVal] of [
    ["receivedOn", "not-a-date"],
    ["receivedOn", "01-11-2027"],
    ["receivedOn", "2027-13-01"],
    ["receivedOn", "2027-01-32"],
    ["stageSince", "bad-stage-date"],
    ["neededBy", "2027-00-10"]
  ] as const) {
    const rec = {
      reference: "PT-DATE-BAD",
      customerName: "Bad Date",
      email: "bad@example.com",
      service: "APOSTILLE",
      receivedOn: col === "receivedOn" ? badVal : "2027-01-01",
      stage: "RECEIVED",
      stageSince: col === "stageSince" ? badVal : "2027-01-01",
      neededBy: col === "neededBy" ? badVal : null
    };
    await assert.rejects(
      () => db2.order.create({ data: rec }),
      `Expected SQLite CHECK rejection for ${col}=${badVal}`
    );
  }
  await assert.rejects(() =>
    db2.change.create({
      data: {
        reference: "PT-1002",
        action: "advance",
        before: "SUBMITTED",
        after: "ISSUED",
        actor: "BadDate",
        orderVersion: 4,
        workDate: "2027-99-01"
      }
    })
  );
  // Valid leap day (2028-02-29) and NULL neededBy are accepted; delete immediately afterward.
  await db2.order.create({
    data: {
      reference: "PT-LEAP-TMP",
      customerName: "Leap Check",
      email: "leap@example.com",
      service: "FINGERPRINT",
      receivedOn: "2028-02-29",
      stage: "RECEIVED",
      stageSince: "2028-02-29",
      neededBy: null
    }
  });
  await db2.order.delete({ where: { reference: "PT-LEAP-TMP" } });
});

test("forward migration 20261230120000_date_format_checks preserves legacy data and fails safely on bad dates", async (t) => {
  const { PrismaClient } = await import("@prisma/client");
  const { dir, file } = makeTempDb();
  const badFile = join(dir, "bad.db");
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const initSql = readFileSync(
    resolve("prisma/migrations/20261229183445_init/migration.sql"),
    "utf8"
  );
  const upgradeSql = readFileSync(
    resolve("prisma/migrations/20261230120000_date_format_checks/migration.sql"),
    "utf8"
  );

  // Use sqlite3 CLI or raw Prisma statements to apply ONLY the old migration first.
  const applyStatements = async (
    client: InstanceType<typeof PrismaClient>,
    sql: string
  ) => {
    const clean = sql
      .split("\n")
      .filter((line) => !line.trim().startsWith("--"))
      .join("\n");
    for (const stmt of clean.split(";")) {
      const s = stmt.trim();
      if (s) await client.$executeRawUnsafe(s);
    }
  };

  // 1. Valid populated old-schema DB (all 12 orders + mutated PT-1002 + Change row).
  const oldDb = new PrismaClient({ datasourceUrl: `file:${file}` });
  try {
    await applyStatements(oldDb, initSql);
    await seedOrders(oldDb, JSON.parse(readFileSync("orders.json", "utf8")));
    await advanceOrder(oldDb, "PT-1002", "MigQA", 0, "2027-01-11");
    await oldDb.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("PRAGMA defer_foreign_keys = ON");
      const clean = upgradeSql
        .split("\n")
        .filter(
          (line) =>
            !line.trim().startsWith("--") &&
            !line.trim().toUpperCase().startsWith("PRAGMA ")
        )
        .join("\n");
      for (const stmt of clean.split(";")) {
        const s = stmt.trim();
        if (s) await tx.$executeRawUnsafe(s);
      }
    });
    assert.equal(await oldDb.order.count(), 12);
    const pt1009 = await oldDb.order.findUniqueOrThrow({
      where: { reference: "PT-1009" }
    });
    assert.equal(pt1009.stage, "ON_HOLD");
    assert.equal(pt1009.heldFrom, "DOCS_CHECKED");
    assert.equal(pt1009.holdReason, null);
    const pt1003 = await oldDb.order.findUniqueOrThrow({
      where: { reference: "PT-1003" }
    });
    assert.equal(pt1003.email, "mei.tanaka@example.com");
    const pt1002 = await oldDb.order.findUniqueOrThrow({
      where: { reference: "PT-1002" }
    });
    assert.equal(pt1002.stage, "SUBMITTED");
    assert.equal(pt1002.version, 1);
    const hist = await oldDb.change.findMany({ where: { reference: "PT-1002" } });
    assert.equal(hist.length, 1);
    // Confirm AUTOINCREMENT sequence continues cleanly and FKs + integrity pass.
    await advanceOrder(oldDb, "PT-1002", "MigQA", 1, "2027-01-11");
    assert.equal((await getOrderHistory(oldDb, "PT-1002")).length, 2);
    const integrity = await oldDb.$queryRawUnsafe<Array<{ integrity_check: string }>>(
      "PRAGMA integrity_check;"
    );
    assert.equal(integrity[0]?.integrity_check, "ok");
    const fkCheck = await oldDb.$queryRawUnsafe<Array<Record<string, unknown>>>(
      "PRAGMA foreign_key_check;"
    );
    assert.equal(fkCheck.length, 0);
  } finally {
    await oldDb.$disconnect();
  }

  // 2. Old-schema DB with an invalid legacy date fails atomically without losing rows.
  const badDb = new PrismaClient({ datasourceUrl: `file:${badFile}` });
  try {
    await applyStatements(badDb, initSql);
    await badDb.$executeRawUnsafe(
      `INSERT INTO "Order" ("reference","customerName","email","service","receivedOn","stage","stageSince","updatedAt")
       VALUES ('PT-LEGACY-BAD','Legacy','leg@example.com','APOSTILLE','not-a-date','RECEIVED','2027-01-01',CURRENT_TIMESTAMP)`
    );
    await assert.rejects(() =>
      badDb.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("PRAGMA defer_foreign_keys = ON");
        const clean = upgradeSql
          .split("\n")
          .filter(
            (line) =>
              !line.trim().startsWith("--") &&
              !line.trim().toUpperCase().startsWith("PRAGMA ")
          )
          .join("\n");
        for (const stmt of clean.split(";")) {
          const s = stmt.trim();
          if (s) await tx.$executeRawUnsafe(s);
        }
      })
    );
    assert.equal(await badDb.order.count(), 1);
    assert.equal(
      (await badDb.order.findUniqueOrThrow({ where: { reference: "PT-LEGACY-BAD" } }))
        .receivedOn,
      "not-a-date"
    );
  } finally {
    await badDb.$disconnect();
  }
});

test("seed validation rejects duplicate refs or invalid rows without partial writes", async (t) => {
  const { dir, file } = makeTempDb();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = await openDatabase(file, { seed: false });
  t.after(() => db.$disconnect());

  const duplicateBatch = [raw[0], { ...raw[0], reference: " pt-1001 " }];
  const parsed = validateSeedBatch(duplicateBatch);
  assert.equal(parsed.rejected.length, 1);
  await assert.rejects(() => seedOrders(db, duplicateBatch), SeedImportError);
  assert.equal(await db.order.count(), 0);

  const badStageBatch = [raw[0], { ...raw[1], stage: "BOGUS" }];
  await assert.rejects(() => seedOrders(db, badStageBatch), SeedImportError);
  assert.equal(await db.order.count(), 0);

  // Disallowed control characters in reference, customerName, or holdReason are rejected.
  const ctrlBatch = validateSeedBatch([
    { ...raw[0], reference: "PT-9100\u0000" },
    { ...raw[0], reference: "PT-9101", customerName: "Bad\u0000Name" },
    {
      ...raw[0],
      reference: "PT-9102",
      stage: "ON_HOLD",
      heldFrom: "RECEIVED",
      holdReason: "Bad\u0000Reason"
    }
  ]);
  assert.equal(ctrlBatch.validated, 0);
  assert.equal(ctrlBatch.rejected.length, 3);

  // neededBy earlier than receivedOn emits a non-blocking warning instead of silent pass.
  const neededEarlyBatch = validateSeedBatch([
    {
      ...raw[0],
      reference: "PT-9001",
      receivedOn: "2027-01-10",
      stageSince: "2027-01-10",
      neededBy: "2026-12-31"
    }
  ]);
  assert.equal(neededEarlyBatch.rejected.length, 0);
  assert.equal(
    neededEarlyBatch.warnings.some(
      (w) => w.reference === "PT-9001" && w.code === "NEEDED_BY_BEFORE_RECEIVED"
    ),
    true
  );

  // Valid legacy PT-1009 passes with warning; PT-1001..PT-1012 all import.
  const full = await seedOrders(db, JSON.parse(readFileSync("orders.json", "utf8")));
  assert.equal(full.inserted, 12);
  assert.equal(full.warnings.length, 1);
});

test("Group G & H: rollback, multiple hold cycles, and real concurrent OCC requests", async (t) => {
  const { dir, file } = makeTempDb();
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const dbA = await openDatabase(file);
  const dbB = await openDatabase(file, { seed: false });
  t.after(async () => {
    await dbA.$disconnect();
    await dbB.$disconnect();
  });

  // Two simultaneous advances from separate Prisma clients on version 0.
  const results = await Promise.allSettled([
    advanceOrder(dbA, "PT-1003", "Alice", 0, "2027-01-11"),
    advanceOrder(dbB, "PT-1003", "Bob", 0, "2027-01-11")
  ]);
  const fulfilled = results.filter((r) => r.status === "fulfilled");
  const rejected = results.filter((r) => r.status === "rejected");
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.ok(rejected[0]!.reason instanceof Conflict);
  const afterRace = await findOrderByReference(dbA, "PT-1003");
  assert.equal(afterRace?.stage, "DOCS_CHECKED");
  assert.equal(afterRace?.version, 1);
  assert.equal((await getOrderHistory(dbA, "PT-1003")).length, 1);

  // Multiple hold/resume cycles across stages keep all prior reasons.
  await holdOrder(dbA, "PT-1003", "Alice", 1, "First pause", "2027-01-11");
  await resumeOrder(dbA, "PT-1003", "Alice", 2, "2027-01-11");
  await advanceOrder(dbA, "PT-1003", "Alice", 3, "2027-01-11");
  await holdOrder(dbA, "PT-1003", "Bob", 4, "Second pause", "2027-01-11");
  await resumeOrder(dbA, "PT-1003", "Bob", 5, "2027-01-11");
  const hist = await getOrderHistory(dbA, "PT-1003");
  assert.equal(hist.length, 6);
  assert.deepEqual(
    hist.filter((h) => h.action === "hold").map((h) => h.reason),
    ["Second pause", "First pause"]
  );

  // Rollback test on failing Change insert.
  await dbA.$executeRawUnsafe(
    "CREATE TRIGGER fail_change_insert BEFORE INSERT ON Change BEGIN SELECT RAISE(ABORT, 'boom'); END"
  );
  await assert.rejects(() => advanceOrder(dbA, "PT-1003", "Alice", 6, "2027-01-11"));
  const unchanged = await findOrderByReference(dbA, "PT-1003");
  assert.equal(unchanged?.stage, "SUBMITTED");
  assert.equal(unchanged?.version, 6);
  assert.equal((await getOrderHistory(dbA, "PT-1003")).length, 6);
  await dbA.$executeRawUnsafe("DROP TRIGGER fail_change_insert");

  // Unknown order errors cleanly.
  await assert.rejects(
    () => advanceOrder(dbA, "PT-9999", "Alice", 0, "2027-01-11"),
    MissingOrder
  );
  await assert.rejects(() => getOrderHistory(dbA, "PT-9999"), MissingOrder);

  // Concurrent hold vs advance on PT-1001 (v0): at most one succeeds.
  const holdVsAdvance = await Promise.allSettled([
    holdOrder(dbA, "PT-1001", "Alice", 0, "Wait scan", "2027-01-11"),
    advanceOrder(dbB, "PT-1001", "Bob", 0, "2027-01-11")
  ]);
  assert.equal(holdVsAdvance.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(holdVsAdvance.filter((r) => r.status === "rejected").length, 1);
  assert.equal((await getOrderHistory(dbA, "PT-1001")).length, 1);

  // Concurrent resume race + full 8-step lifecycle on PT-1007 (RECEIVED -> DELIVERED).
  await advanceOrder(dbA, "PT-1007", "QA", 0, "2027-01-11"); // v1 DOCS_CHECKED
  await holdOrder(dbA, "PT-1007", "QA", 1, "Hold 1", "2027-01-11"); // v2 ON_HOLD
  const resumeRace = await Promise.allSettled([
    resumeOrder(dbA, "PT-1007", "QA A", 2, "2027-01-11"),
    resumeOrder(dbB, "PT-1007", "QA B", 2, "2027-01-11")
  ]);
  assert.equal(resumeRace.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(
    resumeRace.filter((r) => r.status === "rejected" && r.reason instanceof Conflict)
      .length,
    1
  ); // v3 DOCS_CHECKED
  await advanceOrder(dbA, "PT-1007", "QA", 3, "2027-01-11"); // v4 SUBMITTED
  await holdOrder(dbA, "PT-1007", "QA", 4, "Hold 2", "2027-01-11"); // v5 ON_HOLD
  await resumeOrder(dbA, "PT-1007", "QA", 5, "2027-01-11"); // v6 SUBMITTED
  await advanceOrder(dbA, "PT-1007", "QA", 6, "2027-01-11"); // v7 ISSUED
  await advanceOrder(dbA, "PT-1007", "QA", 7, "2027-01-11"); // v8 DELIVERED
  const delivered1007 = await findOrderByReference(dbA, "PT-1007");
  assert.equal(delivered1007?.stage, "DELIVERED");
  assert.equal(delivered1007?.version, 8);
  assert.equal(delivered1007?.receivedOn, "2027-01-08");
  assert.equal(delivered1007?.heldFrom, null);
  assert.equal(delivered1007?.holdReason, null);
  assert.equal((await getOrderHistory(dbA, "PT-1007")).length, 8);
  await assert.rejects(() => advanceOrder(dbA, "PT-1007", "QA", 8, "2027-01-11"));
  await assert.rejects(() =>
    holdOrder(dbA, "PT-1007", "QA", 8, "After delivery", "2027-01-11")
  );
  await assert.rejects(() => resumeOrder(dbA, "PT-1007", "QA", 8, "2027-01-11"));

  // Legacy PT-1009 (null holdReason) resumes cleanly to DOCS_CHECKED; PT-1005 stays terminal.
  const resumed1009 = await resumeOrder(dbA, "PT-1009", "Sam", 0, "2027-01-11");
  assert.equal(resumed1009.stage, "DOCS_CHECKED");
  assert.equal(resumed1009.version, 1);
  const loaded1009 = await findOrderByReference(dbA, "PT-1009");
  assert.equal(loaded1009?.heldFrom, null);
  assert.equal(loaded1009?.holdReason, null);
  assert.equal(loaded1009?.stageSince, "2027-01-11");
  await assert.rejects(() => advanceOrder(dbA, "PT-1005", "Sam", 0, "2027-01-11"));
});

test("Group I: queries, summary counts, priority candidates, and customer privacy", async (t) => {
  const { dir, file } = makeTempDb();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = await openDatabase(file);
  t.after(() => db.$disconnect());

  const summary = await getDashboardSummary(db, "2027-01-11");
  assert.deepEqual(summary, {
    total: 12,
    open: 11,
    late: 4,
    atRisk: 4,
    onTrack: 3,
    completed: 1,
    onHold: 2
  });
  assert.equal(
    summary.late + summary.atRisk + summary.onTrack + summary.completed,
    summary.total
  );

  const lateOnHold = await listOrders(
    db,
    { risk: "LATE", stage: "ON_HOLD" },
    "2027-01-11"
  );
  assert.deepEqual(
    lateOnHold.items.map((r) => r.reference),
    ["PT-1009"]
  );
  const paged = await listOrders(
    db,
    { sortBy: "reference", page: 2, pageSize: 5 },
    "2027-01-11"
  );
  assert.equal(paged.totalMatching, 12);
  assert.equal(paged.items.length, 5);
  assert.equal((await getOpenOrders(db, "2027-01-11")).length, 11);
  assert.equal((await getPriorityCandidates(db, "2027-01-11")).length, 11);

  const pt1007 = await getOrderDetails(db, "PT-1007", "2027-01-11");
  assert.deepEqual(pt1007?.similar, ["PT-1008"]);
  assert.equal("email" in (pt1007 ?? {}), false);

  // Customer privacy boundary checks.
  const foundMei = await findCustomerOrder(
    db,
    " pt-1003 ",
    "  MEI.tanaka@EXAMPLE.com "
  );
  assert.ok(foundMei);
  assert.deepEqual(Object.keys(foundMei).sort(), [
    "message",
    "reference",
    "service",
    "status"
  ]);
  const foundHold = await findCustomerOrder(db, "PT-1004", "lucas.pereira@example.com");
  assert.equal(foundHold?.status, "Temporarily paused");
  assert.equal(JSON.stringify(foundHold).includes("Passport"), false);
  // Wrong email or cross-order email returns null.
  assert.equal(await findCustomerOrder(db, "PT-1003", "wrong@example.com"), null);
  assert.equal(await findCustomerOrder(db, "PT-1004", "mei.tanaka@example.com"), null);
  // Both Priya orders stay independently retrievable.
  assert.equal(
    (await findCustomerOrder(db, "PT-1007", "priya.nair@example.com"))?.reference,
    "PT-1007"
  );
  assert.equal(
    (await findCustomerOrder(db, "PT-1008", "priya.nair@example.com"))?.reference,
    "PT-1008"
  );

  // Date override changes risk without mutating stored receipt date.
  const futureSummary = await getDashboardSummary(db, "2027-01-25");
  assert.equal(futureSummary.late, 11);
  assert.equal((await findOrderByReference(db, "PT-1003"))?.receivedOn, "2027-01-07");
});

test("db-reset script refuses missing flag, production mode, and external paths", () => {
  const tsxBin = resolve("node_modules/.bin/tsx");
  const script = resolve("scripts/db-reset.ts");
  assert.throws(() => execFileSync(tsxBin, [script], { stdio: "pipe" }));
  assert.throws(() =>
    execFileSync(tsxBin, [script, "--confirm-dev-reset"], {
      env: { ...process.env, NODE_ENV: "production" },
      stdio: "pipe"
    })
  );
  assert.throws(() =>
    execFileSync(tsxBin, [script, "--confirm-dev-reset"], {
      env: { ...process.env, DATABASE_URL: "file:/tmp/outside.db" },
      stdio: "pipe"
    })
  );
});
