import type { PrismaClient } from "@prisma/client";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  MAX_CUSTOMER_NAME_LENGTH,
  MAX_HOLD_REASON_LENGTH,
  MAX_REFERENCE_LENGTH,
  hasDisallowedControlChar,
  isActiveHoldFromStage,
  isOrderStage,
  isPlausibleEmail,
  isServiceCode,
  isValidBusinessDate,
  normalizeEmail,
  normalizeReference,
  type NormalStage,
  type OrderStage,
  type ServiceCode
} from "../shared/rules";
import { REPO_ROOT } from "./config";

export const DEFAULT_SEED_FILE = resolve(REPO_ROOT, "orders.json");

export type SeedClassification = "VALID" | "NORMALISED" | "LEGACY_WARNING" | "INVALID";

export type SeedOrderInput = {
  reference: string;
  customerName: string;
  email: string;
  service: ServiceCode;
  receivedOn: string;
  stage: OrderStage;
  stageSince: string;
  neededBy: string | null;
  heldFrom: NormalStage | null;
  holdReason: string | null;
};

export type SeedWarning = {
  reference: string;
  code: string;
  message: string;
};

export type SeedIssue = {
  index: number;
  reference: string | null;
  message: string;
};

export type SeedBatchResult = {
  read: number;
  validated: number;
  normalised: number;
  warnings: SeedWarning[];
  rejected: SeedIssue[];
  orders: SeedOrderInput[];
};

export type SeedSummary = {
  read: number;
  validated: number;
  inserted: number;
  skipped: number;
  normalised: number;
  warnings: SeedWarning[];
  rejected: SeedIssue[];
};

export class SeedImportError extends Error {
  readonly issues: SeedIssue[];

  constructor(message: string, issues: SeedIssue[] = []) {
    super(message);
    this.name = "SeedImportError";
    this.issues = issues;
  }
}

const REQUIRED_KEYS = [
  "reference",
  "customerName",
  "email",
  "service",
  "receivedOn",
  "stage",
  "stageSince",
  "neededBy",
  "heldFrom",
  "holdReason"
] as const;

