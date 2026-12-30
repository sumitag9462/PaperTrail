import { rmSync } from "node:fs";
import { relative, resolve } from "node:path";
import { REPO_ROOT, loadConfig } from "../server/config";
import { openDatabase } from "../server/db";

const confirmed = process.argv.includes("--confirm-dev-reset");
const config = loadConfig();

if (config.nodeEnv === "production") {
  console.error("Refusing to reset database when NODE_ENV=production.");
  process.exit(1);
}

if (!confirmed) {
  console.error(
    "Destructive dev-only command. Re-run with --confirm-dev-reset to recreate the local database."
  );
  process.exit(1);
}

const allowedDir = resolve(REPO_ROOT, "prisma");
const rel = relative(allowedDir, config.databaseFile);
if (!rel || rel.startsWith("..") || rel.includes("..")) {
  console.error(
    `Refusing to reset database outside ${allowedDir}: ${config.databaseFile}`
  );
  process.exit(1);
}

for (const suffix of ["", "-wal", "-shm", "-journal"]) {
  rmSync(config.databaseFile + suffix, { force: true });
}

const db = await openDatabase(config.databaseFile);
try {
  const s = db.seedSummary;
  console.log("Development database reset complete.");
  if (s) {
    console.log(
      `Seed summary: inserted=${s.inserted} warnings=${s.warnings.length} rejected=${s.rejected.length}`
    );
  }
} finally {
  await db.$disconnect();
}
