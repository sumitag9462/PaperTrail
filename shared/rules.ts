export const TODAY = "2027-01-11";
export const stages = ["RECEIVED", "DOCS_CHECKED", "SUBMITTED", "ISSUED", "DELIVERED"];
export const stageName: Record<string,string> = {
  RECEIVED: "Received", DOCS_CHECKED: "Documents checked",
  SUBMITTED: "Submitted", ISSUED: "Issued", DELIVERED: "Delivered", ON_HOLD: "On hold"
};
export const serviceName: Record<string,string> = {
  POLICE_CERT: "Police certificate", APOSTILLE: "Apostille", FINGERPRINT: "Fingerprinting"
};
const targets: Record<string,number> = { POLICE_CERT: 10, APOSTILLE: 7, FINGERPRINT: 3 };

export type Order = {
  reference: string; customerName: string; service: string; receivedOn: string;
  stage: string; stageSince: string; neededBy: string | null; heldFrom: string | null;
  holdReason: string | null; version: number
};
export type HistoryEntry = {
  id: number; before: string; after: string; actor: string; at: string;
  reason: string | null; workDate: string
};
export type Desk = { today: string; orders: Row[]; queue: string[] };
export type CustomerView = { reference: string; service: string; status: string; message: string };
export type Row = ReturnType<typeof describe> & { similar: string[] };
export type ChangeRequest = { action: string; version: number; actor: string; reason?: string };

export class RuleError extends Error {}

export function workingDaysAfter(day: string, count: number) {
  const date = new Date(day + "T00:00:00Z");
  while (count > 0) {
    date.setUTCDate(date.getUTCDate() + 1);
    if (date.getUTCDay() % 6 !== 0) count--;
  }
  return date.toISOString().slice(0, 10);
}

export function describe(order: Order, today = TODAY) {
  const target = targets[order.service];
  if (!Number.isInteger(target)) throw new RuleError("Unknown service");
  const due = workingDaysAfter(order.receivedOn, target);
  const urgency = order.stage === "DELIVERED" ? "Delivered"
    : due < today ? "Late"
    : due <= workingDaysAfter(today, 2) ? "At risk" : "On track";
  const usesNeed = !!order.neededBy && order.neededBy < due;
  const priorityDate = usesNeed ? order.neededBy! : due;
  return { ...order, due, urgency, usesNeed, priorityDate };
}

// Rank globally, independent of list filters. ISO date strings sort chronologically.
export function morningQueue(rows: ReturnType<typeof describe>[]) {
  return rows.filter(row => row.stage !== "DELIVERED")
    .sort((a, b) => a.priorityDate.localeCompare(b.priorityDate)
      || a.stageSince.localeCompare(b.stageSince)
      || a.reference.localeCompare(b.reference))
    .slice(0, 10).map(row => row.reference);
}

export function nextStage(stage: string) {
  const index = stages.indexOf(stage);
  return index < 0 ? undefined : stages[index + 1];
}

export function cleanText(value: unknown, max: number) {
  if (typeof value !== "string" || value.length > max) return "";
  return value.trim();
}

export function parseChange(input: unknown): ChangeRequest {
  if (!input || typeof input !== "object") throw new RuleError("Enter a valid change.");
  const body = input as Record<string, unknown>;
  if (Object.keys(body).some(key => !["actor", "action", "version", "reason"].includes(key)))
    throw new RuleError("Unexpected fields. Send an action only.");
  const actor = cleanText(body.actor, 80);
  const action = cleanText(body.action, 20);
  const reason = cleanText(body.reason, 500);
  const version = body.version;
  if (!actor) throw new RuleError("Enter your name (up to 80 characters).");
  if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 0)
    throw new RuleError("Order version required.");
  if (action === "hold" && !reason) throw new RuleError("Enter a hold reason (up to 500 characters).");
  if (action !== "hold" && body.reason !== undefined) throw new RuleError("Only holds take a reason.");
  if (!["hold", "resume", "advance"].includes(action)) throw new RuleError("Unknown action.");
  return { actor, action, version, reason };
}

// The client never gets to choose a destination stage.
export function transition(order: Order, change: ChangeRequest) {
  const { stage, heldFrom } = order;
  const { action, reason } = change;
  if (stage === "DELIVERED") throw new RuleError("Delivered orders are closed.");
  if (stage === "ON_HOLD") {
    if (action !== "resume" || !heldFrom || !nextStage(heldFrom))
      throw new RuleError("Resume the order at its saved stage first.");
    return { stage: heldFrom, heldFrom: null, holdReason: null };
  }
  const next = nextStage(stage);
  if (!next) throw new RuleError("Unknown stage.");
  if (action === "hold" && reason?.trim())
    return { stage: "ON_HOLD", heldFrom: stage, holdReason: reason.trim() };
  if (action === "advance")
    return { stage: next, heldFrom: null, holdReason: null };
  throw new RuleError("That change is not available at this stage.");
}

const wording: Record<string, [string, string]> = {
  RECEIVED: ["Order received", "We have your order. We’ll check your documents next."],
  DOCS_CHECKED: ["Documents checked", "We’ve checked your documents and are preparing your application."],
  SUBMITTED: ["Application sent", "We’ve sent your application to the issuing office. We’re waiting for the document."],
  ISSUED: ["Document ready", "Your document has been issued. We’re arranging delivery."],
  DELIVERED: ["Delivered", "Your document has been delivered. Please contact our team if you haven’t received it."],
  ON_HOLD: ["Temporarily paused", "We’ve paused your order. Please check your email or contact our team for the next step."]
};

export function customerView(order: Order): CustomerView {
  const [status, message] = wording[order.stage];
  return { reference: order.reference, service: serviceName[order.service], status, message };
}
