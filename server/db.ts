import { PrismaClient } from "@prisma/client";
import { execFileSync } from "node:child_process";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { normalizeEmail } from "../shared/rules";
import { REPO_ROOT, toSqliteUrl } from "./config";
import { DEFAULT_SEED_FILE, seedOrdersFromFile, type SeedSummary } from "./seed";

export { normalizeEmail };

export type OpenDatabaseOptions = {
  seed?: boolean;
  seedFile?: string;
};

export function applyMigrations(filename: string): string {
  const absFile = resolve(filename);
  mkdirSync(dirname(absFile), { recursive: true });
  // Some SQLite schema-engine builds require an existing file on first run.
  // Opening in append mode creates it without truncating an existing database.
  closeSync(openSync(absFile, "a", 0o600));
  const url = toSqliteUrl(absFile);
  try {
    execFileSync(
      process.execPath,
      [resolve(REPO_ROOT, "node_modules/prisma/build/index.js"), "migrate", "deploy"],
      {
        cwd: REPO_ROOT,
        env: { ...process.env, DATABASE_URL: url },
        stdio: "pipe"
      }
    );
  } catch (error) {
    const stderr =
      error && typeof error === "object" && "stderr" in error
        ? String((error as { stderr: unknown }).stderr)
        : "";
    throw new Error(`Database migration failed.${stderr ? "\n" + stderr.trim() : ""}`, {
      cause: error
    });
  }
  return url;
}

export async function openDatabase(
  filename: string,
  options: OpenDatabaseOptions = {}
): Promise<PrismaClient & { seedSummary?: SeedSummary }> {
  const url = applyMigrations(filename);
  const db = new PrismaClient({ datasourceUrl: url }) as PrismaClient & {
    seedSummary?: SeedSummary;
  };
  try {
    // Give concurrent cross-process SQLite writers a bounded window before surfacing busy errors.
    // Keep default DELETE journal mode for clean single-file portability and multi-client reliability.
    await db.$queryRawUnsafe("PRAGMA busy_timeout = 5000;");
    await db.$executeRawUnsafe("PRAGMA foreign_keys = ON;");
    if (options.seed !== false) {
      const summary = await seedOrdersFromFile(
        db,
        options.seedFile ?? DEFAULT_SEED_FILE
      );
      db.seedSummary = summary;
    }
    return db;
  } catch (error) {
    await db.$disconnect();
    throw error;
  }
}
