import type { Server } from "node:http";
import { createApp } from "./app";
import { loadConfig } from "./config";
import { openDatabase } from "./db";
import { createLogger } from "./logger";

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
  });
}

const config = loadConfig();
const logger = createLogger(config.logLevel);
const db = await openDatabase(config.databaseFile);

if (db.seedSummary && db.seedSummary.warnings.length > 0) {
  for (const warning of db.seedSummary.warnings) {
    logger.log({
      level: "warn",
      message: `seed_warning:${warning.reference}:${warning.code}`
    });
  }
}

const sharedAppOptions = {
  today: config.today,
  logger,
  webOrigin: config.webOrigin,
  customerRateLimit: config.customerRateLimit,
  customerRateWindowMs: config.customerRateWindowMs
};

const internal = createApp(db, true, sharedAppOptions).listen(
  config.port,
  config.host,
  () => {
    console.log(`Operations   http://${config.host}:${config.port}`);
    console.log(`Business date ${config.today}`);
  }
);
const external = createApp(db, false, sharedAppOptions).listen(
  config.customerPort,
  config.host,
  () => {
    console.log(`Customers    http://${config.host}:${config.customerPort}/track`);
  }
);

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.log({ level: "info", message: `shutdown:${signal}` });
  const forceTimer = setTimeout(() => process.exit(1), 5000);
  forceTimer.unref();
  await Promise.all([closeServer(internal), closeServer(external)]);
  await db.$disconnect();
  clearTimeout(forceTimer);
  process.exit(0);
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    void shutdown(signal);
  });
}
