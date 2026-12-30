import {
  RuleError,
  type ApiErrorResponse,
  type DomainErrorCode
} from "../shared/rules";
import { Conflict, DatabaseBusyError, MissingOrder } from "./orders";
import { RateLimiterUnavailableError } from "./rate-limit";

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfterSeconds?: number;

  constructor(
    status: number,
    code: string,
    message: string,
    retryAfterSeconds?: number
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

const WORKFLOW_422_CODES = new Set<DomainErrorCode>([
  "INVALID_TRANSITION",
  "ORDER_ALREADY_ON_HOLD",
  "ORDER_NOT_ON_HOLD",
  "ORDER_ALREADY_DELIVERED",
  "INVALID_RESUME_STATE"
]);

export function mapErrorToHttp(error: unknown): {
  status: number;
  code: string;
  message: string;
  retryAfterSeconds?: number;
  isUnexpected: boolean;
} {
  if (error instanceof ApiError) {
    return {
      status: error.status,
      code: error.code,
      message: error.message,
      retryAfterSeconds: error.retryAfterSeconds,
      isUnexpected: false
    };
  }
  if (error instanceof Conflict) {
    return {
      status: 409,
      code: "VERSION_CONFLICT",
      message:
        "Someone changed this order. Review its latest stage before trying again.",
      isUnexpected: false
    };
  }
  if (error instanceof DatabaseBusyError) {
    return {
      status: 503,
      code: "DATABASE_BUSY",
      message: "Database is temporarily busy. Please try again.",
      isUnexpected: false
    };
  }
  if (error instanceof RateLimiterUnavailableError) {
    return {
      status: 503,
      code: "SERVICE_UNAVAILABLE",
      message: "Order tracking is temporarily unavailable. Please try again shortly.",
      isUnexpected: false
    };
  }
  if (error instanceof MissingOrder) {
    return {
      status: 404,
      code: "ORDER_NOT_FOUND",
      message: "Order not found.",
      isUnexpected: false
    };
  }
  if (error instanceof RuleError) {
    const status = WORKFLOW_422_CODES.has(error.code) ? 422 : 400;
    return {
      status,
      code: error.code,
      message: error.message,
      isUnexpected: false
    };
  }
  if (error && typeof error === "object" && "status" in error) {
    const httpStatus = (error as { status?: unknown }).status;
    if (httpStatus === 413) {
      return {
        status: 413,
        code: "PAYLOAD_TOO_LARGE",
        message: "Request body exceeds the allowed size limit.",
        isUnexpected: false
      };
    }
    if (httpStatus === 400) {
      return {
        status: 400,
        code: "MALFORMED_JSON",
        message: "Check the request format and try again.",
        isUnexpected: false
      };
    }
  }
  return {
    status: 500,
    code: "INTERNAL_ERROR",
    message: "Unable to complete the request. Refresh and try again.",
    isUnexpected: true
  };
}

export function formatErrorBody(
  code: string,
  message: string,
  requestId: string
): ApiErrorResponse {
  return { error: { code, message, requestId } };
}
