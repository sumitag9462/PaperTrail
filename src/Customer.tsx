import { useRef, useState, type FormEvent } from "react";
import {
  AlertTriangle,
  ArrowRight,
  FileCheck2,
  LockKeyhole,
  PauseCircle
} from "lucide-react";
import type { CustomerView, OrderStage } from "../shared/rules";
import { ApiClientError, Brand, ProgressSteps, lookupCustomerOrder } from "./ui";

const STATUS_TO_STEP_STAGE: Record<string, OrderStage> = {
  "Order received": "RECEIVED",
  "Documents checked": "DOCS_CHECKED",
  "Application sent": "SUBMITTED",
  "Document ready": "ISSUED",
  Delivered: "DELIVERED",
  "Temporarily paused": "ON_HOLD"
};

export function Customer() {
  const refInput = useRef<HTMLInputElement>(null);
  const activeLookup = useRef<AbortController | null>(null);
  const [reference, setReference] = useState("");
  const [email, setEmail] = useState("");
  const [result, setResult] = useState<CustomerView | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    activeLookup.current?.abort();
    const controller = new AbortController();
    activeLookup.current = controller;

    setBusy(true);
    setResult(null);
    setError("");
    try {
      const data = await lookupCustomerOrder(reference, email, controller.signal);
      if (controller.signal.aborted) return;
      setResult(data);
      setReference("");
      setEmail("");
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      if (err instanceof ApiClientError && err.status === 429) {
        const wait = err.retryAfterSeconds
          ? ` Please wait about ${err.retryAfterSeconds} seconds before trying again.`
          : " Please wait a moment before trying again.";
        setError("Too many lookup attempts." + wait);
      } else if (err instanceof ApiClientError && err.status === 404) {
        setError(
          "We couldn’t find an order matching those details. Please check your reference and email."
        );
      } else if (err instanceof ApiClientError && err.status >= 500) {
        setError("We couldn’t check your order right now. Please try again.");
      } else {
        setError(
          err instanceof Error
            ? err.message
            : "We couldn’t check your order right now. Please try again."
        );
      }
    } finally {
      if (activeLookup.current === controller) {
        setBusy(false);
        activeLookup.current = null;
      }
    }
  }

  function reset() {
    activeLookup.current?.abort();
    setResult(null);
    setError("");
    setReference("");
    setEmail("");
    setBusy(false);
    setTimeout(() => refInput.current?.focus(), 0);
  }

  const mappedStage = result ? STATUS_TO_STEP_STAGE[result.status] : undefined;
  const isPaused = mappedStage === "ON_HOLD";

  return (
    <main className="customer-page">
      <Brand />
      <section className="customer-card" aria-live="polite" aria-busy={busy}>
        {result ? (
          <>
            {isPaused ? (
              <PauseCircle
                size={34}
                color="#5E3FA0"
                aria-hidden="true"
                style={{ marginBottom: 10 }}
              />
            ) : (
              <FileCheck2
                size={34}
                color="#08766A"
                aria-hidden="true"
                style={{ marginBottom: 10 }}
              />
            )}
            <p className="customer-result-meta">
              {result.reference} · {result.service}
            </p>
            <h1>{result.status}</h1>
            <p className="lead">{result.message}</p>
            {isPaused ? (
              <div className="alert hold" style={{ marginBottom: 18 }}>
                <span>
                  Quote reference <strong>{result.reference}</strong> if you contact our
                  team about this review.
                </span>
              </div>
            ) : (
              mappedStage && (
                <div style={{ marginBottom: 18 }}>
                  <ProgressSteps currentStage={mappedStage} />
                </div>
              )
            )}
            <button type="button" className="btn-secondary" onClick={reset}>
              Track another order
            </button>
          </>
        ) : (
          <>
            <h1>Track your order</h1>
            <p className="lead">
              Enter the order reference and email address from your confirmation to
              check your progress.
            </p>
            <form onSubmit={onSubmit}>
              <label className="field">
                Order reference
                <input
                  ref={refInput}
                  required
                  autoComplete="off"
                  autoCorrect="off"
                  spellCheck={false}
                  maxLength={60}
                  placeholder="PT-1234"
                  disabled={busy}
                  value={reference}
                  onChange={(e) => setReference(e.target.value)}
                />
              </label>
              <label className="field">
                Email address
                <input
                  type="email"
                  required
                  autoComplete="email"
                  maxLength={254}
                  placeholder="you@example.com"
                  disabled={busy}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </label>
              {error && (
                <div className="alert danger" role="alert" style={{ marginBottom: 12 }}>
                  <AlertTriangle size={16} aria-hidden="true" />
                  <span>{error}</span>
                </div>
              )}
              <button type="submit" className="btn-primary" disabled={busy}>
                {busy ? "Checking your order…" : "Check order status"}
                {!busy && <ArrowRight size={16} aria-hidden="true" />}
              </button>
            </form>
          </>
        )}
      </section>
      <p className="customer-privacy-note">
        <LockKeyhole size={14} aria-hidden="true" />
        Only the status of a matching order is shown. Internal notes are kept private.
      </p>
    </main>
  );
}
