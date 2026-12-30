import type { PrismaClient } from "@prisma/client";
import {
  ALL_STAGES,
  DEFAULT_PRIORITY_CAPACITY,
  DEFAULT_TODAY,
  RuleError,
  cleanText,
  customerView,
  describe,
  getAllowedActions,
  morningQueue,
  normalizeEmail,
  normalizeReference,
  parseBusinessDate,
  parseChange,
  rankOpenOrders,
  transition,
  type CustomerView,
  type DashboardSummary,
  type DashboardSummaryResponse,
  type Desk,
  type HistoryEntry,
  type Order,
  type OrderAction,
  type OrderListMeta,
  type PriorityResponse,
  type RiskStatus,
  type Row,
  type ServiceCode,
  type OrderStage
} from "../shared/rules";

export class MissingOrder extends Error {
  readonly code = "ORDER_NOT_FOUND";
  constructor(message = "Order not found.") {
    super(message);
    this.name = "MissingOrder";
  }
}

export class Conflict extends Error {
  readonly code = "VERSION_CONFLICT";
  constructor(message = "Order was modified by another request.") {
    super(message);
    this.name = "Conflict";
  }
}

export class DatabaseBusyError extends Error {
  readonly code = "DATABASE_BUSY";
  constructor(message = "Database is temporarily busy. Please retry.") {
    super(message);
    this.name = "DatabaseBusyError";
  }
}

export type OrderMutationResult = {
  reference: string;
  stage: OrderStage;
  version: number;
  allowedActions: OrderAction[];
};

export type SortField =
  | "reference"
  | "customerName"
  | "receivedOn"
  | "due"
  | "stageSince"
  | "neededBy"
  | "priorityDate";

export type OrderFilterOptions = {
  stage?: OrderStage;
  risk?: RiskStatus;
  service?: ServiceCode;
  openOnly?: boolean;
  search?: string;
  sortBy?: SortField;
  sortOrder?: "asc" | "desc";
  page?: number;
  pageSize?: number;
};

function isSqliteBusyError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = "code" in error ? String((error as { code: unknown }).code) : "";
  const message =
    "message" in error ? String((error as { message: unknown }).message) : "";
  if (code === "P2034" || code === "P1008") return true;
  // Narrow P2028 so only transaction-start/timeout contention maps to 503,
  // avoiding masking unrelated transaction API misuse (e.g. closed tx reuse).
  if (
    code === "P2028" &&
    /unable to start a transaction|timed out|expired|timeout/i.test(message)
  ) {
    return true;
  }
  return /SQLITE_BUSY|database is locked|write conflict/i.test(message);
}

// SQLite allows one writer at a time. Serializing in-process mutations per PrismaClient
// avoids DEFERRED read-to-write lock upgrade deadlocks under concurrent bursts while
// keeping multi-process OCC (`version` predicate + busy_timeout) fully enforced.
const writeQueues = new WeakMap<PrismaClient, Promise<void>>();

async function withSerializedWrite<T>(
  db: PrismaClient,
  task: () => Promise<T>
): Promise<T> {
  const prev = writeQueues.get(db) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = prev.then(() => current);
  writeQueues.set(db, tail);
  await prev;
  try {
    return await task();
  } finally {
    release();
    if (writeQueues.get(db) === tail) {
      writeQueues.delete(db);
    }
  }
}

function normalizeLookupReference(reference: string): string {
  const normalized = normalizeReference(reference);
  if (!normalized) {
    throw new RuleError("Order reference is required.", "INVALID_REFERENCE");
  }
  return normalized;
}

type StoredOrder = Order & { email: string };

function groupSimilar(all: StoredOrder[]): Map<string, string[]> {
  const groups = new Map<string, string[]>();
  const keyOf = (o: StoredOrder) => JSON.stringify([o.email, o.service, o.receivedOn]);
  for (const order of all) {
    const key = keyOf(order);
    const group = groups.get(key) ?? [];
    group.push(order.reference);
    groups.set(key, group);
  }
  return groups;
}

function toStaffRow(
  row: StoredOrder,
  groups: Map<string, string[]>,
  today: string
): Row {
  const { email, ...order } = row;
  const key = JSON.stringify([email, row.service, row.receivedOn]);
  const similar = (groups.get(key) ?? []).filter((ref) => ref !== order.reference);
  return { ...describe(order, today), similar };
}

