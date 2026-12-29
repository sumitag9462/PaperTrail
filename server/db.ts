import { PrismaClient } from "@prisma/client";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Order } from "../shared/rules";

export function normalizeEmail(value: string) {
  return value.trim().toLowerCase();
}

// Tests and the recording use separate, temporary databases.
export async function openDatabase(filename: string) {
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
