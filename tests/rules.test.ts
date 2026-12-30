import test from "node:test";
import assert from "node:assert/strict";
import raw from "../orders.json";
import {
  ALL_STAGES,
  DEFAULT_TODAY,
  MAX_ACTOR_LENGTH,
  MAX_HOLD_REASON_LENGTH,
  ORDER_ACTIONS,
  RuleError,
  SERVICES,
  calculateServiceDueDate,
  calculateWorkingDaysOverdue,
  calculateWorkingDaysRemaining,
  canAdvance,
  canHold,
  canResume,
  classifyRisk,
  customerView,
  describe,
  effectiveDeadline,
  formatBusinessDate,
  getAllowedActions,
  isPlausibleEmail,
  isValidBusinessDate,
  isWorkingDay,
  morningQueue,
  normalizeEmail,
  normalizeReference,
  parseBusinessDate,
  parseChange,
  stages,
  transition,
  workingDaysAfter,
  workingDaysBetween,
  type Order
} from "../shared/rules";

const orders: Order[] = raw.map((row) => ({ ...row, version: 0 }));
const rows = orders.map((order) => describe(order, DEFAULT_TODAY));
const advance = parseChange({ action: "advance", actor: "Sam", version: 0 });
const hold = parseChange({
  action: "hold",
  reason: "  New scan  ",
  actor: "Sam",
  version: 0
});
const resume = parseChange({ action: "resume", actor: "Sam", version: 1 });

test("raw orders.json fixture preserves all 12 original records and anomalies", () => {
  assert.equal(raw.length, 12);
  assert.equal(new Set(raw.map((r) => r.reference)).size, 12);
  assert.equal(raw[2]?.reference, "PT-1003");
  assert.equal(raw[2]?.email, "Mei.Tanaka@Example.com ");
  assert.equal(raw[6]?.reference, "PT-1007");
  assert.equal(raw[7]?.reference, "PT-1008");
  assert.equal(raw[6]?.email, raw[7]?.email);
  assert.equal(raw[8]?.reference, "PT-1009");
  assert.equal(raw[8]?.stage, "ON_HOLD");
  assert.equal(raw[8]?.heldFrom, "DOCS_CHECKED");
  assert.equal(raw[8]?.holdReason, null);
});

test("Group A: strict calendar date validation rejects impossible dates", () => {
  for (const valid of [
    "2027-01-11",
    "2026-12-31",
    "2027-01-01",
    "2028-02-29",
    "2027-02-28",
    "2027-04-30"
  ]) {
    assert.equal(isValidBusinessDate(valid), true, valid);
    assert.equal(formatBusinessDate(parseBusinessDate(valid)), valid);
  }
  for (const invalid of [
    "2027-02-29",
    "2027-02-30",
    "2027-04-31",
    "2027-13-01",
    "2027-00-01",
    "2027-01-00",
    "2027-01-32",
    "2027-1-1",
    "",
    "invalid-date",
    null,
    undefined,
    20270111
  ]) {
    assert.equal(isValidBusinessDate(invalid), false, String(invalid));
  }
  assert.throws(
    () => parseBusinessDate("2027-02-29"),
    (err) => {
      return err instanceof RuleError && err.code === "INVALID_BUSINESS_DATE";
    }
  );
  assert.throws(() => formatBusinessDate(new Date("invalid")), RuleError);
});