export async function desk(
  db: PrismaClient,
  today: string = DEFAULT_TODAY
): Promise<Desk> {
  parseBusinessDate(today, "INVALID_BUSINESS_DATE");
  const all = await db.order.findMany({ orderBy: { reference: "asc" } });
  const groups = groupSimilar(all);
  const orders = all.map((row) => toStaffRow(row, groups, today));
  return {
    orders,
    today,
    queue: morningQueue(orders, DEFAULT_PRIORITY_CAPACITY, today)
  };
}

export async function findOrderByReference(
  db: PrismaClient,
  reference: string
): Promise<Order | null> {
  const ref = normalizeLookupReference(reference);
  const row = await db.order.findUnique({
    where: { reference: ref },
    select: {
      reference: true,
      customerName: true,
      service: true,
      receivedOn: true,
      stage: true,
      stageSince: true,
      neededBy: true,
      heldFrom: true,
      holdReason: true,
      version: true
    }
  });
  return row;
}

export async function getOrderDetails(
  db: PrismaClient,
  reference: string,
  today: string = DEFAULT_TODAY
): Promise<Row | null> {
  parseBusinessDate(today, "INVALID_BUSINESS_DATE");
  const ref = normalizeLookupReference(reference);
  const target = await db.order.findUnique({ where: { reference: ref } });
  if (!target) return null;
  const peers = await db.order.findMany({
    where: {
      email: target.email,
      service: target.service,
      receivedOn: target.receivedOn,
      NOT: { reference: target.reference }
    },
    select: { reference: true },
    orderBy: { reference: "asc" }
  });
  const { email: _email, ...order } = target;
  return {
    ...describe(order, today),
    similar: peers.map((peer) => peer.reference)
  };
}

function compareOrderRows(a: Row, b: Row, sortBy: SortField, dir: 1 | -1): number {
  if (sortBy === "neededBy") {
    // Always place orders without a customer-requested deadline at the end.
    if (a.neededBy === null && b.neededBy === null) {
      return a.reference.localeCompare(b.reference);
    }
    if (a.neededBy === null) return 1;
    if (b.neededBy === null) return -1;
    return (
      dir *
      (a.neededBy.localeCompare(b.neededBy) || a.reference.localeCompare(b.reference))
    );
  }
  return (
    dir * (a[sortBy].localeCompare(b[sortBy]) || a.reference.localeCompare(b.reference))
  );
}

function applyOrderFilters(
  orders: Row[],
  filters: OrderFilterOptions
): { totalMatching: number; items: Row[]; meta?: OrderListMeta } {
  const needle = (filters.search ?? "").trim().toLowerCase();
  const filtered = orders.filter((row) => {
    if (filters.openOnly && row.stage === "DELIVERED") return false;
    if (filters.stage && row.stage !== filters.stage) return false;
    if (filters.risk && row.risk !== filters.risk) return false;
    if (filters.service && row.service !== filters.service) return false;
    if (needle) {
      // Search reference and customer name only (never expose email via search).
      const haystack = [row.reference, row.customerName];
      if (!haystack.some((value) => value.toLowerCase().includes(needle))) {
        return false;
      }
    }
    return true;
  });

  const sortBy = filters.sortBy ?? "due";
  const dir: 1 | -1 = filters.sortOrder === "desc" ? -1 : 1;
  filtered.sort((a, b) => compareOrderRows(a, b, sortBy, dir));

  const totalMatching = filtered.length;
  if (filters.page !== undefined || filters.pageSize !== undefined) {
    const pageSize = Math.min(Math.max(1, Math.trunc(filters.pageSize ?? 20)), 100);
    const page = Math.max(1, Math.trunc(filters.page ?? 1));
    const start = (page - 1) * pageSize;
    return {
      totalMatching,
      items: filtered.slice(start, start + pageSize),
      meta: {
        total: totalMatching,
        page,
        pageSize,
        totalPages: totalMatching === 0 ? 0 : Math.ceil(totalMatching / pageSize),
        businessDate: ""
      }
    };
  }
  return { totalMatching, items: filtered };
}

