import React from "react";
import { AlertCircle, Clock3, CheckCircle2, CircleDot } from "lucide-react";
import type { Row } from "../shared/rules";
import { stageName } from "../shared/rules";

export async function api<T>(url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, body === undefined ? {} : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Couldn’t complete the request.");
  return data;
}

export function date(value: string, long = false) {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC", day: "numeric", month: "short", year: "numeric",
    ...(long ? { weekday: "long" } : {})
  }).format(new Date(value + "T00:00:00Z"));
}

export function Brand() {
  return <span className="brand">
    <svg viewBox="0 0 36 36" width="33" height="33" aria-hidden="true">
      <path fill="#ed592c" d="M3 6a3 3 0 0 1 3-3h22l-7 7H10v11l-7 7Z"/>
      <path fill="#ff905a" d="M13 13h11l8-8v14l-7 7v-6h-5v5l-7 7Z"/>
      <path fill="#ed592c" d="M22 28h6l4-4v5a3 3 0 0 1-3 3H18Z"/>
    </svg>PaperTrail
  </span>;
}

export function Stage({ stage }: { stage: string }) {
  return <span className={"stage " + stage}><i/>{stageName[stage]}</span>;
}

export function Urgency({ row }: { row: Row }) {
  const label = row.urgency;
  const Icon = label === "Late" ? AlertCircle : label === "At risk" ? Clock3 :
    label === "Delivered" ? CheckCircle2 : CircleDot;
  return <span className={"urgency " + label.toLowerCase().replace(" ", "-")}>
    <Icon size={14} strokeWidth={2.1}/>{label}
  </span>;
}
