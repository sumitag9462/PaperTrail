export const DEFAULT_TODAY = "2027-01-11";
export const RISK_WINDOW_WORKING_DAYS = 2;
export const DEFAULT_PRIORITY_CAPACITY = 10;
const MAX_PRIORITY_CAPACITY = 1000;

export const MAX_ACTOR_LENGTH = 80;
export const MAX_HOLD_REASON_LENGTH = 500;
export const MAX_REFERENCE_LENGTH = 60;
export const MAX_CUSTOMER_NAME_LENGTH = 160;
export const MAX_EMAIL_LENGTH = 254;
export const MAX_SEARCH_LENGTH = 80;
const MAX_WORKING_DAY_STEP = 36_500; // 100 years guard against accidental runaway loops.

export const SERVICES = {
  POLICE_CERT: { label: "Police certificate", targetWorkingDays: 10 },
  APOSTILLE: { label: "Apostille", targetWorkingDays: 7 },
  FINGERPRINT: { label: "Fingerprinting", targetWorkingDays: 3 }
} as const;

export type ServiceCode = keyof typeof SERVICES;
export const SERVICE_CODES = Object.keys(SERVICES) as ServiceCode[];

export const stages = [
  "RECEIVED",
  "DOCS_CHECKED",
  "SUBMITTED",
  "ISSUED",
  "DELIVERED"
] as const;

export type NormalStage = (typeof stages)[number];
export type OrderStage = NormalStage | "ON_HOLD";
export const ALL_STAGES: readonly OrderStage[] = [...stages, "ON_HOLD"];
export const ACTIVE_HOLD_FROM_STAGES: readonly NormalStage[] = [
  "RECEIVED",
  "DOCS_CHECKED",
  "SUBMITTED",
  "ISSUED"
];

export const ORDER_ACTIONS = ["advance", "hold", "resume"] as const;
export type OrderAction = (typeof ORDER_ACTIONS)[number];

export const RISK_STATUSES = ["LATE", "AT_RISK", "ON_TRACK", "COMPLETED"] as const;
export type RiskStatus = (typeof RISK_STATUSES)[number];

export const ORDER_SORT_FIELDS = [
  "reference",
  "customerName",
  "receivedOn",
  "due",
  "stageSince",
  "neededBy",
  "priorityDate"
] as const;
export type SortField = (typeof ORDER_SORT_FIELDS)[number];

export const stageName: Record<OrderStage, string> = {
  RECEIVED: "Received",
  DOCS_CHECKED: "Documents checked",
  SUBMITTED: "Submitted",
  ISSUED: "Issued",
  DELIVERED: "Delivered",
  ON_HOLD: "On hold"
};

export const serviceName: Record<ServiceCode, string> = {
  POLICE_CERT: SERVICES.POLICE_CERT.label,
  APOSTILLE: SERVICES.APOSTILLE.label,
  FINGERPRINT: SERVICES.FINGERPRINT.label
};

export function getStageName(stage: string | null | undefined): string {
  return stage && isOrderStage(stage) ? stageName[stage] : String(stage ?? "");
}

export function getServiceName(service: string): string {
  return isServiceCode(service) ? serviceName[service] : service;
}

export const riskLabel: Record<RiskStatus, string> = {
  LATE: "Late",
  AT_RISK: "At risk",
  ON_TRACK: "On track",
  COMPLETED: "Delivered"
};

export type DomainErrorCode =
  | "INVALID_INPUT"
  | "INVALID_REFERENCE"
  | "INVALID_SERVICE"
  | "INVALID_STAGE"
  | "INVALID_ACTION"
  | "INVALID_TRANSITION"
  | "INVALID_RECEIVED_DATE"
  | "INVALID_BUSINESS_DATE"
  | "ACTOR_REQUIRED"
  | "HOLD_REASON_REQUIRED"
  | "HOLD_REASON_TOO_LONG"
  | "ORDER_ALREADY_ON_HOLD"
  | "ORDER_NOT_ON_HOLD"
  | "ORDER_ALREADY_DELIVERED"
  | "INVALID_RESUME_STATE"
  | "VERSION_REQUIRED"
  | "INVALID_VERSION";

