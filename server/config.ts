import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_TODAY, isValidBusinessDate } from "../shared/rules";

export const REPO_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));

export type AppEnv = "development" | "test" | "production";
export type LogLevel = "debug" | "info" | "warn" | "error" | "silent";

export type AppConfig = {
  nodeEnv: AppEnv;
  host: string;
  port: number;
  customerPort: number;
  today: string;
  databaseFile: string;
  databaseUrl: string;
  logLevel: LogLevel;
  webOrigin: string | null;
  customerRateLimit: number;
  customerRateWindowMs: number;
  redisUrl: string | null;
  redisKeyPrefix: string;
  redisRequired: boolean;
  redisConnectTimeoutMs: number;
  redisCommandTimeoutMs: number;
  allowUnauthenticatedStaff: boolean;
};

export class ConfigError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ConfigError";
  }
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);

function parseBoundedInt(
  name: string,
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number
): number {
  if (raw === undefined) return fallback;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new ConfigError(`${name} must be an integer between ${min} and ${max}.`);
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new ConfigError(`${name} must be an integer between ${min} and ${max}.`);
  }
  return value;
}

function parseNodeEnv(raw: string | undefined): AppEnv {
  if (raw === undefined || raw.trim() === "") return "development";
  const value = raw.trim();
  if (value === "development" || value === "test" || value === "production") {
    return value;
  }
  throw new ConfigError(
    `NODE_ENV must be "development", "test", or "production" (received "${value}").`
  );
}

function parseLogLevel(raw: string | undefined, nodeEnv: AppEnv): LogLevel {
  if (raw === undefined || raw.trim() === "") {
    return nodeEnv === "test" ? "silent" : "info";
  }
  const value = raw.trim().toLowerCase();
  if (
    value === "debug" ||
    value === "info" ||
    value === "warn" ||
    value === "error" ||
    value === "silent"
  ) {
    return value;
  }
  throw new ConfigError(
    `LOG_LEVEL must be debug, info, warn, error, or silent (received "${value}").`
  );
}

function parseWebOrigin(raw: string | undefined): string | null {
  if (raw === undefined || raw.trim() === "") return null;
  const value = raw.trim();
  if (value === "*") {
    throw new ConfigError("WEB_ORIGIN cannot be a wildcard '*'.");
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch (error) {
    throw new ConfigError(
      `WEB_ORIGIN must be a valid origin URL (received "${value}").`,
      {
        cause: error
      }
    );
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ConfigError("WEB_ORIGIN must use http:// or https://.");
  }
  return parsed.origin;
}

const REDIS_PREFIX_RE = /^[a-zA-Z0-9:_-]{1,64}$/;

function parseBoolean(
  name: string,
  raw: string | undefined,
  fallback: boolean
): boolean {
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = raw.trim().toLowerCase();
  if (value === "true") return true;
  if (value === "false") return false;
  throw new ConfigError(`${name} must be "true" or "false".`);
}

function parseRedisUrl(raw: string | undefined): string | null {
  if (raw === undefined || raw.trim() === "") return null;
  const value = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new ConfigError("REDIS_URL must be a valid redis:// or rediss:// URL.");
  }
  if (parsed.protocol !== "redis:" && parsed.protocol !== "rediss:") {
    throw new ConfigError("REDIS_URL must use redis:// or rediss://.");
  }
  if (!parsed.hostname) {
    throw new ConfigError("REDIS_URL must include a hostname.");
  }
  return value;
}

function parseRedisKeyPrefix(raw: string | undefined): string {
  if (raw === undefined || raw.trim() === "") return "papertrail:local";
  const value = raw.trim();
  if (!REDIS_PREFIX_RE.test(value)) {
    throw new ConfigError(
      "REDIS_KEY_PREFIX must be 1-64 characters using letters, numbers, ':', '_', or '-'."
    );
  }
  return value;
}

export function resolveBusinessDate(raw: string | undefined): string {
  if (raw === undefined) return DEFAULT_TODAY;
  const trimmed = raw.trim();
  if (!trimmed || !isValidBusinessDate(trimmed)) {
    throw new ConfigError(
      `APP_TODAY must be a valid ISO calendar date (YYYY-MM-DD); received "${raw}".`
    );
  }
  return trimmed;
}

