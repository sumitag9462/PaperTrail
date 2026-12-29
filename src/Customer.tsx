import React from "react";
import { useState, type FormEvent } from "react";
import { ArrowRight, FileCheck2, LockKeyhole } from "lucide-react";
import type { CustomerView } from "../shared/rules";
import { api, Brand } from "./ui";

export function Customer() {
  const [reference, setReference] = useState("");
  const [email, setEmail] = useState("");
  const [result, setResult] = useState<CustomerView>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function find(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setResult(undefined);
    setError("");
    try {
      const data = await api<CustomerView>("/api/status", { reference, email });
      setResult(data);
      setEmail("");
      setReference("");
    } catch (e) { setError(e instanceof Error ? e.message : "Couldn’t look up this order."); }
    finally { setBusy(false); }
  }
  return <main className="customer">
    <Brand/>
    <section className="panel" aria-live="polite">
      {result ? <>
        <FileCheck2 size={32} color="#168168"/>
        <p>{result.reference} · {result.service}</p>
        <h1>{result.status}</h1><p>{result.message}</p>
        <button className="outline" onClick={() => setResult(undefined)}>Track another order</button>
      </> : <>
        <h1>Track your order</h1>
        <p>Use the reference from your confirmation and the email you ordered with.</p>
        <form onSubmit={find}>
          <label>Order reference<input required autoComplete="off" maxLength={60} placeholder="PT-1234" disabled={busy} value={reference} onChange={e => setReference(e.target.value)}/></label>
          <label>Email address<input type="email" required autoComplete="email" maxLength={254} placeholder="you@example.com" disabled={busy} value={email} onChange={e => setEmail(e.target.value)}/></label>
          {error && <p role="alert" className="warning">{error}</p>}
          <button className="dark" disabled={busy}>{busy ? "Looking up…" : "Check status"}<ArrowRight size={16}/></button>
        </form>
      </>}
    </section>
    <small><LockKeyhole size={13}/>Only the status of a matching order is shown.</small>
  </main>;
}