export type Order = {
  reference: string;
  customerName: string;
  service: string;
  receivedOn: string;
  stage: string;
  stageSince: string;
  neededBy: string | null;
  heldFrom: string | null;
  holdReason: string | null;
  version: number;
};

export type HistoryEntry = {
  id: number;
  action: string;
  before: string;
  after: string;
  actor: string;
  at: string;
  reason: string | null;
  workDate: string;
  orderVersion: number;
};

export type DescribedOrder = Order & {
  due: string;
  risk: RiskStatus;
  urgency: string;
  workingDaysRemaining: number;
  workingDaysOverdue: number;
  usesNeed: boolean;
  priorityDate: string;
  missingHoldReason: boolean;
  nextStage: NormalStage | null;
  allowedActions: OrderAction[];
};

export type OrderListMeta = {
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  businessDate: string;
};

export type DeadlineBasis = "SERVICE_TARGET" | "CUSTOMER_REQUEST" | "BOTH";

export type PriorityWarningCode =
  "MISSING_HOLD_REASON" | "POSSIBLE_DUPLICATE" | "CUSTOMER_DEADLINE_EARLIER";

export type PriorityReasonCode =
  | "SERVICE_OVERDUE"
  | "SERVICE_DUE_TODAY"
  | "SERVICE_DUE_SOON"
  | "CUSTOMER_DEADLINE_PASSED"
  | "CUSTOMER_DEADLINE_TODAY"
  | "CUSTOMER_DEADLINE_EARLIER"
  | "UPCOMING_DEADLINE";

export type PriorityRecommendation = {
  rank: number;
  reference: string;
  customerName: string;
  service: string;
  stage: string;
  stageSince: string;
  dueDate: string;
  neededBy: string | null;
  effectiveDeadline: string;
  deadlineBasis: DeadlineBasis;
  risk: RiskStatus;
  urgency: string;
  workingDaysOverdue: number;
  workingDaysRemaining: number;
  reasonCode: PriorityReasonCode;
  priorityReason: string;
  tieBreakNote: string | null;
  suggestedAction: string;
  warnings: PriorityWarningCode[];
  similar: string[];
  missingHoldReason: boolean;
};

export type PriorityMeta = {
  businessDate: string;
  capacity: number;
  openOrders: number;
  selectedOrders: number;
  remainingOrders: number;
  lateInSelection: number;
};

export type PriorityResponse = {
  data: PriorityRecommendation[];
  meta: PriorityMeta;
};

export type Row = DescribedOrder & { similar: string[] };
export type Desk = {
  today: string;
  orders: Row[];
  queue: string[];
  meta?: OrderListMeta;
};
export type ApiErrorResponse = {
  error: {
    code: string;
    message: string;
    requestId?: string;
  };
};
export type DashboardSummary = {
  total: number;
  open: number;
  late: number;
  atRisk: number;
  onTrack: number;
  completed: number;
  onHold: number;
};
export type DashboardSummaryResponse = {
  businessDate: string;
  totalOrders: number;
  openOrders: number;
  lateOrders: number;
  atRiskOrders: number;
  onTrackOrders: number;
  deliveredOrders: number;
  onHoldOrders: number;
  byStage: Record<OrderStage, number>;
};
export type CustomerView = {
  reference: string;
  service: string;
  status: string;
  message: string;
};
export type ChangeRequest = {
  action: OrderAction;
  version: number;
  actor: string;
  reason?: string;
};
export type TransitionResult = {
  stage: OrderStage;
  heldFrom: NormalStage | null;
  holdReason: string | null;
};

export class RuleError extends Error {
  readonly code: DomainErrorCode;

  constructor(message: string, code: DomainErrorCode = "INVALID_TRANSITION") {
    super(message);
    this.name = "RuleError";
    this.code = code;
  }
}

export function isServiceCode(value: string): value is ServiceCode {
  return Object.prototype.hasOwnProperty.call(SERVICES, value);
}

export function isNormalStage(value: string): value is NormalStage {
  return (stages as readonly string[]).includes(value);
}

export function isActiveHoldFromStage(value: string): value is NormalStage {
  return (ACTIVE_HOLD_FROM_STAGES as readonly string[]).includes(value);
}

export function isOrderStage(value: string): value is OrderStage {
  return (ALL_STAGES as readonly string[]).includes(value);
}

