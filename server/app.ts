import express from "express";
import type { ErrorRequestHandler } from "express";
import type { PrismaClient } from "@prisma/client";
import { resolve } from "node:path";
import { RuleError, cleanText, customerView } from "../shared/rules";
import { normalizeEmail } from "./db";
import { changeOrder, desk, Conflict, MissingOrder } from "./orders";

export function createApp(db: PrismaClient, staff: boolean) {
  const app = express();
  app.disable("x-powered-by");
  app.use((_req, res, next) => {
    res.set({
      "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'"
    });
    next();
  });
  app.use(express.json({ limit: "8kb" }));
  app.post("/api/status", async (req, res) => {
    const reference = cleanText(req.body?.reference, 60).toUpperCase();
    const email = normalizeEmail(cleanText(req.body?.email, 254));
    const order = reference && email
      ? await db.order.findFirst({ where: { reference, email } })
      : null;
    if (!order) {
      res.status(404).json({ error: "We couldn’t match those details. Check both fields and try again." });
      return;
    }
    res.json(customerView(order));
  });

  // No staff API is mounted on the customer listener.
  if (staff) {
    app.get("/api/orders", async (_req, res) => { res.json(await desk(db)); });
    app.get("/api/orders/:reference/history", async (req, res) => {
      const order = await db.order.findUnique({
        where: { reference: req.params.reference },
        select: { history: { orderBy: { id: "desc" } } }
      });
      if (!order) throw new MissingOrder();
      res.json(order.history);
    });
    app.post("/api/orders/:reference/changes", async (req, res) => {
      res.json(await changeOrder(db, req.params.reference, req.body));
    });
  } else {
    app.get("/", (_req, res) => { res.redirect("/track"); });
  }
  app.use("/assets", express.static(resolve("dist/assets")));
  app.get(["/", "/track"], (_req, res) => { res.sendFile(resolve("dist/index.html")); });
  app.use((_req, res) => { res.status(404).json({ error: "Not found." }); });
  const handleError: ErrorRequestHandler = (error, _req, res, _next) => {
    if (error instanceof Conflict) {
      res.status(409).json({ error: "Someone changed this order. Review its latest stage before trying again." });
    } else if (error instanceof MissingOrder) {
      res.status(404).json({ error: "Order not found." });
    } else if (error instanceof RuleError) {
      res.status(400).json({ error: error.message });
    } else if (error?.status === 400 || error?.status === 413) {
      res.status(error.status).json({ error: "Check the request format and size." });
    } else {
      res.status(500).json({ error: "Unable to complete the request. Refresh and try again." });
    }
  };
  app.use(handleError);
  return app;
}