test("Group B: working-day engine handles weekdays, weekends, boundaries, and holidays", () => {
  assert.equal(isWorkingDay("2027-01-04"), true); // Mon
  assert.equal(isWorkingDay("2027-01-08"), true); // Fri
  assert.equal(isWorkingDay("2027-01-09"), false); // Sat
  assert.equal(isWorkingDay("2027-01-10"), false); // Sun
  assert.equal(isWorkingDay("2026-12-25"), true); // Christmas Fri counts
  assert.equal(isWorkingDay("2027-01-01"), true); // New Year Fri counts

  assert.equal(workingDaysAfter("2027-01-08", 0), "2027-01-08");
  assert.equal(workingDaysAfter("2027-01-08", 1), "2027-01-11");
  assert.equal(workingDaysAfter("2027-01-08", 2), "2027-01-12");
  assert.equal(workingDaysAfter("2027-01-08", 3), "2027-01-13");
  assert.equal(workingDaysAfter("2027-01-09", 1), "2027-01-11");
  assert.equal(workingDaysAfter("2027-01-10", 1), "2027-01-11");
  assert.equal(workingDaysAfter("2026-12-31", 1), "2027-01-01");
  assert.equal(workingDaysAfter("2027-01-29", 1), "2027-02-01");
  assert.equal(workingDaysAfter("2028-02-28", 1), "2028-02-29"); // Leap year Tue
  assert.equal(workingDaysAfter("2028-02-29", 1), "2028-03-01");
  assert.equal(workingDaysAfter("2027-01-02", 10), "2027-01-15");

  for (const badCount of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => workingDaysAfter("2027-01-11", badCount), RuleError);
  }
  assert.throws(() => workingDaysAfter("2027-02-30", 1), RuleError);

  assert.equal(workingDaysBetween("2027-01-08", "2027-01-11"), 1);
  assert.equal(workingDaysBetween("2027-01-11", "2027-01-13"), 2);
  assert.equal(workingDaysBetween("2027-01-11", "2027-01-11"), 0);
  assert.equal(workingDaysBetween("2027-01-08", "2027-01-10"), 0);
  assert.equal(workingDaysBetween("2027-01-13", "2027-01-11"), 0);
});

test("Group C: service targets and all 12 fixture deadlines match independent expectations", () => {
  assert.equal(SERVICES.POLICE_CERT.targetWorkingDays, 10);
  assert.equal(SERVICES.APOSTILLE.targetWorkingDays, 7);
  assert.equal(SERVICES.FINGERPRINT.targetWorkingDays, 3);
  assert.throws(() => calculateServiceDueDate("2027-01-11", "UNKNOWN"), RuleError);
  assert.throws(() => calculateServiceDueDate("2027-02-29", "APOSTILLE"), RuleError);

  const expectedDue = [
    "2027-01-07",
    "2027-01-11",
    "2027-01-12",
    "2027-01-18",
    "2026-12-30",
    "2027-01-15",
    "2027-01-13",
    "2027-01-13",
    "2027-01-06",
    "2027-01-08",
    "2027-01-22",
    "2027-01-08"
  ];
  assert.deepEqual(
    rows.map((r) => r.due),
    expectedDue
  );
  // Changing stage or holding does not alter official service deadline.
  assert.equal(
    calculateServiceDueDate(orders[0]!.receivedOn, orders[0]!.service),
    "2027-01-07"
  );
  assert.deepEqual(effectiveDeadline("2027-01-22", "2027-01-14"), {
    date: "2027-01-14",
    usesNeed: true,
    basis: "CUSTOMER_REQUEST"
  });
  assert.deepEqual(effectiveDeadline("2027-01-15", "2027-01-29"), {
    date: "2027-01-15",
    usesNeed: false,
    basis: "SERVICE_TARGET"
  });
  assert.deepEqual(effectiveDeadline("2027-01-15", null), {
    date: "2027-01-15",
    usesNeed: false,
    basis: "SERVICE_TARGET"
  });
});

