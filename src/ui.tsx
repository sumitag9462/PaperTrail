import { Component, type ReactNode } from "react";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  CircleDot,
  Clock3,
  PauseCircle
} from "lucide-react";
import {
  getStageName,
  stages,
  type CustomerView,
  type DashboardSummaryResponse,
  type Desk,
  type HistoryEntry,
  type OrderAction,
  type OrderStage,
  type PriorityResponse,
  type RiskStatus,
  type Row,
  type ServiceCode,
  type SortField
} from "../shared/rules";

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId?: string;
  readonly retryAfterSeconds?: number;

  constructor(
    message: string,
    status: number,
    code = "REQUEST_FAILED",
    requestId?: string,
    retryAfterSeconds?: number
  ) {
    super(message);
    this.name = "ApiClientError";
    this.status = status;
    this.code = code;
    this.requestId = requestId;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export async function api<T>(
  url: string,
  options: { method?: "GET" | "POST"; body?: unknown; signal?: AbortSignal } = {}
): Promise<T> {
  const method = options.method ?? (options.body === undefined ? "GET" : "POST");
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      signal: options.signal,
      ...(options.body === undefined
        ? {}
        : {
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(options.body)
          })
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new ApiClientError(
      "Unable to reach the server. Check that PaperTrail is running and try again.",
      0,
      "NETWORK_ERROR"
    );
  }

  if (res.status === 204) return undefined as T;

  const text = await res.text();
  let data: Record<string, unknown> | undefined;
  try {
    data = text ? (JSON.parse(text) as Record<string, unknown>) : undefined;
  } catch {
    data = undefined;
  }

  if (!res.ok) {
    const err = data?.error;
    const retryHeader = res.headers.get("retry-after");
    const retryAfterSeconds =
      retryHeader && /^\d+$/.test(retryHeader) ? Number(retryHeader) : undefined;
    if (err && typeof err === "object") {
      const e = err as { code?: unknown; message?: unknown; requestId?: unknown };
      throw new ApiClientError(
        typeof e.message === "string" ? e.message : "Couldn’t complete the request.",
        res.status,
        typeof e.code === "string" ? e.code : "REQUEST_FAILED",
        typeof e.requestId === "string" ? e.requestId : undefined,
        retryAfterSeconds
      );
    }
    throw new ApiClientError(
      typeof err === "string" ? err : "Couldn’t complete the request.",
      res.status,
      "REQUEST_FAILED",
      undefined,
      retryAfterSeconds
    );
  }
  if (res.ok && (data === undefined || data === null)) {
    throw new ApiClientError(
      "Unexpected response from the server. Please try again.",
      res.status,
      "INVALID_RESPONSE"
    );
  }
  return data as T;
}

export type OrderQueryParams = {
  stage?: OrderStage | "";
  risk?: RiskStatus | "";
  service?: ServiceCode | "";
  search?: string;
  sortBy?: SortField;
  sortOrder?: "asc" | "desc";
  page?: number;
  pageSize?: number;
};

export function fetchOrders(params: OrderQueryParams = {}, signal?: AbortSignal) {
  const qs = new URLSearchParams();
  if (params.stage) qs.set("stage", params.stage);
  if (params.risk) qs.set("risk", params.risk);
  if (params.service) qs.set("service", params.service);
  if (params.search?.trim()) qs.set("search", params.search.trim());
  if (params.sortBy) qs.set("sortBy", params.sortBy);
  if (params.sortOrder) qs.set("sortOrder", params.sortOrder);
  if (params.page) qs.set("page", String(params.page));
  if (params.pageSize) qs.set("pageSize", String(params.pageSize));
  const suffix = qs.toString() ? "?" + qs.toString() : "";
  return api<Desk>("/api/orders" + suffix, { signal });
}

export function fetchSummary(signal?: AbortSignal) {
  return api<DashboardSummaryResponse>("/api/dashboard/summary", { signal });
}

export function fetchPriorities(signal?: AbortSignal) {
  return api<PriorityResponse>("/api/orders/priorities", { signal });
}

export function fetchOrderDetails(reference: string, signal?: AbortSignal) {
  return api<Row>("/api/orders/" + encodeURIComponent(reference), { signal });
}

export function fetchOrderHistory(reference: string, signal?: AbortSignal) {
  return api<HistoryEntry[]>(
    "/api/orders/" + encodeURIComponent(reference) + "/history",
    { signal }
  );
}

export function submitOrderChange(
  reference: string,
  payload: { actor: string; action: OrderAction; version: number; reason?: string }
) {
  return api<{
    reference: string;
    stage: OrderStage;
    version: number;
    allowedActions: OrderAction[];
  }>("/api/orders/" + encodeURIComponent(reference) + "/changes", {
    method: "POST",
    body: payload
  });
}

export function lookupCustomerOrder(
  reference: string,
  email: string,
  signal?: AbortSignal
) {
  return api<CustomerView>("/api/status", {
    method: "POST",
    body: { reference: reference.trim(), email: email.trim() },
    signal
  });
}