export function isOrderAction(value: string): value is OrderAction {
  return (ORDER_ACTIONS as readonly string[]).includes(value);
}

export function normalizeReference(value: string): string {
  return value.trim().toUpperCase();
}

export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

export function hasDisallowedControlChar(
  value: string,
  allowNewlines = false
): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (allowNewlines && (code === 0x09 || code === 0x0a || code === 0x0d)) {
      continue;
    }
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export function isPlausibleEmail(value: string): boolean {
  const normalized = normalizeEmail(value);
  if (!normalized || normalized.length > MAX_EMAIL_LENGTH) return false;
  if (/\s/.test(normalized) || hasDisallowedControlChar(normalized)) return false;
  const parts = normalized.split("@");
  if (parts.length !== 2) return false;
  const [local, domain] = parts;
  if (!local || !domain) return false;
  if (local.startsWith(".") || local.endsWith(".") || local.includes("..")) {
    return false;
  }
  if (
    !domain.includes(".") ||
    domain.startsWith(".") ||
    domain.endsWith(".") ||
    domain.includes("..")
  ) {
    return false;
  }
  return true;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// Validates strict YYYY-MM-DD syntax AND rejects impossible calendar dates
// (such as 2027-02-29 or 2027-04-31) that JS Date would silently roll forward.
export function isValidBusinessDate(value: unknown): value is string {
  if (typeof value !== "string" || !ISO_DATE_RE.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  if (
    year === undefined ||
    month === undefined ||
    day === undefined ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return false;
  }
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}

export function parseBusinessDate(
  value: string,
  code: DomainErrorCode = "INVALID_BUSINESS_DATE"
): Date {
  if (!isValidBusinessDate(value)) {
    throw new RuleError(`Invalid calendar date: ${String(value)}`, code);
  }
  const [year, month, day] = value.split("-").map(Number);
  return new Date(Date.UTC(year!, month! - 1, day!));
}

export function formatBusinessDate(date: Date): string {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    throw new RuleError("Invalid date object.", "INVALID_BUSINESS_DATE");
  }
  const year = String(date.getUTCFullYear()).padStart(4, "0");
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function isWorkingDay(day: string): boolean {
  const dow = parseBusinessDate(day).getUTCDay();
  return dow !== 0 && dow !== 6;
}

// Exclusive start semantics: day 1 is the first Mon-Fri after `day`.
// Public holidays are ignored by assignment specification.
export function workingDaysAfter(day: string, count: number): string {
  if (
    typeof count !== "number" ||
    !Number.isSafeInteger(count) ||
    count < 0 ||
    count > MAX_WORKING_DAY_STEP
  ) {
    throw new RuleError(
      "Working day count must be a non-negative integer.",
      "INVALID_INPUT"
    );
  }
  const date = parseBusinessDate(day);
  let remaining = count;
  while (remaining > 0) {
    date.setUTCDate(date.getUTCDate() + 1);
    if (date.getUTCDay() % 6 !== 0) remaining--;
  }
  return formatBusinessDate(date);
}

// Counts working days strictly after `startDay` up to and including `endDay`.
// Returns 0 when `endDay <= startDay`.
export function workingDaysBetween(startDay: string, endDay: string): number {
  const start = parseBusinessDate(startDay);
  const end = parseBusinessDate(endDay);
  if (end.getTime() <= start.getTime()) return 0;
  let count = 0;
  while (start.getTime() < end.getTime()) {
    start.setUTCDate(start.getUTCDate() + 1);
    if (start.getUTCDay() % 6 !== 0) count++;
  }
  return count;
}

export function calculateWorkingDaysRemaining(today: string, dueDate: string): number {
  parseBusinessDate(today, "INVALID_BUSINESS_DATE");
  parseBusinessDate(dueDate, "INVALID_BUSINESS_DATE");
  if (dueDate > today) return workingDaysBetween(today, dueDate);
  if (dueDate < today) return -workingDaysBetween(dueDate, today);
  return 0;
}

export function calculateWorkingDaysOverdue(today: string, dueDate: string): number {
  parseBusinessDate(today, "INVALID_BUSINESS_DATE");
  parseBusinessDate(dueDate, "INVALID_BUSINESS_DATE");
  return dueDate < today ? workingDaysBetween(dueDate, today) : 0;
}

export function calculateServiceDueDate(receivedOn: string, service: string): string {
  parseBusinessDate(receivedOn, "INVALID_RECEIVED_DATE");
  if (!isServiceCode(service)) {
    throw new RuleError(`Unknown service: ${service}`, "INVALID_SERVICE");
  }
  return workingDaysAfter(receivedOn, SERVICES[service].targetWorkingDays);
}

export function classifyRisk(
  stage: string,
  dueDate: string,
  today: string = DEFAULT_TODAY,
  riskWindowWorkingDays: number = RISK_WINDOW_WORKING_DAYS
): RiskStatus {
  if (!isOrderStage(stage)) {
    throw new RuleError(`Unknown stage: ${stage}`, "INVALID_STAGE");
  }
  parseBusinessDate(dueDate, "INVALID_BUSINESS_DATE");
  parseBusinessDate(today, "INVALID_BUSINESS_DATE");
  if (stage === "DELIVERED") return "COMPLETED";
  if (dueDate < today) return "LATE";
  if (dueDate <= workingDaysAfter(today, riskWindowWorkingDays)) {
    return "AT_RISK";
  }
  return "ON_TRACK";
}

export function effectiveDeadline(
  dueDate: string,
  neededBy: string | null
): { date: string; usesNeed: boolean; basis: DeadlineBasis } {
  parseBusinessDate(dueDate, "INVALID_BUSINESS_DATE");
  if (neededBy !== null) {
    parseBusinessDate(neededBy, "INVALID_BUSINESS_DATE");
    if (neededBy < dueDate) {
      return { date: neededBy, usesNeed: true, basis: "CUSTOMER_REQUEST" };
    }
    if (neededBy === dueDate) {
      return { date: dueDate, usesNeed: false, basis: "BOTH" };
    }
  }
  return { date: dueDate, usesNeed: false, basis: "SERVICE_TARGET" };
}

export function describe(
  order: Order,
  today: string = DEFAULT_TODAY,
  riskWindowWorkingDays: number = RISK_WINDOW_WORKING_DAYS
): DescribedOrder {
  const due = calculateServiceDueDate(order.receivedOn, order.service);
  const risk = classifyRisk(order.stage, due, today, riskWindowWorkingDays);
  const urgency = riskLabel[risk];
  const { date: priorityDate, usesNeed } = effectiveDeadline(due, order.neededBy);
  const workingDaysRemaining =
    order.stage === "DELIVERED" ? 0 : calculateWorkingDaysRemaining(today, due);
  const workingDaysOverdue =
    order.stage === "DELIVERED" ? 0 : calculateWorkingDaysOverdue(today, due);
  const missingHoldReason =
    order.stage === "ON_HOLD" && (!order.holdReason || !order.holdReason.trim());
  const allowedActions = getAllowedActions(order);
  const upcomingStage = isActiveHoldFromStage(order.stage)
    ? (nextStage(order.stage) ?? null)
    : null;
  return {
    ...order,
    due,
    risk,
    urgency,
    workingDaysRemaining,
    workingDaysOverdue,
    usesNeed,
    priorityDate,
    missingHoldReason,
    nextStage: upcomingStage,
    allowedActions
  };
}

function formatShortUtcDate(iso: string): string {
  const parsed = parseBusinessDate(iso);
  const months = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec"
  ];
  return `${parsed.getUTCDate()} ${months[parsed.getUTCMonth()]} ${parsed.getUTCFullYear()}`;
}

export function derivePriorityReason(
  row: Pick<
    DescribedOrder,
    "due" | "neededBy" | "workingDaysOverdue" | "workingDaysRemaining"
  >,
  effective: { date: string; basis: DeadlineBasis },
  today: string
): { code: PriorityReasonCode; text: string } {
  if (effective.basis === "CUSTOMER_REQUEST" && row.neededBy) {
    if (row.neededBy < today) {
      return {
        code: "CUSTOMER_DEADLINE_PASSED",
        text: `Customer deadline passed on ${formatShortUtcDate(row.neededBy)}`
      };
    }
    if (row.neededBy === today) {
      return {
        code: "CUSTOMER_DEADLINE_TODAY",
        text: "Customer needs this today"
      };
    }
    return {
      code: "CUSTOMER_DEADLINE_EARLIER",
      text: `Customer needs this by ${formatShortUtcDate(row.neededBy)}`
    };
  }

  if (row.due < today) {
    if (row.workingDaysOverdue === 0) {
      // Weekend-only gap: avoid misleading "0 working days overdue".
      return {
        code: "SERVICE_OVERDUE",
        text: `Service deadline passed on ${formatShortUtcDate(row.due)}`
      };
    }
    return {
      code: "SERVICE_OVERDUE",
      text: `${row.workingDaysOverdue} working day${row.workingDaysOverdue === 1 ? "" : "s"} overdue`
    };
  }
  if (row.due === today) {
    return {
      code: "SERVICE_DUE_TODAY",
      text:
        effective.basis === "BOTH"
          ? "Service and customer deadlines are today"
          : "Service deadline is today"
    };
  }
  if (row.workingDaysRemaining <= RISK_WINDOW_WORKING_DAYS) {
    return {
      code: "SERVICE_DUE_SOON",
      text:
        row.workingDaysRemaining === 1
          ? effective.basis === "BOTH"
            ? "Service and customer deadlines are next working day"
            : "Due next working day"
          : `Due in ${row.workingDaysRemaining} working days`
    };
  }
  return {
    code: "UPCOMING_DEADLINE",
    text:
      effective.basis === "BOTH"
        ? `Service and customer deadlines are ${formatShortUtcDate(row.due)}`
        : `Service due ${formatShortUtcDate(row.due)}`
  };
}

export function deriveSuggestedAction(
  row: Pick<DescribedOrder, "stage" | "missingHoldReason">
): string {
  if (row.stage === "ON_HOLD") {
    return row.missingHoldReason
      ? "Investigate missing hold reason before resuming"
      : "Review hold and decide if follow-up is needed";
  }
  const labels: Record<string, string> = {
    RECEIVED: "Review submitted documents",
    DOCS_CHECKED: "Review readiness for submission",
    SUBMITTED: "Check application progress",
    ISSUED: "Arrange delivery of issued document"
  };
  return labels[row.stage] ?? "Review order";
}

function compareAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

// Pure deterministic ranking over all eligible open orders; never mutates input.
// Complexity: O(n log n) time, O(n) space.
export function rankOpenOrders(
  rows: ReadonlyArray<DescribedOrder & { similar?: string[] }>,
  today: string = DEFAULT_TODAY,
  capacity: number = DEFAULT_PRIORITY_CAPACITY
): PriorityRecommendation[] {
  parseBusinessDate(today, "INVALID_BUSINESS_DATE");
  if (
    typeof capacity !== "number" ||
    !Number.isSafeInteger(capacity) ||
    capacity < 0 ||
    capacity > MAX_PRIORITY_CAPACITY
  ) {
    throw new RuleError(
      `Priority capacity must be an integer between 0 and ${MAX_PRIORITY_CAPACITY}.`,
      "INVALID_INPUT"
    );
  }
  if (capacity === 0) return [];

  const enriched = rows
    .filter((row) => row.stage !== "DELIVERED")
    .map((row) => {
      const effective = effectiveDeadline(row.due, row.neededBy);
      return { row, effective };
    });

  // Track tied effective deadlines so tieBreakNote stays strictly factual.
  const dateCounts = new Map<string, number>();
  for (const item of enriched) {
    dateCounts.set(item.effective.date, (dateCounts.get(item.effective.date) ?? 0) + 1);
  }

  enriched.sort(
    (a, b) =>
      compareAscii(a.effective.date, b.effective.date) ||
      compareAscii(a.row.stageSince, b.row.stageSince) ||
      compareAscii(a.row.reference, b.row.reference)
  );

  return enriched.slice(0, capacity).map(({ row, effective }, index) => {
    const reason = derivePriorityReason(row, effective, today);
    const similar = row.similar ? [...row.similar] : [];
    const warnings: PriorityWarningCode[] = [];
    if (row.missingHoldReason) warnings.push("MISSING_HOLD_REASON");
    if (similar.length > 0) warnings.push("POSSIBLE_DUPLICATE");
    if (effective.basis === "CUSTOMER_REQUEST") {
      warnings.push("CUSTOMER_DEADLINE_EARLIER");
    }
    const tied = (dateCounts.get(effective.date) ?? 0) > 1;
    const tieBreakNote = tied
      ? `In stage since ${formatShortUtcDate(row.stageSince)}`
      : null;

    return {
      rank: index + 1,
      reference: row.reference,
      customerName: row.customerName,
      service: row.service,
      stage: row.stage,
      stageSince: row.stageSince,
      dueDate: row.due,
      neededBy: row.neededBy,
      effectiveDeadline: effective.date,
      deadlineBasis: effective.basis,
      risk: row.risk,
      urgency: row.urgency,
      workingDaysOverdue: row.workingDaysOverdue,
      workingDaysRemaining: row.workingDaysRemaining,
      reasonCode: reason.code,
      priorityReason: reason.text,
      tieBreakNote,
      suggestedAction: deriveSuggestedAction(row),
      warnings,
      similar,
      missingHoldReason: row.missingHoldReason
    };
  });
}

// Rank globally, independent of list filters. Delegates to rankOpenOrders (single source of truth).
export function morningQueue(
  rows: DescribedOrder[],
  limit: number = DEFAULT_PRIORITY_CAPACITY,
  today: string = DEFAULT_TODAY
): string[] {
  return rankOpenOrders(rows, today, limit).map((item) => item.reference);
}

export function nextStage(stage: string): NormalStage | undefined {
  const index = (stages as readonly string[]).indexOf(stage);
  return index < 0 ? undefined : stages[index + 1];
}

export function canAdvance(order: Pick<Order, "stage">): boolean {
  return isActiveHoldFromStage(order.stage);
}

export function canHold(order: Pick<Order, "stage">): boolean {
  return isActiveHoldFromStage(order.stage);
}

export function canResume(order: Pick<Order, "stage" | "heldFrom">): boolean {
  return (
    order.stage === "ON_HOLD" &&
    typeof order.heldFrom === "string" &&
    isActiveHoldFromStage(order.heldFrom)
  );
}

export function getAllowedActions(
  order: Pick<Order, "stage" | "heldFrom">
): OrderAction[] {
  if (order.stage === "DELIVERED") return [];
  if (order.stage === "ON_HOLD") return canResume(order) ? ["resume"] : [];
  if (isActiveHoldFromStage(order.stage)) return ["advance", "hold"];
  return [];
}

export function cleanText(value: unknown, max: number): string {
  if (typeof value !== "string" || value.length > max) return "";
  return value.trim();
}

export function parseChange(input: unknown): ChangeRequest {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new RuleError("Enter a valid change.", "INVALID_INPUT");
  }
  const body = input as Record<string, unknown>;
  if (
    Object.keys(body).some(
      (key) => !["actor", "action", "version", "reason"].includes(key)
    )
  ) {
    throw new RuleError("Unexpected fields. Send an action only.", "INVALID_INPUT");
  }
  const actor = cleanText(body.actor, MAX_ACTOR_LENGTH);
  if (!actor) {
    throw new RuleError(
      `Enter your name (up to ${MAX_ACTOR_LENGTH} characters).`,
      "ACTOR_REQUIRED"
    );
  }
  if (hasDisallowedControlChar(actor)) {
    throw new RuleError(
      "Actor name cannot contain control characters.",
      "INVALID_INPUT"
    );
  }
  const version = body.version;
  if (version === undefined) {
    throw new RuleError("Order version required.", "VERSION_REQUIRED");
  }
  if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 0) {
    throw new RuleError("Invalid order version.", "INVALID_VERSION");
  }
  if (typeof body.action !== "string") {
    throw new RuleError("Unknown action.", "INVALID_ACTION");
  }
  const action = body.action.trim();
  if (!isOrderAction(action)) {
    throw new RuleError("Unknown action.", "INVALID_ACTION");
  }
  if (action === "hold") {
    if (typeof body.reason !== "string") {
      throw new RuleError("Enter a hold reason.", "HOLD_REASON_REQUIRED");
    }
    if (body.reason.length > MAX_HOLD_REASON_LENGTH) {
      throw new RuleError(
        `Hold reason must be ${MAX_HOLD_REASON_LENGTH} characters or fewer.`,
        "HOLD_REASON_TOO_LONG"
      );
    }
    const reason = body.reason.trim();
    if (!reason) {
      throw new RuleError(
        `Enter a hold reason (up to ${MAX_HOLD_REASON_LENGTH} characters).`,
        "HOLD_REASON_REQUIRED"
      );
    }
    if (hasDisallowedControlChar(reason, true)) {
      throw new RuleError(
        "Hold reason cannot contain control characters.",
        "INVALID_INPUT"
      );
    }
    return { actor, action, version, reason };
  }
  if (body.reason !== undefined) {
    throw new RuleError("Only holds take a reason.", "INVALID_INPUT");
  }
  return { actor, action, version };
}

