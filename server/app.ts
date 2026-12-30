import express from "express";
import type { ErrorRequestHandler, RequestHandler } from "express";
import type { PrismaClient } from "@prisma/client";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { DEFAULT_TODAY } from "../shared/rules";
import { REPO_ROOT } from "./config";
import { ApiError, formatErrorBody, mapErrorToHttp } from "./errors";
import { createLogger, resolveRequestId, type Logger } from "./logger";
import {
  changeOrder,
  findCustomerOrder,
  getDashboardSummaryResponse,
  getOrderDetails,
  getOrderHistory,
  getPriorities,
  listDesk
} from "./orders";
import { createRateLimiter, type RateLimiter } from "./rate-limit";
import {
  parseCustomerLookupBody,
  parseOrderListQuery,
  validateReferenceParam
} from "./validation";

export type CreateAppOptions = {
  today?: string;
  logger?: Logger;
  webOrigin?: string | null;
  customerRateLimit?: number;
  customerRateWindowMs?: number;
  rateLimiter?: RateLimiter;
};

function requireJsonContentType(): RequestHandler {
  return (req, _res, next) => {
    if (!req.is("application/json")) {
      throw new ApiError(
        415,
        "UNSUPPORTED_MEDIA_TYPE",
        "Content-Type must be application/json."
      );
    }
    next();
  };
}

