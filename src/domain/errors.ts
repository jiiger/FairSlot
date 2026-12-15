export type DomainErrorCode = "VALIDATION_ERROR" | "POLICY_VIOLATION";

/**
 * 领域层结构化异常（零外部依赖），由 Service / Route 层映射为语义化 HTTP 错误码
 */
export class DomainError extends Error {
  readonly code: DomainErrorCode;
  readonly field?: string;

  constructor(code: DomainErrorCode, message: string, field?: string) {
    super(message);
    this.name = "DomainError";
    this.code = code;
    this.field = field;
  }
}