test("Group D: risk classification, weekend windows, and overdue/remaining counts", () => {
  assert.deepEqual(
    rows.map((r) => r.risk),
    [
      "LATE",
      "AT_RISK",
      "AT_RISK",
      "ON_TRACK",
      "COMPLETED",
      "ON_TRACK",
      "AT_RISK",
      "AT_RISK",
      "LATE",
      "LATE",
      "ON_TRACK",
      "LATE"
    ]
  );
  assert.equal(rows.filter((r) => r.risk === "LATE").length, 4);
  assert.equal(rows.filter((r) => r.risk === "AT_RISK").length, 4);
  assert.equal(rows.filter((r) => r.risk === "ON_TRACK").length, 3);
  assert.equal(rows.filter((r) => r.risk === "COMPLETED").length, 1);
  assert.equal(rows.filter((r) => r.stage === "ON_HOLD").length, 2);

  // Overdue and remaining figures on 2027-01-11
  assert.equal(calculateWorkingDaysOverdue("2027-01-11", "2027-01-06"), 3); // PT-1009
  assert.equal(calculateWorkingDaysOverdue("2027-01-11", "2027-01-07"), 2); // PT-1001
  assert.equal(calculateWorkingDaysOverdue("2027-01-11", "2027-01-08"), 1); // PT-1010/12
  assert.equal(calculateWorkingDaysRemaining("2027-01-11", "2027-01-11"), 0); // PT-1002
  assert.equal(calculateWorkingDaysRemaining("2027-01-11", "2027-01-12"), 1); // PT-1003
  assert.equal(calculateWorkingDaysRemaining("2027-01-11", "2027-01-13"), 2); // PT-1007/08
  assert.equal(rows[8]?.missingHoldReason, true);
  assert.equal(rows[3]?.missingHoldReason, false);

  // Friday window skips Sat/Sun -> Tue inclusive; Wed is ON_TRACK.
  assert.equal(classifyRisk("RECEIVED", "2027-01-12", "2027-01-08"), "AT_RISK");
  assert.equal(classifyRisk("RECEIVED", "2027-01-13", "2027-01-08"), "ON_TRACK");
  // Weekend today (Saturday): next 2 working days are Mon & Tue.
  assert.equal(classifyRisk("RECEIVED", "2027-01-08", "2027-01-09"), "LATE");
  assert.equal(classifyRisk("RECEIVED", "2027-01-12", "2027-01-09"), "AT_RISK");
  assert.equal(classifyRisk("RECEIVED", "2027-01-13", "2027-01-09"), "ON_TRACK");
  // Delivered always wins precedence over expired deadline.
  assert.equal(classifyRisk("DELIVERED", "2026-12-30", "2027-01-11"), "COMPLETED");
  // Configurable risk window (e.g. interview tweak to 3 working days).
  assert.equal(classifyRisk("RECEIVED", "2027-01-14", "2027-01-11", 3), "AT_RISK");
  // Monday window (PT-1003 boundary checks).
  assert.equal(describe(orders[2]!, "2027-01-12").risk, "AT_RISK");
  assert.equal(describe(orders[2]!, "2027-01-13").risk, "LATE");
});

test("morning queue ranks globally by effective deadline, stage age, then reference", () => {
  assert.deepEqual(morningQueue([...rows].reverse()), [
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
  ]);
  assert.deepEqual(morningQueue([rows[4]!]), []);
  assert.equal(rows[10]?.due, "2027-01-22");
  assert.equal(rows[10]?.priorityDate, "2027-01-14");
});

test("Group E: full 6x3 workflow state machine transition matrix", () => {
  for (const stage of ALL_STAGES) {
    for (const action of ORDER_ACTIONS) {
      const sample: Order = {
        ...orders[0]!,
        stage,
        heldFrom: stage === "ON_HOLD" ? "DOCS_CHECKED" : null,
        holdReason: stage === "ON_HOLD" ? "Waiting" : null
      };
      const req =
        action === "hold"
          ? parseChange({ action, actor: "José", version: 0, reason: "Doc blurry" })
          : parseChange({ action, actor: "José", version: 0 });
      const allowed = getAllowedActions(sample);
      const snapshot = { ...sample };

      if (allowed.includes(action)) {
        const result = transition(sample, req);
        assert.deepEqual(sample, snapshot); // Input never mutated.
        if (action === "advance") {
          assert.equal(canAdvance(sample), true);
          assert.equal(result.stage, stages[stages.indexOf(stage as never) + 1]);
          assert.equal(result.heldFrom, null);
          assert.equal(result.holdReason, null);
        } else if (action === "hold") {
          assert.equal(canHold(sample), true);
          assert.equal(result.stage, "ON_HOLD");
          assert.equal(result.heldFrom, stage);
          assert.equal(result.holdReason, "Doc blurry");
        } else {
          assert.equal(canResume(sample), true);
          assert.equal(result.stage, "DOCS_CHECKED");
          assert.equal(result.heldFrom, null);
          assert.equal(result.holdReason, null);
        }
      } else {
        assert.throws(() => transition(sample, req), RuleError);
        assert.deepEqual(sample, snapshot);
      }
    }
  }
});

test("delivered terminal, legacy PT-1009 resume, and malformed hold states", () => {
  for (const change of [advance, hold, resume]) {
    assert.throws(
      () => transition(orders[4]!, change),
      (err) => {
        return err instanceof RuleError && err.code === "ORDER_ALREADY_DELIVERED";
      }
    );
  }
  assert.equal(transition(orders[8]!, resume).stage, "DOCS_CHECKED");
  for (const badHeldFrom of [null, "ON_HOLD", "DELIVERED", "UNKNOWN"]) {
    const broken = { ...orders[8]!, heldFrom: badHeldFrom };
    assert.equal(canResume(broken), false);
    assert.throws(
      () => transition(broken, resume),
      (err) => {
        return err instanceof RuleError && err.code === "INVALID_RESUME_STATE";
      }
    );
  }
});

