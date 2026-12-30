import { loadConfig } from "../server/config";
import { openDatabase } from "../server/db";

const config = loadConfig();
const db = await openDatabase(config.databaseFile);
try {
  const s = db.seedSummary;
  console.log("Database ready:", config.databaseUrl);
  if (s) {
    console.log(
      `Seed summary: read=${s.read} validated=${s.validated} inserted=${s.inserted} skipped=${s.skipped} normalised=${s.normalised} warnings=${s.warnings.length} rejected=${s.rejected.length}`
    );
    for (const warning of s.warnings) {
      console.warn(`  warning ${warning.reference}: ${warning.code}`);
    }
  }
} finally {
  await db.$disconnect();
}