export function toSqliteUrl(filename: string): string {
  return "file:" + resolve(filename).replaceAll("\\", "/");
}

function resolveDatabaseFile(rawUrl: string | undefined): string {
  const defaultFile = resolve(REPO_ROOT, "prisma", "papertrail.db");
  if (rawUrl === undefined || rawUrl.trim() === "") return defaultFile;
  const trimmed = rawUrl.trim();
  if (!trimmed.startsWith("file:")) {
    throw new ConfigError(
      `DATABASE_URL must be a SQLite file: URL in local mode (received "${trimmed}").`
    );
  }
  const pathPart = trimmed.slice("file:".length);
  const withoutQuery = pathPart.split("?")[0]!;
  if (!withoutQuery || withoutQuery === ":memory:") {
    throw new ConfigError(
      "DATABASE_URL must point to a file path on disk (not empty or :memory:)."
    );
  }
  return resolve(REPO_ROOT, withoutQuery);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const nodeEnv = parseNodeEnv(env.NODE_ENV);
  const host = env.HOST?.trim() || "127.0.0.1";
  const port = parseBoundedInt("PORT", env.PORT, 3000, 1, 65535);
  const customerPort = parseBoundedInt(
    "CUSTOMER_PORT",
    env.CUSTOMER_PORT,
    3001,
    1,
    65535
  );
  if (port === customerPort) {
    throw new ConfigError(
      `PORT and CUSTOMER_PORT must be different (both set to ${port}).`
    );
  }
  const today = resolveBusinessDate(env.APP_TODAY);
  const databaseFile = resolveDatabaseFile(env.DATABASE_URL);
  const logLevel = parseLogLevel(env.LOG_LEVEL, nodeEnv);
  const webOrigin = parseWebOrigin(env.WEB_ORIGIN);
  const customerRateLimit = parseBoundedInt(
    "CUSTOMER_RATE_LIMIT",
    env.CUSTOMER_RATE_LIMIT,
    30,
    1,
    10_000
  );
  const customerRateWindowMs = parseBoundedInt(
    "CUSTOMER_RATE_WINDOW_MS",
    env.CUSTOMER_RATE_WINDOW_MS,
    60_000,
    1_000,
    3_600_000
  );
  const redisUrl = parseRedisUrl(env.REDIS_URL);
  const redisKeyPrefix = parseRedisKeyPrefix(env.REDIS_KEY_PREFIX);
  const redisRequired = parseBoolean("REDIS_REQUIRED", env.REDIS_REQUIRED, false);
  const redisConnectTimeoutMs = parseBoundedInt(
    "REDIS_CONNECT_TIMEOUT_MS",
    env.REDIS_CONNECT_TIMEOUT_MS,
    2_000,
    100,
    30_000
  );
  const redisCommandTimeoutMs = parseBoundedInt(
    "REDIS_COMMAND_TIMEOUT_MS",
    env.REDIS_COMMAND_TIMEOUT_MS,
    500,
    50,
    10_000
  );
  if (redisRequired && !redisUrl) {
    throw new ConfigError("REDIS_URL must be configured when REDIS_REQUIRED is true.");
  }
  const allowUnauthenticatedStaff = env.ALLOW_UNAUTHENTICATED_STAFF === "true";

  // Fail closed if production mode tries to bind unrestricted staff routes off loopback.
  if (
    nodeEnv === "production" &&
    !LOOPBACK_HOSTS.has(host) &&
    !allowUnauthenticatedStaff
  ) {
    throw new ConfigError(
      "Refusing to expose unauthenticated staff endpoints on non-loopback HOST in production."
    );
  }

  return {
    nodeEnv,
    host,
    port,
    customerPort,
    today,
    databaseFile,
    databaseUrl: toSqliteUrl(databaseFile),
    logLevel,
    webOrigin,
    customerRateLimit,
    customerRateWindowMs,
    redisUrl,
    redisKeyPrefix,
    redisRequired,
    redisConnectTimeoutMs,
    redisCommandTimeoutMs,
    allowUnauthenticatedStaff
  };
}