// The client never gets to choose a destination stage.
export function transition(
  order: Pick<Order, "stage" | "heldFrom">,
  change: ChangeRequest
): TransitionResult {
  const { stage, heldFrom } = order;
  const { action, reason } = change;
  if (!isOrderAction(action)) {
    throw new RuleError("Unknown action.", "INVALID_ACTION");
  }
  if (stage === "DELIVERED") {
    throw new RuleError("Delivered orders are closed.", "ORDER_ALREADY_DELIVERED");
  }
  if (stage === "ON_HOLD") {
    if (action === "hold") {
      throw new RuleError("Order is already on hold.", "ORDER_ALREADY_ON_HOLD");
    }
    if (action !== "resume") {
      throw new RuleError(
        "Resume the order at its saved stage first.",
        "INVALID_TRANSITION"
      );
    }
    if (!heldFrom || !isActiveHoldFromStage(heldFrom)) {
      throw new RuleError(
        "Cannot resume: missing or invalid saved stage.",
        "INVALID_RESUME_STATE"
      );
    }
    return { stage: heldFrom, heldFrom: null, holdReason: null };
  }
  if (!isNormalStage(stage)) {
    throw new RuleError("Unknown stage.", "INVALID_STAGE");
  }
  const next = nextStage(stage);
  if (!next) {
    throw new RuleError("Unknown stage.", "INVALID_STAGE");
  }
  if (action === "resume") {
    throw new RuleError("Order is not on hold.", "ORDER_NOT_ON_HOLD");
  }
  if (action === "hold") {
    if (typeof reason !== "string" || !reason.trim()) {
      throw new RuleError("Enter a hold reason.", "HOLD_REASON_REQUIRED");
    }
    if (reason.length > MAX_HOLD_REASON_LENGTH) {
      throw new RuleError(
        `Hold reason must be ${MAX_HOLD_REASON_LENGTH} characters or fewer.`,
        "HOLD_REASON_TOO_LONG"
      );
    }
    return { stage: "ON_HOLD", heldFrom: stage, holdReason: reason.trim() };
  }
  return { stage: next, heldFrom: null, holdReason: null };
}

const wording: Record<OrderStage, [string, string]> = {
  RECEIVED: ["Order received", "We have your order. We’ll check your documents next."],
  DOCS_CHECKED: [
    "Documents checked",
    "We’ve checked your documents and are preparing your application."
  ],
  SUBMITTED: [
    "Application sent",
    "We’ve sent your application to the issuing office. We’re waiting for the document."
  ],
  ISSUED: [
    "Document ready",
    "Your document has been issued. We’re arranging delivery."
  ],
  DELIVERED: [
    "Delivered",
    "Your document has been delivered. Please contact our team if you haven’t received it."
  ],
  ON_HOLD: [
    "Temporarily paused",
    "We’ve paused your order. Please check your email or contact our team for the next step."
  ]
};

export function customerView(
  order: Pick<Order, "reference" | "service" | "stage">
): CustomerView {
  if (!isServiceCode(order.service)) {
    throw new RuleError(`Unknown service: ${order.service}`, "INVALID_SERVICE");
  }
  if (!isOrderStage(order.stage)) {
    throw new RuleError(`Unknown stage: ${order.stage}`, "INVALID_STAGE");
  }
  const [status, message] = wording[order.stage];
  return {
    reference: order.reference,
    service: serviceName[order.service],
    status,
    message
  };
}