test("parseChange enforces strict input, actor, version, and hold reason rules", () => {
  assert.equal(
    parseChange({ actor: "  Asha  ", action: "advance", version: 0 }).actor,
    "Asha"
  );
  assert.equal(
    parseChange({
      actor: "Zoë O'Connor",
      action: "hold",
      version: 2,
      reason: "  ID photo glare!  "
    }).reason,
    "ID photo glare!"
  );
  assert.equal(normalizeEmail("  MEI.Tanaka@Example.COM "), "mei.tanaka@example.com");
  assert.equal(normalizeReference("  pt-1003 "), "PT-1003");
  assert.equal(isPlausibleEmail("mei.tanaka@example.com"), true);
  assert.equal(isPlausibleEmail("o'connor+1@sub.example.co.uk"), true);
  for (const badEmail of [
    "a@b..c",
    ".a@b.com",
    "a.@b.com",
    "a..b@c.com",
    "a@.b.com",
    "a@b.com.",
    "a@b",
    "a\u0000@b.com"
  ]) {
    assert.equal(isPlausibleEmail(badEmail), false, badEmail);
  }
  assert.equal(
    parseChange({
      actor: "Sam",
      action: "hold",
      version: 0,
      reason: "Line 1\nLine 2\tinfo"
    }).reason,
    "Line 1\nLine 2\tinfo"
  );

  const invalidCases: Array<[unknown, string]> = [
    [null, "INVALID_INPUT"],
    [[], "INVALID_INPUT"],
    [
      { actor: "Sam", version: 0, action: "advance", stage: "DELIVERED" },
      "INVALID_INPUT"
    ],
    [{ actor: "Sam", version: 0, action: "advance", reason: "Extra" }, "INVALID_INPUT"],
    [{ actor: "   ", version: 0, action: "advance" }, "ACTOR_REQUIRED"],
    [
      { actor: "A".repeat(MAX_ACTOR_LENGTH + 1), version: 0, action: "advance" },
      "ACTOR_REQUIRED"
    ],
    [{ actor: "Sam", action: "advance" }, "VERSION_REQUIRED"],
    [{ actor: "Sam", version: -1, action: "advance" }, "INVALID_VERSION"],
    [{ actor: "Sam", version: 1.5, action: "advance" }, "INVALID_VERSION"],
    [{ actor: "Sam", version: "0", action: "advance" }, "INVALID_VERSION"],
    [{ actor: "Sam", version: 0, action: "skip" }, "INVALID_ACTION"],
    [
      { actor: "Sam", version: 0, action: "hold", reason: "   " },
      "HOLD_REASON_REQUIRED"
    ],
    [{ actor: "Sam", version: 0, action: "hold" }, "HOLD_REASON_REQUIRED"],
    [
      {
        actor: "Sam",
        version: 0,
        action: "hold",
        reason: "x".repeat(MAX_HOLD_REASON_LENGTH + 1)
      },
      "HOLD_REASON_TOO_LONG"
    ],
    [{ actor: "Sam\u0000", version: 0, action: "advance" }, "INVALID_INPUT"],
    [
      { actor: "Sam", version: 0, action: "hold", reason: "bad\u0000note" },
      "INVALID_INPUT"
    ]
  ];
  for (const [input, code] of invalidCases) {
    assert.throws(
      () => parseChange(input),
      (err) => err instanceof RuleError && err.code === code,
      `Expected ${code} for ${JSON.stringify(input)}`
    );
  }
});

test("customerView returns strictly 4 safe fields and rejects unknown stages/services", () => {
  const view = customerView(orders[3]!);
  assert.deepEqual(Object.keys(view).sort(), [
    "message",
    "reference",
    "service",
    "status"
  ]);
  assert.equal(view.status, "Temporarily paused");
  assert.equal(JSON.stringify(view).includes("Passport"), false);
  assert.throws(
    () => customerView({ reference: "PT-1", service: "UNKNOWN", stage: "RECEIVED" }),
    RuleError
  );
  assert.throws(
    () => customerView({ reference: "PT-1", service: "APOSTILLE", stage: "BOGUS" }),
    RuleError
  );
});