// Single DB query powering GET /api/orders while keeping queue globally computed.
export async function listDesk(
  db: PrismaClient,
  filters: OrderFilterOptions = {},
  today: string = DEFAULT_TODAY
): Promise<Desk> {
  const base = await desk(db, today);
  const { totalMatching, items, meta } = applyOrderFilters(base.orders, filters);
  const pageSize = meta?.pageSize ?? Math.max(1, totalMatching);
  const page = meta?.page ?? 1;
  return {
    today: base.today,
    orders: items,
    queue: base.queue,
    meta: {
      total: totalMatching,
      page,
      pageSize,
      totalPages: totalMatching === 0 ? 0 : Math.ceil(totalMatching / pageSize),
      businessDate: base.today
    }
  };
}

export async function listOrders(
  db: PrismaClient,
  filters: OrderFilterOptions = {},
  today: string = DEFAULT_TODAY
): Promise<{ totalMatching: number; items: Row[] }> {
  const { orders } = await desk(db, today);
  const { totalMatching, items } = applyOrderFilters(orders, filters);
  return { totalMatching, items };
}

export async function getOpenOrders(
  db: PrismaClient,
  today: string = DEFAULT_TODAY
): Promise<Row[]> {
  const { items } = await listOrders(db, { openOnly: true }, today);
  return items;
}

export async function getPriorityCandidates(
  db: PrismaClient,
  today: string = DEFAULT_TODAY
): Promise<Row[]> {
  // Always returns all open orders globally, never limited by table filters or pagination.
  return getOpenOrders(db, today);
}

// Read-only global priority recommendations (never mutates orders or history).
export async function getPriorities(
  db: PrismaClient,
  today: string = DEFAULT_TODAY,
  capacity: number = DEFAULT_PRIORITY_CAPACITY
): Promise<PriorityResponse> {
  const { orders } = await desk(db, today);
  const openOrders = orders.filter((row) => row.stage !== "DELIVERED");
  const data = rankOpenOrders(openOrders, today, capacity);
  const lateInSelection = data.filter((item) => item.risk === "LATE").length;
  return {
    data,
    meta: {
      businessDate: today,
      capacity,
      openOrders: openOrders.length,
      selectedOrders: data.length,
      remainingOrders: Math.max(0, openOrders.length - data.length),
      lateInSelection
    }
  };
}

export async function getDashboardSummary(
  db: PrismaClient,
  today: string = DEFAULT_TODAY
): Promise<DashboardSummary> {
  const { orders } = await desk(db, today);
  const summary: DashboardSummary = {
    total: orders.length,
    open: 0,
    late: 0,
    atRisk: 0,
    onTrack: 0,
    completed: 0,
    onHold: 0
  };
  for (const row of orders) {
    if (row.stage === "DELIVERED") {
      summary.completed++;
    } else {
      summary.open++;
    }
    if (row.stage === "ON_HOLD") summary.onHold++;
    if (row.risk === "LATE") summary.late++;
    else if (row.risk === "AT_RISK") summary.atRisk++;
    else if (row.risk === "ON_TRACK") summary.onTrack++;
  }
  return summary;
}

export async function getDashboardSummaryResponse(
  db: PrismaClient,
  today: string = DEFAULT_TODAY
): Promise<DashboardSummaryResponse> {
  const { orders } = await desk(db, today);
  const byStage = Object.fromEntries(ALL_STAGES.map((stage) => [stage, 0])) as Record<
    OrderStage,
    number
  >;
  let lateOrders = 0;
  let atRiskOrders = 0;
  let onTrackOrders = 0;
  let deliveredOrders = 0;
  let onHoldOrders = 0;
  for (const row of orders) {
    if (row.stage in byStage) {
      byStage[row.stage as OrderStage]++;
    }
    if (row.stage === "ON_HOLD") onHoldOrders++;
    if (row.risk === "LATE") lateOrders++;
    else if (row.risk === "AT_RISK") atRiskOrders++;
    else if (row.risk === "ON_TRACK") onTrackOrders++;
    else if (row.risk === "COMPLETED") deliveredOrders++;
  }
  return {
    businessDate: today,
    totalOrders: orders.length,
    openOrders: orders.length - deliveredOrders,
    lateOrders,
    atRiskOrders,
    onTrackOrders,
    deliveredOrders,
    onHoldOrders,
    byStage
  };
}

