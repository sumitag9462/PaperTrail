import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  AlertCircle,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  CircleDot,
  Clock3,
  Columns3,
  Copy,
  Info,
  PauseCircle,
  RotateCw,
  Search,
  Sunrise,
  X
} from "lucide-react";
import {
  ALL_STAGES,
  MAX_SEARCH_LENGTH,
  SERVICES,
  SERVICE_CODES,
  getServiceName,
  getStageName,
  riskLabel,
  type DashboardSummaryResponse,
  type Desk,
  type OrderStage,
  type PriorityResponse,
  type RiskStatus,
  type Row,
  type ServiceCode
} from "../shared/rules";
import { Customer } from "./Customer";
import { Details } from "./Details";
import {
  Brand,
  ErrorBoundary,
  RiskBadge,
  StageBadge,
  date,
  fetchOrders,
  fetchPriorities,
  fetchSummary,
  urgencyDetail
} from "./ui";
import "./style.css";

type SortColumn = "due" | "reference" | "customerName" | "neededBy";
const PAGE_SIZE = 20;

function FocusRiskBadge({ risk, urgency }: { risk: RiskStatus; urgency: string }) {
  const Icon =
    risk === "LATE"
      ? AlertCircle
      : risk === "AT_RISK"
        ? Clock3
        : risk === "COMPLETED"
          ? CheckCircle2
          : CircleDot;
  return (
    <span className={"risk-badge " + risk}>
      <Icon size={13} strokeWidth={2.2} aria-hidden="true" />
      {urgency}
    </span>
  );
}

