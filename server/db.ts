import { PrismaClient } from "@prisma/client";
import { execFileSync } from "node:child_process";
import { closeSync, openSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Order } from "../shared/rules";

export function normalizeEmail(value: string) {
  return value.trim().toLowerCase();
}

// Tests and the recording use separate, temporary databases.
export async function openDatabase(filename: string) {
  // Some SQLite schema-engine builds require an existing file on first run.
  // Opening in append mode creates it without truncating an existing database.
  closeSync(openSync(filename, "a", 0o600));
  const url = "file:" + resolve(filename).replaceAll("\\", "/");
  execFileSync(process.execPath, [
    resolve("node_modules/prisma/build/index.js"), "db", "push", "--skip-generate"
  ], { env: { ...process.env, DATABASE_URL: url }, stdio: "inherit" });

  const db = new PrismaClient({ datasourceUrl: url });
  if (await db.order.count() === 0) {
    const rows: (Omit<Order, "version"> & { email: string })[] =
      JSON.parse(readFileSync("orders.json", "utf8"));
    await db.order.createMany({
      data: rows.map(row => ({ ...row, email: normalizeEmail(row.email) }))
    });
  }
  return db;
}