export async function getOrderHistory(
  db: PrismaClient,
  reference: string
): Promise<HistoryEntry[]> {
  const ref = normalizeLookupReference(reference);
  const order = await db.order.findUnique({
    where: { reference: ref },
    select: {
      history: {
        orderBy: { id: "desc" },
        select: {
          id: true,
          action: true,
          before: true,
          after: true,
          actor: true,
          at: true,
          reason: true,
          workDate: true,
          orderVersion: true
        }
      }
    }
  });
  if (!order) throw new MissingOrder();
  return order.history.map((entry) => ({
    ...entry,
    at: entry.at.toISOString()
  }));
}

// Explicit SQL column allowlist: never reads PII, holdReason, actor, version, or history.
export async function findCustomerOrder(
  db: PrismaClient,
  rawReference: unknown,
  rawEmail: unknown
): Promise<CustomerView | null> {
  const reference = normalizeReference(cleanText(rawReference, 60));
  const email = normalizeEmail(cleanText(rawEmail, 254));
  if (!reference || !email) return null;
  const order = await db.order.findFirst({
    where: { reference, email },
    select: { reference: true, service: true, stage: true }
  });
  if (!order) return null;
  return customerView(order);
}

export async function executeOrderAction(
  db: PrismaClient,
  reference: string,
  body: unknown,
  today: string = DEFAULT_TODAY
): Promise<OrderMutationResult> {
  const ref = normalizeLookupReference(reference);
  const change = parseChange(body);
  parseBusinessDate(today, "INVALID_BUSINESS_DATE");

  try {
    // Serialize in-process SQLite writes and enforce OCC `version` inside one transaction.
    // A stale tab must never advance twice, even after a hold/resume round trip.
    return await withSerializedWrite(db, () =>
      db.$transaction(async (tx) => {
        const order = await tx.order.findUnique({ where: { reference: ref } });
        if (!order) throw new MissingOrder();
        if (order.version !== change.version) throw new Conflict();
        const patch = transition(order, change);
        const nextVersion = order.version + 1;
        const result = await tx.order.updateMany({
          where: { reference: ref, version: change.version },
          data: { ...patch, stageSince: today, version: { increment: 1 } }
        });
        if (result.count !== 1) throw new Conflict();
        await tx.change.create({
          data: {
            reference: ref,
            action: change.action,
            actor: change.actor,
            before: order.stage,
            after: patch.stage,
            reason: patch.holdReason,
            orderVersion: nextVersion,
            workDate: today
          }
        });
        return {
          reference: ref,
          stage: patch.stage,
          version: nextVersion,
          allowedActions: getAllowedActions({
            stage: patch.stage,
            heldFrom: patch.heldFrom
          })
        };
      })
    );
  } catch (error) {
    if (
      error instanceof MissingOrder ||
      error instanceof Conflict ||
      error instanceof RuleError
    ) {
      throw error;
    }
    if (isSqliteBusyError(error)) {
      throw new DatabaseBusyError();
    }
    throw error;
  }
}

export const changeOrder = executeOrderAction;

export async function advanceOrder(
  db: PrismaClient,
  reference: string,
  actor: string,
  expectedVersion: number,
  today: string = DEFAULT_TODAY
): Promise<OrderMutationResult> {
  return executeOrderAction(
    db,
    reference,
    { action: "advance", actor, version: expectedVersion },
    today
  );
}

export async function holdOrder(
  db: PrismaClient,
  reference: string,
  actor: string,
  expectedVersion: number,
  reason: string,
  today: string = DEFAULT_TODAY
): Promise<OrderMutationResult> {
  return executeOrderAction(
    db,
    reference,
    { action: "hold", actor, version: expectedVersion, reason },
    today
  );
}

export async function resumeOrder(
  db: PrismaClient,
  reference: string,
  actor: string,
  expectedVersion: number,
  today: string = DEFAULT_TODAY
): Promise<OrderMutationResult> {
  return executeOrderAction(
    db,
    reference,
    { action: "resume", actor, version: expectedVersion },
    today
  );
}
