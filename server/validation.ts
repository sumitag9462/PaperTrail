import {
  MAX_EMAIL_LENGTH,
  MAX_REFERENCE_LENGTH,
  MAX_SEARCH_LENGTH,
  ORDER_SORT_FIELDS,
  RISK_STATUSES,
  hasDisallowedControlChar,
  isOrderStage,
  isServiceCode,
  normalizeReference,
  type OrderStage,
  type RiskStatus,
  type ServiceCode,
  type SortField
} from "../shared/rules";
import { ApiError } from "./errors";
import type { OrderFilterOptions } from "./orders";

export { MAX_SEARCH_LENGTH };

const ALLOWED_QUERY_KEYS = new Set([
  "stage",
  "risk",
  "service",
  "search",
  "sortBy",
  "sortOrder",
  "page",
  "pageSize"
]);

const RISK_VALUES = new Set<RiskStatus>(RISK_STATUSES);
const SORT_FIELDS = new Set<SortField>(ORDER_SORT_FIELDS);

export const MAX_PAGE_SIZE = 100;
export const DEFAULT_PAGE_SIZE = 20;

function readSingleQueryValue(
  query: Record<string, unknown>,
  key: string
): string | undefined {
  const value = query[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    throw new ApiError(
      400,
      "INVALID_FILTER",
      `Query parameter "${key}" must be a single string value.`
    );
  }
  return value.trim();
}

function parsePositiveInt(raw: string, key: string, max: number): number {
  if (!/^\d+$/.test(raw)) {
    throw new ApiError(
      400,
      "INVALID_PAGINATION",
      `Query parameter "${key}" must be a positive integer.`
    );
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1 || value > max) {
    throw new ApiError(
      400,
      "INVALID_PAGINATION",
      `Query parameter "${key}" must be between 1 and ${max}.`
    );
  }
  return value;
}

export function parseOrderListQuery(
  query: Record<string, unknown>
): OrderFilterOptions {
  for (const key of Object.keys(query)) {
    if (!ALLOWED_QUERY_KEYS.has(key)) {
      throw new ApiError(
        400,
        "INVALID_FILTER",
        `Unsupported query parameter "${key}".`
      );
    }
  }

  const options: OrderFilterOptions = {};

  const stage = readSingleQueryValue(query, "stage");
  if (stage !== undefined && stage !== "") {
    if (!isOrderStage(stage)) {
      throw new ApiError(400, "INVALID_FILTER", `Unsupported stage filter "${stage}".`);
    }
    options.stage = stage as OrderStage;
  }

  const risk = readSingleQueryValue(query, "risk");
  if (risk !== undefined && risk !== "") {
    if (!RISK_VALUES.has(risk as RiskStatus)) {
      throw new ApiError(400, "INVALID_FILTER", `Unsupported risk filter "${risk}".`);
    }
    options.risk = risk as RiskStatus;
  }

  const service = readSingleQueryValue(query, "service");
  if (service !== undefined && service !== "") {
    if (!isServiceCode(service)) {
      throw new ApiError(
        400,
        "INVALID_FILTER",
        `Unsupported service filter "${service}".`
      );
    }
    options.service = service as ServiceCode;
  }

  if (typeof query.search === "string" && hasDisallowedControlChar(query.search)) {
    throw new ApiError(
      400,
      "INVALID_FILTER",
      "Search query cannot contain control characters."
    );
  }
  const search = readSingleQueryValue(query, "search");
  if (search !== undefined && search !== "") {
    if (search.length > MAX_SEARCH_LENGTH) {
      throw new ApiError(
        400,
        "INVALID_FILTER",
        `Search query must be ${MAX_SEARCH_LENGTH} characters or fewer.`
      );
    }
    options.search = search;
  }

  const sortBy = readSingleQueryValue(query, "sortBy");
  if (sortBy !== undefined && sortBy !== "") {
    if (!SORT_FIELDS.has(sortBy as SortField)) {
      throw new ApiError(
        400,
        "INVALID_FILTER",
        `Unsupported sortBy field "${sortBy}".`
      );
    }
    options.sortBy = sortBy as SortField;
  }

  const sortOrder = readSingleQueryValue(query, "sortOrder");
  if (sortOrder !== undefined && sortOrder !== "") {
    if (sortOrder !== "asc" && sortOrder !== "desc") {
      throw new ApiError(400, "INVALID_FILTER", 'sortOrder must be "asc" or "desc".');
    }
    options.sortOrder = sortOrder;
  }

  const pageRaw = readSingleQueryValue(query, "page");
  const pageSizeRaw = readSingleQueryValue(query, "pageSize");
  const hasPage = pageRaw !== undefined && pageRaw !== "";
  const hasPageSize = pageSizeRaw !== undefined && pageSizeRaw !== "";
  if (hasPage || hasPageSize) {
    options.page = hasPage ? parsePositiveInt(pageRaw, "page", 10_000) : 1;
    options.pageSize = hasPageSize
      ? parsePositiveInt(pageSizeRaw, "pageSize", MAX_PAGE_SIZE)
      : DEFAULT_PAGE_SIZE;
  }

  return options;
}

export function validateReferenceParam(raw: string): string {
  const normalized = normalizeReference(raw);
  if (
    !normalized ||
    normalized.length > MAX_REFERENCE_LENGTH ||
    hasDisallowedControlChar(normalized)
  ) {
    throw new ApiError(400, "INVALID_REFERENCE", "Enter a valid order reference.");
  }
  return normalized;
}

export function parseCustomerLookupBody(body: unknown): {
  reference: string;
  email: string;
} {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ApiError(
      400,
      "VALIDATION_ERROR",
      "Provide both an order reference and email address."
    );
  }
  const record = body as Record<string, unknown>;
  const unexpected = Object.keys(record).filter(
    (key) => key !== "reference" && key !== "email"
  );
  if (unexpected.length > 0) {
    throw new ApiError(400, "VALIDATION_ERROR", "Unexpected fields in lookup request.");
  }
  if (typeof record.reference !== "string" || typeof record.email !== "string") {
    throw new ApiError(
      400,
      "VALIDATION_ERROR",
      "Provide both an order reference and email address."
    );
  }
  const reference = record.reference.trim();
  const email = record.email.trim();
  if (
    !reference ||
    reference.length > MAX_REFERENCE_LENGTH ||
    hasDisallowedControlChar(reference) ||
    !email ||
    email.length > MAX_EMAIL_LENGTH ||
    hasDisallowedControlChar(email)
  ) {
    throw new ApiError(
      400,
      "VALIDATION_ERROR",
      "Provide both an order reference and email address."
    );
  }
  return { reference, email };
}
