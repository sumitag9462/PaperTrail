import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import {
  ConfigError,
  REPO_ROOT,
  loadConfig,
  resolveBusinessDate
} from "../server/config";
import { DEFAULT_TODAY } from "../shared/rules";

test("loadConfig returns safe assignment defaults when env vars are unset", () => {
  const cfg = loadConfig({});
  assert.equal(cfg.nodeEnv, "development");
  assert.equal(cfg.port, 3000);
  assert.equal(cfg.customerPort, 3001);
  assert.equal(cfg.today, DEFAULT_TODAY);
  assert.equal(cfg.today, "2027-01-11");
  assert.ok(cfg.databaseUrl.startsWith("file:"));
  assert.ok(cfg.databaseFile.endsWith("papertrail.db"));
});

test("loadConfig accepts valid overrides", () => {
  const cfg = loadConfig({
    NODE_ENV: "test",
    PORT: "4100",
    CUSTOMER_PORT: "4101",
    APP_TODAY: "2028-02-29",
    DATABASE_URL: "file:./prisma/custom.db"
  });
  assert.equal(cfg.nodeEnv, "test");
  assert.equal(cfg.port, 4100);
  assert.equal(cfg.customerPort, 4101);
  assert.equal(cfg.today, "2028-02-29");
  assert.ok(cfg.databaseFile.endsWith("custom.db"));
});

test("resolveBusinessDate rejects empty, malformed, and impossible calendar dates", () => {
  assert.equal(resolveBusinessDate(undefined), "2027-01-11");
  for (const bad of [
    "",
    "   ",
    "2027-02-29",
    "2027-04-31",
    "2027-13-01",
    "2027-00-10",
    "2027-1-1",
    "not-a-date"
  ]) {
    assert.throws(() => resolveBusinessDate(bad), ConfigError, bad);
  }
});

test("loadConfig rejects invalid ports, port collisions, bad NODE_ENV, and invalid DB URLs", () => {
  assert.throws(() => loadConfig({ PORT: "0" }), ConfigError);
  assert.throws(() => loadConfig({ PORT: "70000" }), ConfigError);
  assert.throws(() => loadConfig({ PORT: "abc" }), ConfigError);
  assert.throws(() => loadConfig({ PORT: "3000", CUSTOMER_PORT: "3000" }), ConfigError);
  assert.throws(() => loadConfig({ NODE_ENV: "staging" }), ConfigError);
  assert.throws(() => loadConfig({ DATABASE_URL: "postgres://x" }), ConfigError);
  assert.throws(() => loadConfig({ DATABASE_URL: "file::memory:" }), ConfigError);
  assert.throws(
    () => loadConfig({ DATABASE_URL: "file::memory:?cache=shared" }),
    ConfigError
  );
  assert.throws(() => loadConfig({ LOG_LEVEL: "verbose" }), ConfigError);
  assert.throws(() => loadConfig({ WEB_ORIGIN: "*" }), ConfigError);
  assert.throws(() => loadConfig({ WEB_ORIGIN: "ftp://example.com" }), ConfigError);
  assert.throws(() => loadConfig({ CUSTOMER_RATE_LIMIT: "0" }), ConfigError);
  assert.throws(
    () => loadConfig({ NODE_ENV: "production", HOST: "0.0.0.0" }),
    ConfigError
  );
  assert.equal(
    loadConfig({ NODE_ENV: "production", HOST: "127.0.0.1" }).host,
    "127.0.0.1"
  );
  assert.equal(
    loadConfig({ WEB_ORIGIN: "http://127.0.0.1:5173/" }).webOrigin,
    "http://127.0.0.1:5173"
  );
});

test(".env.example DATABASE_URL resolves inside prisma/ matching default and db-reset guard", () => {
  const example = readFileSync(resolve(REPO_ROOT, ".env.example"), "utf8");
  const match = example.match(/^DATABASE_URL="([^"]+)"/m);
  assert.ok(match?.[1], "DATABASE_URL missing from .env.example");
  const cfg = loadConfig({ DATABASE_URL: match[1] });
  const rel = relative(resolve(REPO_ROOT, "prisma"), cfg.databaseFile);
  assert.ok(rel && !rel.startsWith(".."), `Expected prisma/ path, got ${rel}`);
});