export function validateSeedBatch(rawInput: unknown): SeedBatchResult {
  if (!Array.isArray(rawInput)) {
    throw new SeedImportError("Seed data must be a JSON array of orders.");
  }

  const seenReferences = new Set<string>();
  const orders: SeedOrderInput[] = [];
  const warnings: SeedWarning[] = [];
  const rejected: SeedIssue[] = [];
  let normalised = 0;

  for (let index = 0; index < rawInput.length; index++) {
    const entry = rawInput[index];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      rejected.push({
        index,
        reference: null,
        message: "Record must be a plain JSON object."
      });
      continue;
    }

    const record = entry as Record<string, unknown>;
    const rawRef = typeof record.reference === "string" ? record.reference : null;
    const missingKeys = REQUIRED_KEYS.filter((key) => !(key in record));
    if (missingKeys.length > 0) {
      rejected.push({
        index,
        reference: rawRef,
        message: `Missing required keys: ${missingKeys.join(", ")}.`
      });
      continue;
    }

    const unexpectedKeys = Object.keys(record).filter(
      (key) => !(REQUIRED_KEYS as readonly string[]).includes(key)
    );
    if (unexpectedKeys.length > 0) {
      rejected.push({
        index,
        reference: rawRef,
        message: `Unexpected keys: ${unexpectedKeys.join(", ")}.`
      });
      continue;
    }

    if (typeof record.reference !== "string") {
      rejected.push({ index, reference: null, message: "Reference must be a string." });
      continue;
    }
    const reference = normalizeReference(record.reference);
    if (
      !reference ||
      reference.length > MAX_REFERENCE_LENGTH ||
      hasDisallowedControlChar(reference)
    ) {
      rejected.push({
        index,
        reference: rawRef,
        message: "Reference must be non-empty, valid, and within length limits."
      });
      continue;
    }
    if (seenReferences.has(reference)) {
      rejected.push({
        index,
        reference,
        message: "Duplicate order reference within seed batch."
      });
      continue;
    }

    if (typeof record.customerName !== "string") {
      rejected.push({ index, reference, message: "Customer name must be a string." });
      continue;
    }
    const customerName = record.customerName.trim();
    if (
      !customerName ||
      customerName.length > MAX_CUSTOMER_NAME_LENGTH ||
      hasDisallowedControlChar(customerName)
    ) {
      rejected.push({
        index,
        reference,
        message: "Customer name must be non-empty, valid, and within length limits."
      });
      continue;
    }

    if (typeof record.email !== "string" || !isPlausibleEmail(record.email)) {
      rejected.push({
        index,
        reference,
        message: "Email address is missing or malformed."
      });
      continue;
    }
    const email = normalizeEmail(record.email);

    if (typeof record.service !== "string" || !isServiceCode(record.service)) {
      rejected.push({ index, reference, message: "Unsupported service code." });
      continue;
    }
    const service = record.service;

    if (!isValidBusinessDate(record.receivedOn)) {
      rejected.push({ index, reference, message: "Invalid receivedOn date." });
      continue;
    }
    const receivedOn = record.receivedOn;

    if (typeof record.stage !== "string" || !isOrderStage(record.stage)) {
      rejected.push({ index, reference, message: "Unsupported stage value." });
      continue;
    }
    const stage = record.stage;

    if (!isValidBusinessDate(record.stageSince)) {
      rejected.push({ index, reference, message: "Invalid stageSince date." });
      continue;
    }
    const stageSince = record.stageSince;

    if (stageSince < receivedOn) {
      rejected.push({
        index,
        reference,
        message: "stageSince cannot precede receivedOn."
      });
      continue;
    }

    let neededBy: string | null = null;
    if (record.neededBy !== null) {
      if (!isValidBusinessDate(record.neededBy)) {
        rejected.push({ index, reference, message: "Invalid neededBy date." });
        continue;
      }
      neededBy = record.neededBy;
      if (neededBy < receivedOn) {
        warnings.push({
          reference,
          code: "NEEDED_BY_BEFORE_RECEIVED",
          message: "Customer neededBy date precedes receivedOn date."
        });
      }
    }

    let heldFrom: NormalStage | null = null;
    if (record.heldFrom !== null) {
      if (
        typeof record.heldFrom !== "string" ||
        !isActiveHoldFromStage(record.heldFrom)
      ) {
        rejected.push({
          index,
          reference,
          message: "heldFrom must be null or an active normal stage."
        });
        continue;
      }
      heldFrom = record.heldFrom;
    }

    let holdReason: string | null = null;
    if (record.holdReason !== null) {
      if (typeof record.holdReason !== "string") {
        rejected.push({
          index,
          reference,
          message: "holdReason must be a string or null."
        });
        continue;
      }
      if (record.holdReason.length > MAX_HOLD_REASON_LENGTH) {
        rejected.push({
          index,
          reference,
          message: `holdReason exceeds ${MAX_HOLD_REASON_LENGTH} characters.`
        });
        continue;
      }
      if (hasDisallowedControlChar(record.holdReason, true)) {
        rejected.push({
          index,
          reference,
          message: "holdReason cannot contain disallowed control characters."
        });
        continue;
      }
      const trimmedReason = record.holdReason.trim();
      holdReason = trimmedReason || null;
    }

    if (stage === "ON_HOLD") {
      if (!heldFrom) {
        rejected.push({
          index,
          reference,
          message: "ON_HOLD order must specify a valid heldFrom stage."
        });
        continue;
      }
      if (holdReason === null) {
        // Legacy exception (e.g. PT-1009): preserve null without fabricating a reason.
        warnings.push({
          reference,
          code: "MISSING_LEGACY_HOLD_REASON",
          message: "Imported ON_HOLD order has no holdReason; preserved as null."
        });
      }
    } else if (heldFrom !== null || holdReason !== null) {
      rejected.push({
        index,
        reference,
        message: "Active or delivered orders cannot carry heldFrom or holdReason."
      });
      continue;
    }

    const wasNormalised =
      record.reference !== reference ||
      record.customerName !== customerName ||
      record.email !== email ||
      (typeof record.holdReason === "string" && record.holdReason !== holdReason);
    if (wasNormalised) normalised++;

    seenReferences.add(reference);
    orders.push({
      reference,
      customerName,
      email,
      service,
      receivedOn,
      stage,
      stageSince,
      neededBy,
      heldFrom,
      holdReason
    });
  }

  return {
    read: rawInput.length,
    validated: orders.length,
    normalised,
    warnings,
    rejected,
    orders
  };
}

// Per-reference idempotent import inside a single transaction.
// Never overwrites existing employee modifications and never fabricates history.
export async function seedOrders(
  db: PrismaClient,
  rawInput: unknown
): Promise<SeedSummary> {
  const batch = validateSeedBatch(rawInput);
  if (batch.rejected.length > 0) {
    throw new SeedImportError(
      `Seed aborted: ${batch.rejected.length} invalid record(s) found.`,
      batch.rejected
    );
  }

  return db.$transaction(async (tx) => {
    const existing = await tx.order.findMany({
      where: { reference: { in: batch.orders.map((order) => order.reference) } },
      select: { reference: true }
    });
    const existingRefs = new Set(existing.map((row) => row.reference));
    const missing = batch.orders.filter((order) => !existingRefs.has(order.reference));
    if (missing.length > 0) {
      await tx.order.createMany({ data: missing });
    }
    return {
      read: batch.read,
      validated: batch.validated,
      inserted: missing.length,
      skipped: existingRefs.size,
      normalised: batch.normalised,
      warnings: batch.warnings,
      rejected: batch.rejected
    };
  });
}

export async function seedOrdersFromFile(
  db: PrismaClient,
  filename: string = DEFAULT_SEED_FILE
): Promise<SeedSummary> {
  const parsed: unknown = JSON.parse(readFileSync(filename, "utf8"));
  return seedOrders(db, parsed);
}
