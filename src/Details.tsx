import React from "react";
import { useEffect, useRef, useState } from "react";
import { ArrowRight, Check, History, Pause, Play, X } from "lucide-react";
import { nextStage, serviceName, stageName, type HistoryEntry, type Row } from "../shared/rules";
import { api, date, Stage, Urgency } from "./ui";

type Props = {
  row: Row; onClose: () => void; refresh: () => Promise<void>;
  onSaved: (message: string) => Promise<void>
};

export function Details({ row, onClose, onSaved, refresh }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [history, setHistory] = useState<HistoryEntry[]>();
  const [historyError, setHistoryError] = useState(false);
  const [actor, setActor] = useState(() => sessionStorage.getItem("papertrail.actor") || "");
  const [holding, setHolding] = useState(false);
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const next = nextStage(row.stage);
  const held = row.stage === "ON_HOLD";
  const url = "/api/orders/" + encodeURIComponent(row.reference);

  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    let current = true;
    setHistoryError(false);
    api<HistoryEntry[]>(url + "/history")
      .then(data => { if (current) setHistory(data); })
      .catch(() => { if (current) setHistoryError(true); });
    return () => { current = false; };
  }, [url, row.version]);

  async function save(action: string) {
    setSaving(true);
    setError("");
    try {
      const result = await api<{ stage: string }>(url + "/changes", {
        action, actor: actor.trim(), version: row.version,
        ...(action === "hold" ? { reason: reason.trim() } : {})
      });
      sessionStorage.setItem("papertrail.actor", actor.trim());
      await onSaved(row.reference + " moved to " + stageName[result.stage] + ".");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn’t save. Check the latest stage.");
      setHolding(false);
      await refresh();
    } finally { setSaving(false); }
  }

  return <dialog ref={dialog} aria-labelledby="order-title" onCancel={e => { e.preventDefault(); if (!saving) onClose(); }}
    onClick={e => { if (e.target === dialog.current && !saving) onClose(); }}>
    <div className="drawer">
      <div className="drawerTitle"><span>{row.reference}</span>
        <button className="icon" aria-label="Close details" onClick={onClose} disabled={saving}><X size={18}/></button>
      </div>
      <h2 id="order-title">{row.customerName}</h2>
      <p>{serviceName[row.service]}</p>
      <div className="line"><Stage stage={row.stage}/><Urgency row={row}/></div>
      <dl>
        <div><dt>Received</dt><dd>{date(row.receivedOn)}</dd></div>
        <div><dt>Due date</dt><dd>{date(row.due)}</dd></div>
        <div><dt>In this stage since</dt><dd>{date(row.stageSince)}</dd></div>
        <div><dt>Customer needs it by</dt><dd>{row.neededBy ? date(row.neededBy) : "Not specified"}</dd></div>
      </dl>
      {held && <p className="warning"><strong>Paused at {stageName[row.heldFrom!]}</strong>
        {row.holdReason || "No reason in the original record. Verify the hold before resuming."}</p>}
      {row.similar.length > 0 && <p className="warning">Same contact, service and receipt date as {row.similar.join(", ")}. Check both records before acting.</p>}
      {row.stage !== "DELIVERED" && <section className="edit">
        <h3>Update order</h3>
        <label>Your name<input maxLength={80} autoComplete="off" value={actor} placeholder="Name for the history" onChange={e => setActor(e.target.value)}/></label>
        {holding && <label>Hold reason<textarea rows={3} maxLength={500} value={reason} onChange={e => setReason(e.target.value)} placeholder="What needs to be resolved?"/></label>}
        <div className="line">
          {holding ? <>
            <button className="dark" onClick={() => save("hold")} disabled={saving || !actor.trim() || !reason.trim()}><Check size={16}/>Confirm hold</button>
            <button className="outline" disabled={saving} onClick={() => setHolding(false)}>Cancel</button>
          </> : held ?
            <button className="dark" disabled={saving || !actor.trim()} onClick={() => save("resume")}>
              <Play size={15}/>Resume at {stageName[row.heldFrom!]}
            </button> :
            <>
              <button className="dark" disabled={saving || !actor.trim()} onClick={() => save("advance")}>
                Move to {stageName[next!]} <ArrowRight size={15}/>
              </button>
              <button className="outline" disabled={saving} onClick={() => setHolding(true)}><Pause size={15}/>Put on hold</button>
            </>}
        </div>
      </section>}
      {error && <p role="alert" className="warning">{error}</p>}
      <section className="log"><h3><History size={17}/>Order history</h3>
        {historyError ? <p role="alert">Couldn’t load history. Reopen the order to retry.</p> :
          !history ? <p>Loading history…</p> : history.length ?
            <ol>{history.map(item => <li key={item.id}>
              <strong>{stageName[item.before]} → {stageName[item.after]}</strong>
              {item.reason && <p>{item.reason}</p>}
              <small>Work date {date(item.workDate)}</small>
              <small>{item.actor} · {new Date(item.at).toUTCString()}</small>
            </li>)}</ol> : <p>No changes since import.</p>}
      </section>
    </div>
  </dialog>;
}
