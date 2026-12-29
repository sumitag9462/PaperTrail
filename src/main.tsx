import React from "react";
import { createRoot } from "react-dom/client";
import { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpRight, CalendarDays, ChevronDown, ChevronRight,
  Columns3, Copy, ListFilter, RotateCw, Search, Sunrise, TriangleAlert } from "lucide-react";
import { type Desk, type Row, serviceName, stageName } from "../shared/rules";
import { api, Brand, date, Stage, Urgency } from "./ui";
import { Details } from "./Details";
import { Customer } from "./Customer";
import "./style.css";

function followUp(row: Row) {
  if (row.stage === "ON_HOLD") return row.holdReason ? "Follow up on hold" : "Find missing hold reason";
  if (row.similar.length) return "Check possible duplicate";
  const labels: Record<string, string> = { RECEIVED: "Check documents", DOCS_CHECKED: "Submit application",
    SUBMITTED: "Contact issuing office", ISSUED: "Arrange delivery" };
  return labels[row.stage];
}

const groups = ["All orders", "Late", "At risk", "On hold"];
function matches(row: Row, group: string) {
  if (group === "All orders") return true;
  if (group === "On hold") return row.stage === "ON_HOLD";
  return row.urgency === group;
}

function Operations() {
  const [data, setData] = useState<Desk>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [group, setGroup] = useState(groups[0]);
  const [stage, setStage] = useState("");
  const [search, setSearch] = useState("");
  const [selected, select] = useState("");
  const [queue, setQueue] = useState(false);
  const [ascending, setAscending] = useState(true);
  const [busy, setBusy] = useState(false);

  async function refresh() {
    setError("");
    setBusy(true);
    try { setData(await api<Desk>("/api/orders")); }
    catch { setError("Couldn’t load orders. Check the server and refresh."); }
    finally { setBusy(false); }
  }
  useEffect(() => { void refresh(); }, []);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 3500);
    return () => clearTimeout(timer);
  }, [notice]);
  const orders = data?.orders ?? [];
  const selectedRow = orders.find(row => row.reference === selected);
  const needle = search.trim().toLowerCase();
  const visible = queue ? (data?.queue ?? []).map(ref => orders.find(r => r.reference === ref)!) :
    orders.filter(r => matches(r, group) && (!stage || r.stage === stage) &&
      [r.reference, r.customerName, serviceName[r.service]].some(s => s.toLowerCase().includes(needle)))
      .sort((a,b) => (ascending ? 1 : -1) * (a.due.localeCompare(b.due) || a.reference.localeCompare(b.reference)));
  function clear() { setGroup(groups[0]); setStage(""); setSearch(""); }

  return <>
    <header><div className="shell top">
      <Brand/>
      <div className="nav"><span><Columns3 size={16}/>Operations</span>
        <a href="/track" target="_blank" rel="noreferrer">Customer lookup <ArrowUpRight size={15}/></a>
      </div>
      {data && <span className="calendar"><CalendarDays size={16}/>{date(data.today, true)}</span>}
    </div></header>
    <main className="shell">
      <section className="intro">
        <div><h1>{queue ? "Morning queue" : "Orders"}</h1>
          <p>{queue ? "Ranked by the earlier of the service due date and customer need. Oldest stage breaks ties."
            : "Track deadlines, review holds and move orders forward."}</p></div>
        <button className={queue ? "outline" : "dark"} onClick={() => setQueue(!queue)}>
          {queue ? <><Columns3 size={17}/>All orders</> :
            <><Sunrise size={19}/>Morning queue <b>{data?.queue.length ?? "–"}</b></>}
        </button>
      </section>
      {notice && <div className="notice" role="status">{notice}</div>}
      {error && <div className="warning" role="alert">{error} <button onClick={refresh}>Refresh</button></div>}
      {!data && !error && <p role="status">Loading orders…</p>}
      {data && <>
        {!queue && <div className="groups" aria-label="Filter by urgency or hold">
          {groups.map((name, i) => <button key={name} aria-pressed={name === group} onClick={() => setGroup(name)}>
            <span className={"mark mark" + i}/>{name}
            <b>{orders.filter(r => matches(r, name)).length}</b>
          </button>)}
        </div>}
        <div className="panel">
          <div className="tools">
            {queue ? <strong><Sunrise size={19}/>First {visible.length} of {orders.filter(r => r.stage !== "DELIVERED").length} open orders</strong>
              : <>
                <label className="search"><Search size={18}/>
                  <input type="search" aria-label="Search orders" placeholder="Search orders, customers or services" value={search} onChange={e => setSearch(e.target.value)}/>
                </label>
                <label className="select"><ListFilter size={17}/>
                  <select aria-label="Stage" value={stage} onChange={e => setStage(e.target.value)}>
                    <option value="">All stages</option>
                    {Object.entries(stageName).map(([s,name]) => <option key={s} value={s}>{name}</option>)}
                  </select><ChevronDown size={16}/>
                </label>
              </>}
            <button className="icon" aria-label="Refresh orders" disabled={busy} onClick={refresh}><RotateCw size={16}/></button>
          </div>
          <table>
            <thead><tr><th>{queue ? "Rank / Order" : "Order"}</th><th>Customer</th><th>Service</th><th>Stage</th>
              <th aria-sort={queue ? undefined : ascending ? "ascending" : "descending"}>
                {queue ? "Priority date" : <button onClick={() => setAscending(!ascending)}>Due date {ascending ? <ArrowDown size={14}/> : <ArrowUp size={14}/>}</button>}
              </th><th>{queue ? "Suggested action" : "Deadline"}</th><th aria-label="Open"/></tr></thead>
            <tbody>{visible.map((row, i) => <tr key={row.reference} onClick={() => select(row.reference)}>
              <td><button className="ref">{queue && <b>{i+1}</b>}{row.reference}</button></td>
              <td className="person">{row.customerName}{row.similar.length > 0 &&
                <Copy size={14} aria-label="Possible duplicate"/>}</td>
              <td className="service">{serviceName[row.service]}</td>
              <td><Stage stage={row.stage}/>{row.stage === "ON_HOLD" && !row.holdReason &&
                <TriangleAlert size={14} aria-label="Missing hold reason"/>}</td>
              <td className="date">{date(queue ? row.priorityDate : row.due)}
                {queue && <small>{row.usesNeed ? "Customer needs it" : "Service due"}</small>}</td>
              <td>{queue ? <span className="action">{followUp(row)}</span> : <Urgency row={row}/>}</td>
              <td className="chev"><ChevronRight size={16}/></td>
            </tr>)}</tbody>
          </table>
          {!visible.length && <div className="empty">{queue ? "All orders have been delivered." : <>No matching orders. <button onClick={clear}>Clear filters</button></>}</div>}
          <footer>{queue ? "The queue updates after each change." : "Showing " + visible.length + " of " + orders.length + " orders"}
            {!queue && (stage || search || group !== groups[0]) && <button onClick={clear}>Clear filters</button>}</footer>
        </div>
      </>}
    </main>
    {selectedRow && <Details key={selected} row={selectedRow} onClose={() => select("")} refresh={refresh}
      onSaved={async message => { await refresh(); select(""); setNotice(message); }}/>}
  </>;
}

const tracking = location.pathname.replace(/\/$/, "") === "/track";
if (tracking) document.title = "Track an order • PaperTrail";
createRoot(document.getElementById("root")!).render(tracking ? <Customer/> : <Operations/>);
