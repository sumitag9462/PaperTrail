import test from "node:test";
import assert from "node:assert/strict";
import raw from "../orders.json";
import {
  DEFAULT_PRIORITY_CAPACITY,
  DEFAULT_TODAY,
  RuleError,
  describe,
  derivePriorityReason,
  effectiveDeadline,
  rankOpenOrders,
  type DescribedOrder,
  type Order
} from "../shared/rules";

const sampleOrders: Order[] = raw.map((row) => ({ ...row, version: 0 }));
const sampleRows = sampleOrders.map((o) => describe(o, DEFAULT_TODAY));

function makeSyntheticOrders(count: number): DescribedOrder[] {
  const services = ["POLICE_CERT", "APOSTILLE", "FINGERPRINT"] as const;
  const stages = [
    "RECEIVED",
    "DOCS_CHECKED",
    "SUBMITTED",
    "ISSUED",
    "ON_HOLD"
  ] as const;
  return Array.from({ length: count }, (_, i) => {
    const day = String(1 + (i % 15)).padStart(2, "0");
    const stageDay = String(1 + (i % 10)).padStart(2, "0");
    const stage = stages[i % stages.length]!;
    const hasNeed = i % 3 === 0;
    const neededBy = hasNeed
      ? `2027-01-${String(8 + (i % 18)).padStart(2, "0")}`
      : null;
    const order: Order = {
      reference: `SY-${String(1000 + i)}`,
      customerName: `Synthetic Customer ${i}`,
      service: services[i % services.length]!,
      receivedOn: `2026-12-${day}`,
      stage,
      stageSince: `2027-01-${stageDay}`,
      neededBy,
      heldFrom: stage === "ON_HOLD" ? "RECEIVED" : null,
      holdReason: stage === "ON_HOLD" ? (i % 10 === 4 ? null : "Awaiting doc") : null,
      version: 0
    };
    return describe(order, DEFAULT_TODAY);
  });
}

test("Group A: effectiveDeadline handles null, earlier, later, equal, weekend, and invalid dates", () => {
  assert.deepEqual(effectiveDeadline("2027-01-15", null), {
    date: "2027-01-15",
    usesNeed: false,
    basis: "SERVICE_TARGET"
  });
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
  assert.deepEqual(effectiveDeadline("2027-01-13", "2027-01-13"), {
    date: "2027-01-13",
    usesNeed: false,
    basis: "BOTH"
  });
  // Weekend customer deadline is preserved verbatim (never shifted).
  assert.deepEqual(effectiveDeadline("2027-01-22", "2027-01-16"), {
    date: "2027-01-16",
    usesNeed: true,
    basis: "CUSTOMER_REQUEST"
  });
  assert.throws(() => effectiveDeadline("2027-02-29", null), RuleError);
  assert.throws(() => effectiveDeadline("2027-01-15", "2027-04-31"), RuleError);
});

test("Group B & C: original 12-order ranking matches independent expectation and excludes PT-1004/PT-1005", () => {
  const withSimilar = sampleRows.map((row) => ({
    ...row,
    similar:
      row.reference === "PT-1007"
        ? ["PT-1008"]
        : row.reference === "PT-1008"
          ? ["PT-1007"]
          : []
  }));
  const snapshot = JSON.stringify(withSimilar);
  const ranked = rankOpenOrders(withSimilar, DEFAULT_TODAY, DEFAULT_PRIORITY_CAPACITY);
  assert.equal(JSON.stringify(withSimilar), snapshot); // No mutation.

  assert.deepEqual(
    ranked.map((r) => r.reference),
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
  assert.deepEqual(
    ranked.map((r) => r.rank),
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
  );

  // PT-1009 keeps missing-reason warning; PT-1007 keeps primary document review action.
  assert.deepEqual(ranked[0]?.warnings, ["MISSING_HOLD_REASON"]);
  assert.equal(
    ranked[0]?.suggestedAction,
    "Investigate missing hold reason before resuming"
  );
  assert.equal(ranked[6]?.suggestedAction, "Review submitted documents");
  assert.ok(ranked[6]?.warnings.includes("POSSIBLE_DUPLICATE"));
  assert.ok(ranked[6]?.warnings.includes("CUSTOMER_DEADLINE_EARLIER"));
  assert.equal(ranked[8]?.deadlineBasis, "CUSTOMER_REQUEST"); // PT-1011
  assert.equal(ranked[9]?.deadlineBasis, "SERVICE_TARGET"); // PT-1006
  // Untied effective deadlines must not emit a tieBreakNote (MUT-16 regression).
  assert.equal(ranked[0]?.tieBreakNote, null); // PT-1009 (unique 2027-01-06)
  assert.equal(ranked[1]?.tieBreakNote, null); // PT-1001 (unique 2027-01-07)
  assert.ok(ranked[2]?.tieBreakNote?.includes("In stage since")); // PT-1012 tied with PT-1010

  // Capacity & invalid capacity handling.
  assert.equal(rankOpenOrders(withSimilar, DEFAULT_TODAY, 0).length, 0);
  assert.equal(rankOpenOrders(withSimilar, DEFAULT_TODAY, 1).length, 1);
  assert.equal(rankOpenOrders(withSimilar, DEFAULT_TODAY, 5).length, 5);
  assert.equal(rankOpenOrders(withSimilar, DEFAULT_TODAY, 50).length, 11);
  for (const bad of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 1001]) {
    assert.throws(() => rankOpenOrders(withSimilar, DEFAULT_TODAY, bad), RuleError);
  }
});