function Operations() {
  const [summary, setSummary] = useState<DashboardSummaryResponse | null>(null);
  const [desk, setDesk] = useState<Desk | null>(null);
  const [priorities, setPriorities] = useState<PriorityResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [ordersRefreshing, setOrdersRefreshing] = useState(false);
  const [prioritiesRefreshing, setPrioritiesRefreshing] = useState(false);
  const refreshing = ordersRefreshing || prioritiesRefreshing;
  const [error, setError] = useState("");
  const [priorityError, setPriorityError] = useState("");
  const [notice, setNotice] = useState("");

  const [focusMode, setFocusMode] = useState(false);
  const [stage, setStage] = useState<OrderStage | "">("");
  const [risk, setRisk] = useState<RiskStatus | "">("");
  const [service, setService] = useState<ServiceCode | "">("");
  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [sortBy, setSortBy] = useState<SortColumn>("due");
  const [sortOrder, setSortOrder] = useState<"asc" | "desc">("asc");
  const [page, setPage] = useState(1);
  const [selectedRef, setSelectedRef] = useState("");

  useEffect(() => {
    if (searchInput === debouncedSearch) return;
    const timer = setTimeout(() => {
      setDebouncedSearch(searchInput);
      setPage(1);
    }, 280);
    return () => clearTimeout(timer);
  }, [searchInput, debouncedSearch]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 4000);
    return () => clearTimeout(timer);
  }, [notice]);

  const ordersReqId = useRef(0);
  const prioritiesReqId = useRef(0);

  const loadOrders = useCallback(
    async (signal?: AbortSignal, showSpinner = false) => {
      const reqId = ++ordersReqId.current;
      if (showSpinner) setOrdersRefreshing(true);
      setError("");
      try {
        const [deskRes, summaryRes] = await Promise.all([
          fetchOrders(
            {
              stage,
              risk,
              service,
              search: debouncedSearch,
              sortBy,
              sortOrder,
              page,
              pageSize: PAGE_SIZE
            },
            signal
          ),
          fetchSummary(signal)
        ]);
        if (signal?.aborted || reqId !== ordersReqId.current) return;
        if (
          deskRes.meta &&
          deskRes.meta.totalPages > 0 &&
          deskRes.meta.page > deskRes.meta.totalPages
        ) {
          setPage(deskRes.meta.totalPages);
          return;
        }
        setDesk(deskRes);
        setSummary(summaryRes);
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (reqId !== ordersReqId.current) return;
        setError(
          err instanceof Error
            ? err.message
            : "Couldn’t load orders. Check the server and try again."
        );
      } finally {
        if (!signal?.aborted && reqId === ordersReqId.current) {
          setLoading(false);
          setOrdersRefreshing(false);
        }
      }
    },
    [stage, risk, service, debouncedSearch, sortBy, sortOrder, page]
  );

  const loadPriorities = useCallback(
    async (signal?: AbortSignal, showSpinner = false) => {
      const reqId = ++prioritiesReqId.current;
      if (showSpinner) setPrioritiesRefreshing(true);
      setPriorityError("");
      try {
        const res = await fetchPriorities(signal);
        if (signal?.aborted || reqId !== prioritiesReqId.current) return;
        setPriorities(res);
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (reqId !== prioritiesReqId.current) return;
        setPriorityError(
          err instanceof Error ? err.message : "Unable to load today’s recommendations."
        );
      } finally {
        if (!signal?.aborted && reqId === prioritiesReqId.current) {
          setPrioritiesRefreshing(false);
        }
      }
    },
    []
  );

  const refreshAll = useCallback(
    async (showSpinner = false) => {
      await Promise.all([
        loadOrders(undefined, showSpinner),
        loadPriorities(undefined, showSpinner)
      ]);
    },
    [loadOrders, loadPriorities]
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadOrders(controller.signal, desk !== null);
    return () => controller.abort();
  }, [loadOrders]);

  useEffect(() => {
    const controller = new AbortController();
    void loadPriorities(controller.signal, focusMode && priorities !== null);
    return () => controller.abort();
  }, [loadPriorities, focusMode]);

  function clearFilters() {
    setStage("");
    setRisk("");
    setService("");
    setSearchInput("");
    setDebouncedSearch("");
    setPage(1);
  }

  function applyMetricShortcut(target: "all" | RiskStatus | "ON_HOLD") {
    setFocusMode(false);
    setPage(1);
    if (target === "all") {
      setStage("");
      setRisk("");
    } else if (target === "ON_HOLD") {
      setRisk("");
      setStage(stage === "ON_HOLD" ? "" : "ON_HOLD");
    } else {
      setStage("");
      setRisk(risk === target ? "" : target);
    }
  }

  function toggleSort(column: SortColumn) {
    if (sortBy === column) {
      setSortOrder((prev) => (prev === "asc" ? "desc" : "asc"));
    } else {
      setSortBy(column);
      setSortOrder("asc");
    }
    setPage(1);
  }

  const orders: Row[] = desk?.orders ?? [];
  const focusItems = priorities?.data ?? [];
  const focusMeta = priorities?.meta;
  const hasFilters = Boolean(stage || risk || service || debouncedSearch.trim());
  const meta = desk?.meta;
  const startRow = meta && orders.length > 0 ? (meta.page - 1) * meta.pageSize + 1 : 0;
  const endRow = meta && orders.length > 0 ? startRow + orders.length - 1 : 0;

  return (
    <>
      <header className="app-header">
        <div className="shell top-bar">
          <Brand badge="Ops" />
          <nav className="top-nav" aria-label="Workspace">
            <span className="nav-active">
              <Columns3 size={16} aria-hidden="true" />
              Orders
            </span>
            <a className="nav-link" href="/track" target="_blank" rel="noreferrer">
              Customer portal
              <ArrowUpRight size={14} aria-hidden="true" />
            </a>
          </nav>
          {(summary || focusMeta) && (
            <div className="header-meta">
              <span className="date-chip" title="Simulated business date">
                <CalendarDays size={15} aria-hidden="true" />
                {date(summary?.businessDate ?? focusMeta?.businessDate, true)}
              </span>
            </div>
          )}
        </div>
      </header>

      <main className="shell">
        <section className="page-intro">
          <div>
            <h1>{focusMode ? "Today’s Focus" : "Order management"}</h1>
            <p>
              {focusMode
                ? "Start with the open orders that have the earliest service or customer deadlines."
                : "Review deadlines, resolve holds, and move document orders forward."}
            </p>
          </div>
          <button
            type="button"
            className={(focusMode ? "btn-secondary" : "btn-dark") + " mode-toggle"}
            onClick={() => setFocusMode((prev) => !prev)}
          >
            {focusMode ? (
              <>
                <Columns3 size={16} aria-hidden="true" />
                All orders
              </>
            ) : (
              <>
                <Sunrise size={16} aria-hidden="true" />
                Today’s Focus{" "}
                <span className="count-pill">
                  {focusMeta?.selectedOrders ?? desk?.queue.length ?? "—"}
                </span>
              </>
            )}
          </button>
        </section>

        {notice && (
          <div className="toast" role="status" aria-live="polite">
            <CheckCircle2 size={17} color="#6EE7B7" aria-hidden="true" />
            <span>{notice}</span>
          </div>
        )}

        {focusMode && focusMeta && (
          <section className="focus-summary" aria-label="Today’s Focus summary">
            <div className="focus-stat">
              <span>Open orders</span>
              <strong>{focusMeta.openOrders}</strong>
            </div>
            <div className="focus-stat">
              <span>Selected today</span>
              <strong>{focusMeta.selectedOrders}</strong>
            </div>
            <div className="focus-stat">
              <span>Remaining open</span>
              <strong>{focusMeta.remainingOrders}</strong>
            </div>
            <div className="focus-stat is-late">
              <span>Late in focus</span>
              <strong>{focusMeta.lateInSelection}</strong>
            </div>
          </section>
        )}

        {!focusMode && summary && (
          <section className="metrics-grid" aria-label="Filter by summary metric">
            <button
              type="button"
              className="metric-card"
              aria-pressed={!stage && !risk}
              onClick={() => applyMetricShortcut("all")}
            >
              <span className="metric-label">Total orders</span>
              <span className="metric-value">{summary.totalOrders}</span>
            </button>
            <button
              type="button"
              className="metric-card is-late"
              aria-pressed={risk === "LATE" && !stage}
              onClick={() => applyMetricShortcut("LATE")}
            >
              <span className="metric-label">
                <AlertCircle size={14} aria-hidden="true" />
                Late
              </span>
              <span className="metric-value">{summary.lateOrders}</span>
            </button>
            <button
              type="button"
              className="metric-card is-risk"
              aria-pressed={risk === "AT_RISK" && !stage}
              onClick={() => applyMetricShortcut("AT_RISK")}
            >
              <span className="metric-label">
                <Clock3 size={14} aria-hidden="true" />
                At risk
              </span>
              <span className="metric-value">{summary.atRiskOrders}</span>
            </button>
            <button
              type="button"
              className="metric-card is-track"
              aria-pressed={risk === "ON_TRACK" && !stage}
              onClick={() => applyMetricShortcut("ON_TRACK")}
            >
              <span className="metric-label">
                <CircleDot size={14} aria-hidden="true" />
                On track
              </span>
              <span className="metric-value">{summary.onTrackOrders}</span>
            </button>
            <button
              type="button"
              className="metric-card is-hold"
              aria-pressed={stage === "ON_HOLD" && !risk}
              onClick={() => applyMetricShortcut("ON_HOLD")}
            >
              <span className="metric-label">
                <PauseCircle size={14} aria-hidden="true" />
                On hold
              </span>
              <span className="metric-value">{summary.onHoldOrders}</span>
            </button>
            <button
              type="button"
              className="metric-card"
              aria-pressed={risk === "COMPLETED" && !stage}
              onClick={() => applyMetricShortcut("COMPLETED")}
            >
              <span className="metric-label">
                <CheckCircle2 size={14} aria-hidden="true" />
                Delivered
              </span>
              <span className="metric-value">{summary.deliveredOrders}</span>
            </button>
          </section>
        )}

        <section className="panel" aria-busy={loading || refreshing}>
          <div className="toolbar">
            {focusMode ? (
              <strong className="toolbar-title">
                <Sunrise size={17} color="#08766A" aria-hidden="true" />
                {focusMeta
                  ? `${focusMeta.selectedOrders} of ${focusMeta.openOrders} open orders recommended`
                  : "Recommended orders"}
              </strong>
            ) : (
              <>
                <div className="search-box">
                  <label htmlFor="order-search" className="sr-only">
                    Search orders
                  </label>
                  <Search size={16} aria-hidden="true" />
                  <input
                    id="order-search"
                    type="search"
                    maxLength={MAX_SEARCH_LENGTH}
                    placeholder="Search name or reference"
                    value={searchInput}
                    onChange={(e) => setSearchInput(e.target.value)}
                  />
                  {searchInput && (
                    <button
                      type="button"
                      className="clear-search"
                      aria-label="Clear search"
                      onClick={() => {
                        setSearchInput("");
                        setDebouncedSearch("");
                        setPage(1);
                      }}
                    >
                      <X size={14} aria-hidden="true" />
                    </button>
                  )}
                </div>

                <label className="select-box">
                  <span className="sr-only">Filter by stage</span>
                  <select
                    aria-label="Stage"
                    value={stage}
                    onChange={(e) => {
                      setStage(e.target.value as OrderStage | "");
                      setPage(1);
                    }}
                  >
                    <option value="">All stages</option>
                    {ALL_STAGES.map((s) => (
                      <option key={s} value={s}>
                        {getStageName(s)}
                      </option>
                    ))}
                  </select>
                  <ChevronDown size={15} aria-hidden="true" />
                </label>

                <label className="select-box">
                  <span className="sr-only">Filter by risk</span>
                  <select
                    aria-label="Risk"
                    value={risk}
                    onChange={(e) => {
                      setRisk(e.target.value as RiskStatus | "");
                      setPage(1);
                    }}
                  >
                    <option value="">All risks</option>
                    {(Object.keys(riskLabel) as RiskStatus[]).map((r) => (
                      <option key={r} value={r}>
                        {riskLabel[r]}
                      </option>
                    ))}
                  </select>
                  <ChevronDown size={15} aria-hidden="true" />
                </label>

                <label className="select-box">
                  <span className="sr-only">Filter by service</span>
                  <select
                    aria-label="Service"
                    value={service}
                    onChange={(e) => {
                      setService(e.target.value as ServiceCode | "");
                      setPage(1);
                    }}
                  >
                    <option value="">All services</option>
                    {SERVICE_CODES.map((code) => (
                      <option key={code} value={code}>
                        {SERVICES[code].label}
                      </option>
                    ))}
                  </select>
                  <ChevronDown size={15} aria-hidden="true" />
                </label>
              </>
            )}

            <button
              type="button"
              className="btn-icon"
              aria-label={focusMode ? "Refresh recommendations" : "Refresh orders"}
              disabled={refreshing}
              onClick={() => void refreshAll(true)}
            >
              <RotateCw size={16} aria-hidden="true" />
            </button>
          </div>

          {focusMode && (
            <details className="how-it-works">
              <summary>
                <Info size={14} aria-hidden="true" />
                How priorities work
                <ChevronDown
                  size={14}
                  className="disclosure-chevron"
                  aria-hidden="true"
                />
              </summary>
              <p>
                We prioritise up to 10 open orders by the earlier of each order’s
                service deadline and customer-needed date. When dates match, orders
                waiting longer in their current stage come first, with the order
                reference breaking final ties. Paused orders stay visible because they
                may need follow-up or investigation.
              </p>
            </details>
          )}

          {!focusMode && hasFilters && (
            <div className="active-chips" aria-label="Active filters">
              {stage && (
                <span className="chip">
                  Stage: {getStageName(stage)}
                  <button
                    type="button"
                    aria-label="Remove stage filter"
                    onClick={() => {
                      setStage("");
                      setPage(1);
                    }}
                  >
                    <X size={12} aria-hidden="true" />
                  </button>
                </span>
              )}
              {risk && (
                <span className="chip">
                  Risk: {riskLabel[risk]}
                  <button
                    type="button"
                    aria-label="Remove risk filter"
                    onClick={() => {
                      setRisk("");
                      setPage(1);
                    }}
                  >
                    <X size={12} aria-hidden="true" />
                  </button>
                </span>
              )}
              {service && (
                <span className="chip">
                  Service: {getServiceName(service)}
                  <button
                    type="button"
                    aria-label="Remove service filter"
                    onClick={() => {
                      setService("");
                      setPage(1);
                    }}
                  >
                    <X size={12} aria-hidden="true" />
                  </button>
                </span>
              )}
              {debouncedSearch.trim() && (
                <span className="chip">
                  Search: “{debouncedSearch.trim()}”
                  <button
                    type="button"
                    aria-label="Remove search filter"
                    onClick={() => {
                      setSearchInput("");
                      setDebouncedSearch("");
                      setPage(1);
                    }}
                  >
                    <X size={12} aria-hidden="true" />
                  </button>
                </span>
              )}
              <button type="button" className="text-link" onClick={clearFilters}>
                Clear all
              </button>
            </div>
          )}

          {focusMode ? (
            priorityError ? (
              <div className="error-panel" role="alert">
                <AlertTriangle size={26} color="#B4232C" aria-hidden="true" />
                <h2>Unable to load today’s recommendations</h2>
                <p>{priorityError}</p>
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => void loadPriorities(undefined, true)}
                >
                  Try again
                </button>
              </div>
            ) : !priorities ? (
              <div style={{ padding: 20, display: "grid", gap: 14 }} role="status">
                <span className="sr-only">Loading recommendations…</span>
                {Array.from({ length: 5 }, (_, i) => (
                  <div key={i} className="skeleton" style={{ height: 22 }} />
                ))}
              </div>
            ) : focusItems.length === 0 ? (
              <div className="empty-state">
                <CheckCircle2 size={28} color="#06664E" aria-hidden="true" />
                <h2>All caught up</h2>
                <p>There are no open orders requiring attention.</p>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => setFocusMode(false)}
                >
                  View all orders
                </button>
              </div>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Rank / Order</th>
                      <th>Customer</th>
                      <th>Stage &amp; status</th>
                      <th>Deciding date</th>
                      <th>Why it’s here</th>
                      <th>Suggested next step</th>
                    </tr>
                  </thead>
                  <tbody>
                    {focusItems.map((item) => (
                      <tr key={item.reference}>
                        <td className="col-ref">
                          <button
                            type="button"
                            className="ref-btn"
                            onClick={() => setSelectedRef(item.reference)}
                          >
                            <span className="rank-num">
                              <span className="sr-only">Rank </span>
                              {item.rank}
                            </span>{" "}
                            {item.reference}
                          </button>
                        </td>
                        <td className="col-customer customer-cell">
                          {item.customerName}
                          {item.similar.length > 0 && (
                            <span
                              className="inline-flag"
                              title={`Possible duplicate of ${item.similar.join(", ")}`}
                            >
                              <Copy
                                size={14}
                                aria-label={`Possible duplicate of ${item.similar.join(", ")}`}
                              />
                            </span>
                          )}
                          <span className="urgency-sub">
                            {getServiceName(item.service)}
                          </span>
                        </td>
                        <td className="col-stage">
                          <div className="focus-badges">
                            <StageBadge stage={item.stage} />
                            {item.missingHoldReason && (
                              <span
                                className="flag-icon"
                                style={{ marginLeft: 0 }}
                                title="Missing hold reason in imported record"
                              >
                                <AlertTriangle
                                  size={14}
                                  aria-label="Missing hold reason"
                                />
                              </span>
                            )}
                            <FocusRiskBadge risk={item.risk} urgency={item.urgency} />
                          </div>
                        </td>
                        <td className="col-due date-cell">
                          {date(item.effectiveDeadline)}
                          <small
                            className={
                              item.deadlineBasis === "CUSTOMER_REQUEST"
                                ? "need-urgent"
                                : undefined
                            }
                          >
                            {item.deadlineBasis === "CUSTOMER_REQUEST"
                              ? `Customer need (SLA ${date(item.dueDate)})`
                              : item.deadlineBasis === "BOTH"
                                ? "Service & customer date"
                                : "Service target"}
                          </small>
                        </td>
                        <td className="col-reason">
                          <span className="priority-reason">{item.priorityReason}</span>
                          {item.tieBreakNote && (
                            <span className="priority-note">{item.tieBreakNote}</span>
                          )}
                        </td>
                        <td className="col-action">
                          <span className="action-hint">{item.suggestedAction}</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          ) : error ? (
            <div className="error-panel" role="alert">
              <AlertTriangle size={26} color="#B4232C" aria-hidden="true" />
              <h2>Unable to load orders</h2>
              <p>{error}</p>
              <button
                type="button"
                className="btn-primary"
                onClick={() => void loadOrders(undefined, true)}
              >
                Try again
              </button>
            </div>
          ) : loading ? (
            <div style={{ padding: 20, display: "grid", gap: 14 }} role="status">
              <span className="sr-only">Loading orders…</span>
              {Array.from({ length: 6 }, (_, i) => (
                <div key={i} className="skeleton" style={{ height: 22 }} />
              ))}
            </div>
          ) : orders.length === 0 ? (
            <div className="empty-state">
              <Search size={26} color="#566B66" aria-hidden="true" />
              <h2>{hasFilters ? "No matching orders" : "No orders yet"}</h2>
              <p>
                {hasFilters
                  ? "Try a different search term or adjust your filters."
                  : "No orders are currently stored in the database."}
              </p>
              {hasFilters && (
                <button type="button" className="btn-secondary" onClick={clearFilters}>
                  Clear filters
                </button>
              )}
            </div>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th
                      aria-sort={
                        sortBy !== "reference"
                          ? undefined
                          : sortOrder === "asc"
                            ? "ascending"
                            : "descending"
                      }
                    >
                      <button type="button" onClick={() => toggleSort("reference")}>
                        Order{" "}
                        {sortBy === "reference" &&
                          (sortOrder === "asc" ? (
                            <ArrowUp size={13} aria-hidden="true" />
                          ) : (
                            <ArrowDown size={13} aria-hidden="true" />
                          ))}
                      </button>
                    </th>
                    <th
                      aria-sort={
                        sortBy !== "customerName"
                          ? undefined
                          : sortOrder === "asc"
                            ? "ascending"
                            : "descending"
                      }
                    >
                      <button type="button" onClick={() => toggleSort("customerName")}>
                        Customer{" "}
                        {sortBy === "customerName" &&
                          (sortOrder === "asc" ? (
                            <ArrowUp size={13} aria-hidden="true" />
                          ) : (
                            <ArrowDown size={13} aria-hidden="true" />
                          ))}
                      </button>
                    </th>
                    <th>Service</th>
                    <th>Stage</th>
                    <th
                      aria-sort={
                        sortBy !== "due"
                          ? undefined
                          : sortOrder === "asc"
                            ? "ascending"
                            : "descending"
                      }
                    >
                      <button type="button" onClick={() => toggleSort("due")}>
                        Service due{" "}
                        {sortBy === "due" &&
                          (sortOrder === "asc" ? (
                            <ArrowUp size={13} aria-hidden="true" />
                          ) : (
                            <ArrowDown size={13} aria-hidden="true" />
                          ))}
                      </button>
                    </th>
                    <th
                      aria-sort={
                        sortBy !== "neededBy"
                          ? undefined
                          : sortOrder === "asc"
                            ? "ascending"
                            : "descending"
                      }
                    >
                      <button type="button" onClick={() => toggleSort("neededBy")}>
                        Needed by{" "}
                        {sortBy === "neededBy" &&
                          (sortOrder === "asc" ? (
                            <ArrowUp size={13} aria-hidden="true" />
                          ) : (
                            <ArrowDown size={13} aria-hidden="true" />
                          ))}
                      </button>
                    </th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {orders.map((row) => (
                    <tr key={row.reference}>
                      <td className="col-ref">
                        <button
                          type="button"
                          className="ref-btn"
                          onClick={() => setSelectedRef(row.reference)}
                        >
                          {row.reference}
                        </button>
                      </td>
                      <td className="col-customer customer-cell">
                        {row.customerName}
                        {row.similar.length > 0 && (
                          <span
                            className="inline-flag"
                            title={`Possible duplicate of ${row.similar.join(", ")}`}
                          >
                            <Copy
                              size={14}
                              aria-label={`Possible duplicate of ${row.similar.join(", ")}`}
                            />
                          </span>
                        )}
                      </td>
                      <td className="col-service service-cell">
                        {getServiceName(row.service)}
                      </td>
                      <td className="col-stage">
                        <StageBadge stage={row.stage} />
                        {row.missingHoldReason && (
                          <span
                            className="flag-icon"
                            title="Missing hold reason in imported record"
                          >
                            <AlertTriangle size={14} aria-label="Missing hold reason" />
                          </span>
                        )}
                      </td>
                      <td className="col-due date-cell">{date(row.due)}</td>
                      <td className="col-need date-cell">
                        {row.neededBy ? (
                          <span className={row.usesNeed ? "need-urgent" : undefined}>
                            {date(row.neededBy)}
                            {row.usesNeed && <small>Before SLA</small>}
                          </span>
                        ) : (
                          <span className="muted-dash">—</span>
                        )}
                      </td>
                      <td className="col-risk">
                        <RiskBadge row={row} />
                        {urgencyDetail(row) && (
                          <span className="urgency-sub">{urgencyDetail(row)}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {!loading && !(focusMode ? priorityError : error) && (
            <footer className="panel-footer">
              <span>
                {focusMode
                  ? "Ranked dynamically from all open orders. Updates after each order change."
                  : meta
                    ? meta.total === 0 || orders.length === 0
                      ? "Showing 0 orders"
                      : `Showing ${startRow}–${endRow} of ${meta.total} order${meta.total === 1 ? "" : "s"}`
                    : ""}
              </span>
              {!focusMode && meta && meta.totalPages > 1 && (
                <nav className="pagination" aria-label="Pagination">
                  <button
                    type="button"
                    className="page-btn"
                    disabled={meta.page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                  >
                    Previous
                  </button>
                  <span>
                    Page {meta.page} of {meta.totalPages}
                  </span>
                  <button
                    type="button"
                    className="page-btn"
                    disabled={meta.page >= meta.totalPages}
                    onClick={() => setPage((p) => Math.min(meta.totalPages, p + 1))}
                  >
                    Next
                  </button>
                </nav>
              )}
            </footer>
          )}
        </section>
      </main>

      {selectedRef && (
        <Details
          key={selectedRef}
          reference={selectedRef}
          onClose={() => setSelectedRef("")}
          onRefreshList={() => refreshAll()}
          onSaved={async (message) => {
            await refreshAll();
            setSelectedRef("");
            setNotice(message);
          }}
        />
      )}
    </>
  );
}

function NotFound() {
  return (
    <main className="not-found-page">
      <Brand />
      <h1>Page not found</h1>
      <p>The page you requested does not exist.</p>
      <a className="btn-primary" href="/">
        Return to PaperTrail
      </a>
    </main>
  );
}

const pathname = location.pathname.replace(/\/$/, "") || "/";
const isTrack = pathname === "/track";
const isRoot = pathname === "/";

if (isTrack) document.title = "Track your order • PaperTrail";
else if (!isRoot) document.title = "Page not found • PaperTrail";

createRoot(document.getElementById("root")!).render(
  <ErrorBoundary>
    {isTrack ? <Customer /> : isRoot ? <Operations /> : <NotFound />}
  </ErrorBoundary>
);