export function createApp(
  db: PrismaClient,
  staff: boolean,
  todayOrOptions: string | CreateAppOptions = DEFAULT_TODAY
) {
  const options: CreateAppOptions =
    typeof todayOrOptions === "string" ? { today: todayOrOptions } : todayOrOptions;
  const today = options.today ?? DEFAULT_TODAY;
  const logger =
    options.logger ?? createLogger(process.env.NODE_ENV === "test" ? "silent" : "info");
  const webOrigin = options.webOrigin ?? null;
  const limiter: RateLimiter =
    options.rateLimiter ??
    createRateLimiter({
      max: options.customerRateLimit ?? 30,
      windowMs: options.customerRateWindowMs ?? 60_000
    });

  const app = express();
  app.disable("x-powered-by");

  app.use((req, res, next) => {
    const start = Date.now();
    const requestId = resolveRequestId(req.headers["x-request-id"]);
    res.locals.requestId = requestId;
    res.set({
      "X-Request-Id": requestId,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy":
        "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'"
    });

    if (webOrigin && req.headers.origin === webOrigin) {
      res.set({
        "Access-Control-Allow-Origin": webOrigin,
        "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type,X-Request-Id",
        Vary: "Origin"
      });
      if (req.method === "OPTIONS") {
        res.status(204).end();
        return;
      }
    }

    res.on("finish", () => {
      // Log matched route template only — never raw query strings, emails, or bodies.
      const route =
        typeof req.route?.path === "string"
          ? req.baseUrl + req.route.path
          : req.path.startsWith("/api/")
            ? "/api/*"
            : "static";
      const errorCode =
        typeof res.locals.errorCode === "string" ? res.locals.errorCode : undefined;
      logger.log({
        level:
          res.statusCode >= 500 ? "error" : res.statusCode >= 400 ? "warn" : "info",
        message: "http_request",
        requestId,
        method: req.method,
        route,
        status: res.statusCode,
        durationMs: Date.now() - start,
        errorCode
      });
    });

    next();
  });

  app.use(express.json({ limit: "8kb" }));

  // Liveness and readiness (no credentials, DB paths, or environment internals).
  app.get("/api/health", (_req, res) => {
    res.json({ status: "ok", service: "papertrail-api" });
  });

  app.get("/api/ready", async (_req, res) => {
    try {
      await db.$queryRawUnsafe("SELECT 1;");
      if (limiter.isHealthy && !limiter.isHealthy()) {
        res.locals.errorCode = "SERVICE_UNAVAILABLE";
        res
          .status(503)
          .json(
            formatErrorBody(
              "SERVICE_UNAVAILABLE",
              "Order tracking is temporarily unavailable.",
              String(res.locals.requestId)
            )
          );
        return;
      }
      res.json({ status: "ready", database: "ok" });
    } catch {
      res.locals.errorCode = "SERVICE_UNAVAILABLE";
      res
        .status(503)
        .json(
          formatErrorBody(
            "SERVICE_UNAVAILABLE",
            "Database is temporarily unavailable.",
            String(res.locals.requestId)
          )
        );
    }
  });

  const customerLimitMiddleware: RequestHandler = async (req, res, next) => {
    try {
      const key = req.ip || req.socket.remoteAddress || "local";
      const decision = await limiter.check(key);
      if (res.headersSent) return;
      if (!decision.allowed) {
        res.set("Retry-After", String(decision.retryAfterSeconds));
        next(
          new ApiError(
            429,
            "RATE_LIMIT_EXCEEDED",
            "Too many lookup attempts. Please wait before trying again.",
            decision.retryAfterSeconds
          )
        );
        return;
      }
      next();
    } catch (error) {
      if (!res.headersSent) next(error);
    }
  };

  app.post(
    "/api/status",
    customerLimitMiddleware,
    requireJsonContentType(),
    async (req, res) => {
      const { reference, email } = parseCustomerLookupBody(req.body);
      const view = await findCustomerOrder(db, reference, email);
      if (!view) {
        res.locals.errorCode = "CUSTOMER_LOOKUP_FAILED";
        res
          .status(404)
          .json(
            formatErrorBody(
              "CUSTOMER_LOOKUP_FAILED",
              "We couldn’t match those details. Check both fields and try again.",
              String(res.locals.requestId)
            )
          );
        return;
      }
      res.json(view);
    }
  );

  // No staff API is mounted on the customer listener.
  if (staff) {
    app.get("/api/orders", async (req, res) => {
      const filters = parseOrderListQuery(req.query as Record<string, unknown>);
      res.json(await listDesk(db, filters, today));
    });
    app.get("/api/dashboard/summary", async (_req, res) => {
      res.json(await getDashboardSummaryResponse(db, today));
    });
    // Mount static /api/orders/priorities BEFORE dynamic /api/orders/:reference.
    app.get("/api/orders/priorities", async (_req, res) => {
      res.json(await getPriorities(db, today));
    });
    app.get("/api/orders/:reference", async (req, res) => {
      const reference = validateReferenceParam(String(req.params.reference));
      const order = await getOrderDetails(db, reference, today);
      if (!order) {
        throw new ApiError(404, "ORDER_NOT_FOUND", "Order not found.");
      }
      res.json(order);
    });
    app.get("/api/orders/:reference/history", async (req, res) => {
      const reference = validateReferenceParam(String(req.params.reference));
      res.json(await getOrderHistory(db, reference));
    });
    app.post(
      "/api/orders/:reference/changes",
      requireJsonContentType(),
      async (req, res) => {
        const reference = validateReferenceParam(String(req.params.reference));
        res.json(await changeOrder(db, reference, req.body, today));
      }
    );
  } else {
    app.get("/", (_req, res) => {
      res.redirect("/track");
    });
  }

  const distDir = resolve(REPO_ROOT, "dist");
  const indexHtml = resolve(distDir, "index.html");
  const faviconSvg = resolve(distDir, "favicon.svg");
  app.use("/assets", express.static(resolve(distDir, "assets")));
  app.get("/favicon.svg", (_req, res) => {
    if (!existsSync(faviconSvg)) {
      res.locals.errorCode = "NOT_FOUND";
      res
        .status(404)
        .json(formatErrorBody("NOT_FOUND", "Not found.", String(res.locals.requestId)));
      return;
    }
    // Pass root explicitly so Express/send does not reject ancestor dot-directories.
    res.sendFile("favicon.svg", { root: distDir });
  });
  app.get(["/", "/track"], (_req, res) => {
    if (!existsSync(indexHtml)) {
      res.locals.errorCode = "NOT_FOUND";
      res
        .status(404)
        .json(
          formatErrorBody(
            "NOT_FOUND",
            "Frontend bundle not found. Run npm run build first.",
            String(res.locals.requestId)
          )
        );
      return;
    }
    res.sendFile("index.html", { root: distDir });
  });
  app.use((req, res) => {
    res.locals.errorCode = "NOT_FOUND";
    if (
      req.method === "GET" &&
      !req.path.startsWith("/api/") &&
      !req.path.startsWith("/assets/") &&
      req.accepts("html") &&
      existsSync(indexHtml)
    ) {
      res.status(404).sendFile("index.html", { root: distDir });
      return;
    }
    res
      .status(404)
      .json(formatErrorBody("NOT_FOUND", "Not found.", String(res.locals.requestId)));
  });

  const handleError: ErrorRequestHandler = (error, _req, res, _next) => {
    if (res.headersSent) return;
    const mapped = mapErrorToHttp(error);
    const requestId = String(res.locals.requestId ?? "unknown");
    res.locals.errorCode = mapped.code;
    if (mapped.retryAfterSeconds !== undefined) {
      res.set("Retry-After", String(mapped.retryAfterSeconds));
    }
    if (mapped.isUnexpected) {
      logger.log({
        level: "error",
        message: "unhandled_error",
        requestId,
        errorCode: mapped.code
      });
    }
    res
      .status(mapped.status)
      .json(formatErrorBody(mapped.code, mapped.message, requestId));
  };
  app.use(handleError);
  return app;
}
