import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  History,
  Pause,
  Play,
  X
} from "lucide-react";
import {
  MAX_ACTOR_LENGTH,
  MAX_HOLD_REASON_LENGTH,
  getServiceName,
  getStageName,
  type HistoryEntry,
  type OrderAction,
  type OrderStage,
  type Row
} from "../shared/rules";
import {
  ApiClientError,
  ProgressSteps,
  RiskBadge,
  StageBadge,
  date,
  fetchOrderDetails,
  fetchOrderHistory,
  formatUtcTimestamp,
  readSessionActor,
  submitOrderChange,
  urgencyDetail,
  writeSessionActor
} from "./ui";

type Props = {
  reference: string;
  onClose: () => void;
  onRefreshList: () => Promise<void>;
  onSaved: (message: string) => Promise<void>;
};

const ACTION_BUTTON_LABEL: Record<string, string> = {
  DOCS_CHECKED: "Move to Documents checked",
  SUBMITTED: "Mark as Submitted",
  ISSUED: "Mark as Issued",
  DELIVERED: "Mark as Delivered"
};

export function Details({ reference, onClose, onRefreshList, onSaved }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const openerRef = useRef<HTMLElement | null>(
    document.activeElement instanceof HTMLElement ? document.activeElement : null
  );
  const [row, setRow] = useState<Row | null>(null);
  const [loadError, setLoadError] = useState("");
  const [history, setHistory] = useState<HistoryEntry[] | null>(null);
  const [historyError, setHistoryError] = useState(false);

  const [actor, setActor] = useState(readSessionActor);
  const [mode, setMode] = useState<"idle" | "hold" | "confirm-deliver" | "discard">(
    "idle"
  );
  const [reason, setReason] = useState("");
  const [pendingAction, setPendingAction] = useState<OrderAction | null>(null);
  const [actionError, setActionError] = useState("");
  const [conflictNotice, setConflictNotice] = useState("");

  const loadOrder = useCallback(
    async (signal?: AbortSignal): Promise<Row | null> => {
      setLoadError("");
      setHistoryError(false);
      try {
        const [detailRes, historyRes] = await Promise.all([
          fetchOrderDetails(reference, signal),
          fetchOrderHistory(reference, signal).catch(() => null)
        ]);
        if (signal?.aborted) return null;
        setRow(detailRes);
        if (historyRes === null) setHistoryError(true);
        else setHistory(historyRes);
        return detailRes;
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return null;
        setLoadError(
          error instanceof Error ? error.message : "Couldn’t load order details."
        );
        return null;
      }
    },
    [reference]
  );

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    const opener = openerRef.current;
    return () => {
      dialog?.close();
      if (opener?.isConnected) {
        opener.focus();
      } else {
        const heading = document.querySelector("main h1");
        if (heading instanceof HTMLElement) {
          heading.tabIndex = -1;
          heading.focus();
        }
      }
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setRow(null);
    setHistory(null);
    setActionError("");
    setConflictNotice("");
    setMode("idle");
    void loadOrder(controller.signal);
    return () => controller.abort();
  }, [loadOrder]);

  function requestClose() {
    if (pendingAction) return;
    if (mode === "discard") {
      setMode("hold");
      return;
    }
    const stillHoldable =
      !!row?.allowedActions.includes("hold") && row?.stage !== "DELIVERED";
    if (mode === "hold" && stillHoldable && reason.trim()) {
      setMode("discard");
      return;
    }
    onClose();
  }

  async function execute(action: OrderAction) {
    if (!row || pendingAction) return;
    const cleanActor = actor.trim();
    if (!cleanActor) {
      setActionError("Enter your name before updating this order.");
      return;
    }
    if (action === "hold" && !reason.trim()) {
      setActionError("Enter an internal hold reason before pausing this order.");
      return;
    }
    setPendingAction(action);
    setActionError("");
    setConflictNotice("");
    try {
      const result = await submitOrderChange(row.reference, {
        actor: cleanActor,
        action,
        version: row.version,
        ...(action === "hold" ? { reason: reason.trim() } : {})
      });
      writeSessionActor(cleanActor);
      const label =
        action === "hold"
          ? `${row.reference} placed on hold.`
          : action === "resume"
            ? `${row.reference} resumed at ${getStageName(result.stage)}.`
            : result.stage === "DELIVERED"
              ? `${row.reference} marked as delivered.`
              : `${row.reference} moved to ${getStageName(result.stage)}.`;
      await onSaved(label);
    } catch (error) {
      if (error instanceof ApiClientError && error.status === 409) {
        const [freshRow] = await Promise.all([loadOrder(), onRefreshList()]);
        setConflictNotice(
          freshRow
            ? "This order was updated by another operation. We’ve refreshed the details — please review the current state before continuing."
            : "This order was updated by another operation, and we couldn’t refresh the latest details automatically. Try again before continuing."
        );
        if (
          mode === "confirm-deliver" ||
          (mode === "hold" && freshRow && !freshRow.allowedActions.includes("hold"))
        ) {
          setMode("idle");
          if (mode === "hold") setReason("");
        }
      } else {
        setActionError(
          error instanceof Error ? error.message : "Couldn’t save your update."
        );
        if (
          error instanceof ApiClientError &&
          (error.status === 0 || error.status >= 500)
        ) {
          // Uncertain outcome: sync authoritative state before the next attempt.
          void Promise.all([loadOrder(), onRefreshList()]).catch(() => undefined);
        }
      }
    } finally {
      setPendingAction(null);
    }
  }

  const busy = pendingAction !== null;
  const canAdvance = !!row?.allowedActions.includes("advance") && !!row.nextStage;
  const canHold = !!row?.allowedActions.includes("hold");
  const canResume = !!row?.allowedActions.includes("resume") && !!row.heldFrom;
  const isDelivered = row?.stage === "DELIVERED";
  const isHeld = row?.stage === "ON_HOLD";
  const advanceLabel =
    row?.nextStage && ACTION_BUTTON_LABEL[row.nextStage]
      ? ACTION_BUTTON_LABEL[row.nextStage]
      : "Advance stage";

  const busyText =
    pendingAction === "hold"
      ? "Putting on hold…"
      : pendingAction === "resume"
        ? "Resuming…"
        : pendingAction === "advance" && row?.nextStage === "DELIVERED"
          ? "Marking as delivered…"
          : "Updating…";

  return (
    <dialog
      ref={dialogRef}
      className="drawer-dialog"
      aria-labelledby="drawer-order-title"
      onCancel={(e) => {
        e.preventDefault();
        requestClose();
      }}
      onClick={(e) => {
        if (e.target === dialogRef.current) requestClose();
      }}
    >
      <div className="drawer-body">
        <div className="drawer-head">
          <span className="drawer-ref">{reference}</span>
          <button
            type="button"
            className="btn-icon"
            aria-label="Close details"
            disabled={busy}
            onClick={requestClose}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        {!row && !loadError && (
          <div role="status" aria-live="polite" style={{ display: "grid", gap: 12 }}>
            <span className="sr-only">Loading order details…</span>
            <div className="skeleton" style={{ width: "60%", height: 24 }} />
            <div className="skeleton" style={{ width: "40%" }} />
            <div className="skeleton" style={{ height: 76 }} />
          </div>
        )}

        {loadError && !row && (
          <div className="alert danger" role="alert">
            <AlertTriangle size={18} aria-hidden="true" />
            <div>
              <strong>Unable to load order</strong>
              <p>{loadError}</p>
              <button
                type="button"
                className="text-link"
                onClick={() => void loadOrder()}
              >
                Try again
              </button>
            </div>
          </div>
        )}

        {row && (
          <>
            <div className="drawer-title">
              <h2 id="drawer-order-title">{row.customerName}</h2>
              <p>{getServiceName(row.service)}</p>
              <div className="badge-row">
                <StageBadge stage={row.stage} />
                <RiskBadge row={row} />
                {urgencyDetail(row) && (
                  <span style={{ fontSize: 12.5, color: "var(--text-2)" }}>
                    {urgencyDetail(row)}
                  </span>
                )}
              </div>
              <ProgressSteps
                currentStage={row.stage as OrderStage}
                pausedFrom={row.heldFrom}
              />
            </div>

            {loadError && (
              <div className="alert danger" role="alert">
                <AlertTriangle size={18} aria-hidden="true" />
                <div>
                  <strong>Couldn’t refresh order details</strong>
                  <p>{loadError}</p>
                  <button
                    type="button"
                    className="text-link"
                    onClick={() => void loadOrder()}
                  >
                    Try again
                  </button>
                </div>
              </div>
            )}

            {conflictNotice && (
              <div className="alert warning" role="alert">
                <AlertTriangle size={18} aria-hidden="true" />
                <div>
                  <strong>Order changed elsewhere</strong>
                  {conflictNotice}
                </div>
              </div>
            )}

            {isHeld && (
              <div className="alert hold" role="status">
                <Pause size={17} aria-hidden="true" />
                <div>
                  <strong>
                    Paused from {getStageName(row.heldFrom)} (since{" "}
                    {date(row.stageSince)})
                  </strong>
                  {row.holdReason
                    ? row.holdReason
                    : "No hold reason was recorded in the imported data. Verify the issue before resuming."}
                </div>
              </div>
            )}

            {row.usesNeed && row.neededBy && (
              <div className="alert warning">
                <AlertTriangle size={17} aria-hidden="true" />
                <div>
                  <strong>Customer deadline precedes service target</strong>
                  Needed by {date(row.neededBy)} (official service target:{" "}
                  {date(row.due)}).
                </div>
              </div>
            )}

            {row.similar.length > 0 && (
              <div className="alert warning">
                <Copy size={16} aria-hidden="true" />
                <div>
                  <strong>Possible duplicate order</strong>
                  Matches contact, service, and receipt date of {row.similar.join(", ")}
                  . Confirm both records before acting.
                </div>
              </div>
            )}

            <dl className="facts-grid">
              <div>
                <dt>Received</dt>
                <dd>{date(row.receivedOn)}</dd>
              </div>
              <div>
                <dt>Service due date</dt>
                <dd>{date(row.due)}</dd>
              </div>
              <div>
                <dt>In current stage since</dt>
                <dd>{date(row.stageSince)}</dd>
              </div>
              <div>
                <dt>Customer needed by</dt>
                <dd>{row.neededBy ? date(row.neededBy) : "Not specified"}</dd>
              </div>
            </dl>

            {!isDelivered && (
              <section className="section-block" aria-labelledby="update-heading">
                <h3 id="update-heading">Update order</h3>
                <label className="field">
                  Your name (recorded for audit)
                  <input
                    maxLength={MAX_ACTOR_LENGTH}
                    autoComplete="off"
                    value={actor}
                    disabled={busy}
                    placeholder="Enter your name"
                    onChange={(e) => {
                      setActor(e.target.value);
                      if (actionError) setActionError("");
                    }}
                  />
                </label>

                {mode === "discard" && (
                  <div
                    className="confirm-box"
                    role="alertdialog"
                    aria-label="Discard draft hold note"
                  >
                    <strong>Discard your unsaved hold reason?</strong>
                    <div className="action-row">
                      <button type="button" className="btn-danger" onClick={onClose}>
                        Discard and close
                      </button>
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => setMode("hold")}
                      >
                        Keep editing
                      </button>
                    </div>
                  </div>
                )}

                {mode === "hold" && canHold && (
                  <div>
                    <label className="field">
                      Internal hold reason
                      <textarea
                        rows={3}
                        maxLength={MAX_HOLD_REASON_LENGTH}
                        value={reason}
                        disabled={busy}
                        aria-describedby="hold-hint"
                        placeholder="Explain why processing needs to be paused."
                        onChange={(e) => {
                          setReason(e.target.value);
                          if (actionError) setActionError("");
                        }}
                      />
                      <span id="hold-hint" className="field-hint">
                        <span>Internal note — never shown on customer tracking.</span>
                        <span>
                          {reason.length}/{MAX_HOLD_REASON_LENGTH}
                        </span>
                      </span>
                    </label>
                    <div className="action-row">
                      <button
                        type="button"
                        className="btn-dark"
                        disabled={busy || !actor.trim() || !reason.trim()}
                        onClick={() => void execute("hold")}
                      >
                        <Check size={16} aria-hidden="true" />
                        {pendingAction === "hold" ? busyText : "Confirm hold"}
                      </button>
                      <button
                        type="button"
                        className="btn-secondary"
                        disabled={busy}
                        onClick={() => {
                          setMode("idle");
                          setReason("");
                          setActionError("");
                        }}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}

                {mode === "confirm-deliver" && canAdvance && (
                  <div
                    className="confirm-box"
                    role="alertdialog"
                    aria-label="Confirm delivery"
                  >
                    <strong>Mark {row.reference} as delivered?</strong>
                    <p>
                      This completes the order. Further stage changes will no longer be
                      available.
                    </p>
                    <div className="action-row">
                      <button
                        type="button"
                        className="btn-primary"
                        disabled={busy || !actor.trim()}
                        onClick={() => void execute("advance")}
                      >
                        <CheckCircle2 size={16} aria-hidden="true" />
                        {pendingAction === "advance" ? busyText : "Confirm delivery"}
                      </button>
                      <button
                        type="button"
                        className="btn-secondary"
                        disabled={busy}
                        onClick={() => setMode("idle")}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}

                {mode === "idle" && (
                  <div className="action-row">
                    {canAdvance && (
                      <button
                        type="button"
                        className="btn-primary"
                        disabled={busy || !actor.trim()}
                        onClick={() => {
                          if (row.nextStage === "DELIVERED") setMode("confirm-deliver");
                          else void execute("advance");
                        }}
                      >
                        {pendingAction === "advance" ? busyText : advanceLabel}
                        <ArrowRight size={15} aria-hidden="true" />
                      </button>
                    )}
                    {canHold && (
                      <button
                        type="button"
                        className="btn-secondary"
                        disabled={busy}
                        onClick={() => setMode("hold")}
                      >
                        <Pause size={15} aria-hidden="true" />
                        Put on hold
                      </button>
                    )}
                    {canResume && (
                      <button
                        type="button"
                        className="btn-primary"
                        disabled={busy || !actor.trim()}
                        onClick={() => void execute("resume")}
                      >
                        <Play size={15} aria-hidden="true" />
                        {pendingAction === "resume"
                          ? busyText
                          : `Resume at ${getStageName(row.heldFrom)}`}
                      </button>
                    )}
                  </div>
                )}

                {actionError && (
                  <div className="alert danger" role="alert" style={{ marginTop: 12 }}>
                    <AlertTriangle size={16} aria-hidden="true" />
                    <span>{actionError}</span>
                  </div>
                )}
              </section>
            )}

            <section className="section-block" aria-labelledby="history-heading">
              <h3 id="history-heading">
                <History size={16} aria-hidden="true" />
                Order history
              </h3>
              {historyError ? (
                <div className="alert warning" role="alert">
                  Couldn’t load order history. Close and reopen the order to retry.
                </div>
              ) : history === null ? (
                <p role="status" style={{ color: "var(--text-2)" }}>
                  Loading history…
                </p>
              ) : history.length === 0 ? (
                <p style={{ color: "var(--text-2)", fontSize: 13 }}>
                  No changes have been recorded since import.
                </p>
              ) : (
                <ol className="timeline">
                  {history.map((item) => {
                    const isHold = item.action === "hold";
                    const isDone = item.after === "DELIVERED";
                    const iconClass = isDone
                      ? "delivered"
                      : isHold
                        ? "hold"
                        : item.action === "advance"
                          ? "advance"
                          : "";
                    return (
                      <li key={item.id} className="timeline-item">
                        <span
                          className={"timeline-icon " + iconClass}
                          aria-hidden="true"
                        >
                          {isDone ? (
                            <CheckCircle2 size={14} />
                          ) : isHold ? (
                            <Pause size={13} />
                          ) : item.action === "resume" ? (
                            <Play size={13} />
                          ) : (
                            <ArrowRight size={13} />
                          )}
                        </span>
                        <div className="timeline-content">
                          <strong>
                            {getStageName(item.before)} → {getStageName(item.after)}
                          </strong>
                          {item.reason && <p>{item.reason}</p>}
                          <small>
                            {item.actor} · Work date {date(item.workDate)}
                          </small>
                          <small>{formatUtcTimestamp(item.at)}</small>
                        </div>
                      </li>
                    );
                  })}
                </ol>
              )}
            </section>
          </>
        )}
      </div>
    </dialog>
  );
}