export function readSessionActor(): string {
  try {
    return sessionStorage.getItem("papertrail.actor") ?? "";
  } catch {
    return "";
  }
}

export function writeSessionActor(actor: string) {
  try {
    if (actor) sessionStorage.setItem("papertrail.actor", actor);
    else sessionStorage.removeItem("papertrail.actor");
  } catch {
    // Ignore storage unavailability in restricted browser contexts.
  }
}

// Date-only ISO values always format in UTC so browser timezones never shift the day.
export function date(value: string | null | undefined, long = false): string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return "—";
  const parsed = new Date(value + "T00:00:00Z");
  if (Number.isNaN(parsed.getTime())) return "—";
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
    year: "numeric",
    ...(long ? { weekday: "long" } : {})
  }).format(parsed);
}

export function formatUtcTimestamp(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return "—";
  return (
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "UTC",
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit"
    }).format(parsed) + " UTC"
  );
}

// Displays backend-computed urgency without duplicating working-day math in React.
export function urgencyDetail(row: Row): string {
  if (row.risk === "COMPLETED") return "";
  if (row.workingDaysOverdue > 0) {
    return `${row.workingDaysOverdue} working day${row.workingDaysOverdue === 1 ? "" : "s"} overdue`;
  }
  if (row.risk === "LATE") return "Deadline passed";
  if (row.workingDaysRemaining === 0) return "Due today";
  if (row.workingDaysRemaining === 1) return "1 working day left";
  return `${row.workingDaysRemaining} working days left`;
}

export function Brand({ badge }: { badge?: string }) {
  return (
    <span className="brand">
      <svg viewBox="0 0 32 32" width="30" height="30" aria-hidden="true">
        <rect width="32" height="32" rx="8" fill="#08766A" />
        <path
          d="M9.5 7.5h9l4 4v13a1.5 1.5 0 0 1-1.5 1.5h-11.5A1.5 1.5 0 0 1 8 24.5v-15.5A1.5 1.5 0 0 1 9.5 7.5Z"
          fill="#ffffff"
        />
        <path d="M18.5 7.5v4h4" fill="#CBE7E3" />
        <path
          d="M12.2 17.8l2.5 2.5 5.1-5.6"
          stroke="#08766A"
          strokeWidth="2.3"
          fill="none"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      PaperTrail
      {badge && <small>{badge}</small>}
    </span>
  );
}

export function StageBadge({ stage }: { stage: string }) {
  return (
    <span className={"stage-badge " + stage}>
      <i aria-hidden="true" />
      {getStageName(stage)}
    </span>
  );
}

export function RiskBadge({ row }: { row: Row }) {
  const Icon =
    row.risk === "LATE"
      ? AlertCircle
      : row.risk === "AT_RISK"
        ? Clock3
        : row.risk === "COMPLETED"
          ? CheckCircle2
          : CircleDot;
  return (
    <span className={"risk-badge " + row.risk}>
      <Icon size={13} strokeWidth={2.2} aria-hidden="true" />
      {row.urgency}
    </span>
  );
}

export function ProgressSteps({
  currentStage,
  pausedFrom
}: {
  currentStage: OrderStage;
  pausedFrom?: string | null;
}) {
  const isPaused = currentStage === "ON_HOLD";
  const activeStage = isPaused ? pausedFrom : currentStage;
  const activeIndex = activeStage
    ? (stages as readonly string[]).indexOf(activeStage)
    : -1;

  return (
    <ol className="progress-steps" aria-label="Order progress">
      {stages.map((stage, index) => {
        const isDone =
          currentStage === "DELIVERED" || (!isPaused && activeIndex > index);
        const isCurrent = !isPaused && activeIndex === index && stage !== "DELIVERED";
        const isStepPaused = isPaused && activeIndex === index;
        const cls = isDone
          ? "done"
          : isStepPaused
            ? "paused"
            : isCurrent
              ? "current"
              : "";
        return (
          <li
            key={stage}
            className={"progress-step " + cls}
            aria-current={isCurrent || isStepPaused ? "step" : undefined}
          >
            <span className="progress-dot" aria-hidden="true">
              {isDone ? (
                <Check size={12} strokeWidth={2.8} />
              ) : isStepPaused ? (
                <PauseCircle size={13} strokeWidth={2.2} />
              ) : (
                index + 1
              )}
            </span>
            <span>{getStageName(stage)}</span>
          </li>
        );
      })}
    </ol>
  );
}

export class ErrorBoundary extends Component<
  { children: ReactNode },
  { hasError: boolean }
> {
  state = { hasError: false };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  render() {
    if (this.state.hasError) {
      return (
        <main className="not-found-page">
          <Brand />
          <h1>Something went wrong</h1>
          <p>Please reload the page to continue.</p>
          <button className="btn-primary" onClick={() => location.reload()}>
            Reload page
          </button>
        </main>
      );
    }
    return this.props.children;
  }
}
