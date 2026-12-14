import { z } from "zod";
import { UserRoleSchema } from "./credit";

export const ApiErrorCodeSchema = z.enum([
  "VALIDATION_ERROR",
  "UNAUTHORIZED",
  "FORBIDDEN",
  "CREDIT_INSUFFICIENT",
  "USER_BANNED",
  "DEMO_PIN_REQUIRED",
  "NOT_FOUND",
  "SLOT_CONFLICT",
  "RESERVATION_OVERLAP",
  "DUPLICATE_WAITLIST",
  "STATE_TRANSITION_INVALID",
  "CONCURRENT_MODIFICATION",
  "QUOTA_EXCEEDED",
  "POLICY_VIOLATION",
  "RESOURCE_UNAVAILABLE",
  "INTERNAL_ERROR",
]);

export type ApiErrorCode = z.infer<typeof ApiErrorCodeSchema>;

export const ApiErrorBodySchema = z.object({
  code: ApiErrorCodeSchema,
  message: z.string().min(1),
  details: z.unknown().optional(),
});

export type ApiErrorBody = z.infer<typeof ApiErrorBodySchema>;

export const ApiErrorResponseSchema = z.object({
  ok: z.literal(false),
  error: ApiErrorBodySchema,
});

export type ApiErrorResponse = z.infer<typeof ApiErrorResponseSchema>;

export interface ApiSuccessResponse<T> {
  ok: true;
  data: T;
}

export type ApiResponse<T> = ApiSuccessResponse<T> | ApiErrorResponse;

export function createApiSuccess<T>(data: T): ApiSuccessResponse<T> {
  return { ok: true, data };
}

export function createApiError(
  code: ApiErrorCode,
  message: string,
  details?: unknown,
): ApiErrorResponse {
  return {
    ok: false,
    error: details === undefined ? { code, message } : { code, message, details },
  };
}

/**
 * 脱敏后的用户信息 DTO（严禁对外暴露 passwordHash）
 */
export const SafeUserDtoSchema = z.object({
  id: z.string().min(1),
  email: z.email(),
  name: z.string().min(1),
  role: UserRoleSchema,
  creditScore: z.number().int().min(0).max(100),
  bannedUntil: z.string().datetime().nullable(),
});

export type SafeUserDto = z.infer<typeof SafeUserDtoSchema>;
