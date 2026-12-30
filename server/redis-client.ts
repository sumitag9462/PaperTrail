import { createClient } from "redis";
import type { Logger } from "./logger";

export interface RedisEvalClient {
  readonly isOpen: boolean;
  readonly isReady: boolean;
  eval(
    script: string,
    options: { keys: string[]; arguments: string[] }
  ): Promise<unknown>;
  connect(): Promise<unknown>;
  close(): Promise<void>;
  destroy(): void;
  onReady?(listener: () => void): void;
}

export type ManagedRedisConnectionOptions = {
  url: string;
  connectTimeoutMs: number;
  required: boolean;
  logger: Logger;
};

export function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timeout after ${timeoutMs}ms (${label}).`));
    }, timeoutMs);
    timer.unref?.();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

// One managed Redis client per process; never logs connection URLs or credentials.
export async function connectManagedRedisClient(
  options: ManagedRedisConnectionOptions
): Promise<RedisEvalClient> {
  let errorLogged = false;
  let closed = false;
  const readyListeners: Array<() => void> = [];

  const client = createClient({
    url: options.url,
    disableOfflineQueue: true,
    commandsQueueMaxLength: 100,
    socket: {
      connectTimeout: options.connectTimeoutMs,
      reconnectStrategy: (retries) => {
        if (closed) return false;
        // Capped exponential backoff (200ms -> 5s max) avoids tight reconnect loops
        // while still recovering automatically when Redis returns.
        return Math.min(200 * 2 ** Math.min(retries, 5), 5_000);
      }
    }
  });

  client.on("error", () => {
    if (!errorLogged) {
      errorLogged = true;
      options.logger.log({
        level: "warn",
        message: "redis_connection_error"
      });
    }
  });

  client.on("ready", () => {
    errorLogged = false;
    options.logger.log({
      level: "info",
      message: "redis_ready"
    });
    for (const listener of readyListeners) {
      try {
        listener();
      } catch {
        // Ignore observer errors during reconnect notification.
      }
    }
  });

  const connectPromise = client.connect();
  // Prevent unhandled rejection if initial connect fails after startup timeout.
  connectPromise.catch(() => undefined);

  try {
    await withTimeout(connectPromise, options.connectTimeoutMs, "redis_connect");
  } catch (error) {
    if (options.required) {
      closed = true;
      try {
        client.destroy();
      } catch {
        // Ignore teardown error after failed required connect.
      }
      throw new Error("Required Redis rate-limit service is unavailable.", {
        cause: error
      });
    }
    options.logger.log({
      level: "warn",
      message: "redis_startup_unavailable_using_memory_fallback"
    });
  }

  return {
    get isOpen() {
      return client.isOpen;
    },
    get isReady() {
      return client.isReady;
    },
    eval(script, evalOptions) {
      return client.eval(script, evalOptions);
    },
    connect() {
      return client.connect();
    },
    async close() {
      closed = true;
      if (!client.isOpen) return;
      try {
        if (client.isReady) {
          await withTimeout(client.close(), options.connectTimeoutMs, "redis_close");
        } else {
          client.destroy();
        }
      } catch {
        try {
          client.destroy();
        } catch {
          // Best-effort shutdown cleanup.
        }
      }
    },
    destroy() {
      closed = true;
      client.destroy();
    },
    onReady(listener) {
      readyListeners.push(listener);
    }
  };
}
