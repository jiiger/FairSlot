export type DomainErrorCode =
  | "VALIDATION_ERROR"
  | "USER_BANNED"
  | "CREDIT_INSUFFICIENT"
  | "RESERVATION_OVERLAP"
  | "STATE_TRANSITION_INVALID"
  | "QUOTA_EXCEEDED"
  | "POLICY_VIOLATION"
  | "RESOURCE_UNAVAILABLE";

/**
 * 领域层结构化异常（零外部依赖），由 Service / Route 层映射为语义化 HTTP 错误码
 */
export class DomainError extends Error {
  readonly code: DomainErrorCode;
  readonly field?: string;
  readonly details?: Record<string, unknown>;

  constructor(
    code: DomainErrorCode,
    message: string,
    field?: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "DomainError";
    this.code = code;
    this.field = field;
    this.details = details;
  }
}