test("Group D, E, F: explanations, weekend passed date, 40-order baseline comparison, and invariants", () => {
  // Weekend-only gap must not say "0 working days overdue".
  const saturdayDue = describe(
    {
      reference: "WK-1",
      customerName: "Weekend Test",
      service: "FINGERPRINT",
      receivedOn: "2027-01-05",
      stage: "RECEIVED",
      stageSince: "2027-01-05",
      neededBy: null,
      heldFrom: null,
      holdReason: null,
      version: 0
    },
    "2027-01-10" // Sunday
  );
  const weekendReason = derivePriorityReason(
    { ...saturdayDue, due: "2027-01-09" },
    { date: "2027-01-09", basis: "SERVICE_TARGET" },
    "2027-01-10"
  );
  assert.equal(weekendReason.text, "Service deadline passed on 9 Jan 2027");
  assert.equal(weekendReason.text.includes("0 working days"), false);

  // All delivered -> empty queue.
  assert.deepEqual(rankOpenOrders([sampleRows[4]!], DEFAULT_TODAY, 10), []);

  // 40-order synthetic workload: invariants & comparison against service-only sorting.
  const forty = makeSyntheticOrders(40);
  const top10 = rankOpenOrders(forty, DEFAULT_TODAY, 10);
  const reversedTop10 = rankOpenOrders([...forty].reverse(), DEFAULT_TODAY, 10);
  assert.equal(top10.length, 10);
  assert.equal(new Set(top10.map((r) => r.reference)).size, 10);
  assert.deepEqual(
    top10.map((r) => r.reference),
    reversedTop10.map((r) => r.reference) // Permutation invariant.
  );
  for (let i = 1; i < top10.length; i++) {
    const prev = top10[i - 1]!;
    const curr = top10[i]!;
    assert.ok(
      prev.effectiveDeadline < curr.effectiveDeadline ||
        (prev.effectiveDeadline === curr.effectiveDeadline &&
          prev.stageSince <= curr.stageSince)
    );
  }
  // Customer name change must never change ranking.
  const renamed = forty.map((r) => ({ ...r, customerName: "ZZZ " + r.customerName }));
  assert.deepEqual(
    rankOpenOrders(renamed, DEFAULT_TODAY, 10).map((r) => r.reference),
    top10.map((r) => r.reference)
  );
  // Adding a lower-priority order must not alter top 10.
  const extraLow = describe(
    {
      reference: "SY-9999",
      customerName: "Far Future",
      service: "POLICE_CERT",
      receivedOn: "2027-01-20",
      stage: "RECEIVED",
      stageSince: "2027-01-20",
      neededBy: null,
      heldFrom: null,
      holdReason: null,
      version: 0
    },
    DEFAULT_TODAY
  );
  assert.deepEqual(
    rankOpenOrders([...forty, extraLow], DEFAULT_TODAY, 10).map((r) => r.reference),
    top10.map((r) => r.reference)
  );

  // Compare with service-only sorting on a pair where customer need flips order.
  const officialLaterButUrgent = describe(
    {
      reference: "CMP-1",
      customerName: "Urgent Need",
      service: "POLICE_CERT",
      receivedOn: "2027-01-08",
      stage: "RECEIVED",
      stageSince: "2027-01-08",
      neededBy: "2027-01-12",
      heldFrom: null,
      holdReason: null,
      version: 0
    },
    DEFAULT_TODAY
  );
  const officialEarlier = describe(
    {
      reference: "CMP-2",
      customerName: "Standard SLA",
      service: "FINGERPRINT",
      receivedOn: "2027-01-08",
      stage: "RECEIVED",
      stageSince: "2027-01-08",
      neededBy: null,
      heldFrom: null,
      holdReason: null,
      version: 0
    },
    DEFAULT_TODAY
  );
  assert.deepEqual(
    rankOpenOrders([officialEarlier, officialLaterButUrgent], DEFAULT_TODAY, 2).map(
      (r) => r.reference
    ),
    ["CMP-1", "CMP-2"]
  );
});
