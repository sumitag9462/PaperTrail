import { randomUUID } from "node:crypto";
import type { LogLevel } from "./config";

const LEVEL_RANK: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 100
};

const SAFE_REQUEST_ID_RE = /^[a-zA-Z0-9._-]{1,64}$/;

export function resolveRequestId(incoming: unknown): string {
  if (typeof incoming === "string" && SAFE_REQUEST_ID_RE.test(incoming.trim())) {
    return incoming.trim();
  }
  return randomUUID();
}

export type LogRecord = {
  level: Exclude<LogLevel, "silent">;
  message: string;
  requestId?: string;
  method?: string;
  route?: string;
  status?: number;
  durationMs?: number;
  errorCode?: string;
};

export type Logger = {
  log: (record: LogRecord) => void;
};

// Never logs request bodies, query strings, emails, customer names, hold reasons, or secrets.
export function createLogger(
  minLevel: LogLevel = "info",
  sink: (line: string, isError: boolean) => void = (line, isError) => {
    if (isError) process.stderr.write(line + "\n");
    else process.stdout.write(line + "\n");
  }
): Logger {
  return {
    log(record) {
      if (LEVEL_RANK[record.level] < LEVEL_RANK[minLevel]) return;
      const entry = {
        time: new Date().toISOString(),
        level: record.level,
        message: record.message,
        ...(record.requestId ? { requestId: record.requestId } : {}),
        ...(record.method ? { method: record.method } : {}),
        ...(record.route ? { route: record.route } : {}),
        ...(record.status !== undefined ? { status: record.status } : {}),
        ...(record.durationMs !== undefined ? { durationMs: record.durationMs } : {}),
        ...(record.errorCode ? { errorCode: record.errorCode } : {})
      };
      sink(JSON.stringify(entry), record.level === "error");
    }
  };
}
