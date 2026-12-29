import test from "node:test";
import assert from "node:assert/strict";
import raw from "../orders.json";
import { workingDaysAfter, describe, morningQueue, customerView, stages, parseChange, transition, RuleError } from "../shared/rules";

const orders = raw.map(row => ({ ...row, version: 0 }));
const rows = orders.map(order => describe(order, "2027-01-11"));
const advance = parseChange({ action: "advance", actor: "Sam", version: 0 });
const hold = parseChange({ action: "hold", reason: "  New scan  ", actor: "Sam", version: 0 });
const resume = parseChange({ action: "resume", actor: "Sam", version: 1 });

test("start after receipt and skip weekends, including a Saturday receipt", () => {
  assert.equal(workingDaysAfter("2027-01-08", 1), "2027-01-11");
  assert.equal(workingDaysAfter("2027-01-09", 1), "2027-01-11");
  assert.equal(workingDaysAfter("2027-01-10", 1), "2027-01-11");
  assert.equal(workingDaysAfter("2026-12-31", 1), "2027-01-01");
  assert.equal(rows[5].due, "2027-01-15");
});

test("every fixture gets the expected due date, including held and delivered orders", () => {
  assert.deepEqual(rows.map(r => r.due), [
    "2027-01-07","2027-01-11","2027-01-12","2027-01-18","2026-12-30","2027-01-15",
    "2027-01-13","2027-01-13","2027-01-06","2027-01-08","2027-01-22","2027-01-08"
  ]);
  assert.deepEqual(rows.map(r => r.urgency), [
    "Late","At risk","At risk","On track","Delivered","On track",
    "At risk","At risk","Late","Late","On track","Late"
  ]);
});

test("two working days is inclusive even across weekends", () => {
  assert.equal(describe(orders[2], "2027-01-08").urgency, "At risk");
  assert.equal(describe(orders[6], "2027-01-08").urgency, "On track");
  assert.equal(describe(orders[2], "2027-01-12").urgency, "At risk");
  assert.equal(describe(orders[2], "2027-01-13").urgency, "Late");
});

test("rank by earlier need or target, then stage age, then reference", () => {
  assert.deepEqual(morningQueue([...rows].reverse()), [
    "PT-1009","PT-1001","PT-1012","PT-1010","PT-1002",
    "PT-1003","PT-1007","PT-1008","PT-1011","PT-1006"
  ]);
  assert.deepEqual(morningQueue([rows[4]]), []);
  assert.equal(rows[10].due, "2027-01-22");
  assert.equal(rows[10].priorityDate, "2027-01-14");
});

test("every active stage advances one step, pauses and resumes exactly", () => {
  for (const [index, stage] of stages.slice(0, -1).entries()) {
    const current = { ...orders[0], stage };
    assert.equal(transition(current, advance).stage, stages[index+1]);
    const paused = { ...current, ...transition(current, hold) };
    assert.equal(paused.heldFrom, stage);
    assert.equal(paused.holdReason, "New scan");
    assert.deepEqual(transition(paused, resume), { stage, heldFrom: null, holdReason: null });
    assert.throws(() => transition(paused, advance), RuleError);
    assert.throws(() => transition(paused, hold), RuleError);
    assert.throws(() => transition(current, resume), RuleError);
  }
});

test("delivered is terminal and the incomplete historical hold can resume", () => {
  for (const change of [advance, hold, resume]) {
    assert.throws(() => transition(orders[4], change), RuleError);
  }
  assert.equal(transition(orders[8], resume).stage, "DOCS_CHECKED");
  assert.throws(() => transition({ ...orders[8], heldFrom: "DELIVERED" }, resume), RuleError);
});

test("reject missing identity, blank reasons, arbitrary destinations and unknown actions", () => {
  for (const input of [null, {}, { ...hold, reason: " " }, { ...hold, actor: " " },
    { ...hold, version: -1 }, { ...hold, stage: "DELIVERED" },
    { actor: "Sam", version: 0, action: "skip" }]) {
    assert.throws(() => parseChange(input), RuleError);
  }
});

test("only four safe fields leave the customer endpoint for a hold", () => {
  const view = customerView(orders[3]);
  assert.deepEqual(Object.keys(view).sort(), ["message","reference","service","status"]);
  assert.equal(view.status, "Temporarily paused");
  assert.equal(JSON.stringify(view).includes("Passport"), false);
});
