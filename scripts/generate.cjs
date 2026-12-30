const { execFileSync } = require("node:child_process");
const { resolve } = require("node:path");

execFileSync(
  process.execPath,
  [resolve("node_modules/prisma/build/index.js"), "generate"],
  {
    env: { ...process.env, DATABASE_URL: "file:./papertrail.db" },
    stdio: "inherit"
  }
);
