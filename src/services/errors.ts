import { DomainError, type DomainErrorCode } from "@/domain/errors";
import type { ApiErrorCode } from "@/lib/contracts";

const DOMAIN_ERROR_STATUS_MAP: Readonly<Record<DomainErrorCode, number>> = {
  VALIDATION_ERROR: 400,
  USER_BANNED: 403,
  CREDIT_INSUFFICIENT: 403,
  RESERVATION_OVERLAP: 409,
  STATE_TRANSITION_INVALID: 409,
  QUOTA_EXCEEDED: 422,
  POLICY_VIOLATION: 422,
  RESOURCE_UNAVAILABLE: 422,
};

export class ServiceError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode;
  readonly details?: unknown;

  constructor(status: number, code: ApiErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = "ServiceError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function toServiceError(error: unknown): ServiceError {
  if (error instanceof ServiceError) {
    return error;
  }
  if (error instanceof DomainError) {
    const details =
      error.field || error.details
        ? { ...(error.field ? { field: error.field } : {}), ...(error.details ?? {}) }
        : undefined;
    return new ServiceError(
      DOMAIN_ERROR_STATUS_MAP[error.code],
      error.code,
      error.message,
      details,
    );
  }
  throw error;
}
