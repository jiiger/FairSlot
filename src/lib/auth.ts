import { createHash, timingSafeEqual } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import { SignJWT, jwtVerify } from "jose";
import { NextResponse } from "next/server";
import {
  SessionPayloadSchema,
  createApiError,
  createApiSuccess,
  type ApiErrorCode,
  type SafeUserDto,
  type SessionPayload,
  type UserRole,
} from "./contracts";
import { prisma } from "./prisma";

export const SESSION_COOKIE_NAME = "fairslot_session" as const;
export const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 7; // 7 天
export const JWT_ISSUER = "fairslot" as const;
export const JWT_AUDIENCE = "fairslot-web" as const;
export const MIN_JWT_SECRET_LENGTH = 16;
export const BCRYPT_SALT_ROUNDS = 10;

/**
 * 显式安全投影：从数据库查询层杜绝读取 passwordHash
 */
export const SAFE_USER_SELECT = {
  id: true,
  email: true,
  name: true,
  role: true,
  creditScore: true,
  bannedUntil: true,
} as const;

export interface SafeUserDbRecord {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  creditScore: number;
  bannedUntil: Date | null;
}

export type AuthDbClient = Pick<PrismaClient | Prisma.TransactionClient, "user">;

export type AuthGuardResult =
  | { ok: true; user: SafeUserDto }
  | { ok: false; response: NextResponse };

export type GuardCheckResult =
  | { ok: true }
  | { ok: false; response: NextResponse };

export function jsonSuccess<T>(data: T, status = 200): NextResponse {
  return NextResponse.json(createApiSuccess(data), { status });
}

export function jsonError(
  status: number,
  code: ApiErrorCode,
  message: string,
  details?: unknown,
): NextResponse {
  return NextResponse.json(createApiError(code, message, details), { status });
}

export function toSafeUserDto(record: SafeUserDbRecord): SafeUserDto {
  return {
    id: record.id,
    email: record.email,
    name: record.name,
    role: record.role,
    creditScore: record.creditScore,
    bannedUntil: record.bannedUntil ? record.bannedUntil.toISOString() : null,
  };
}

export async function hashPassword(plainPassword: string): Promise<string> {
  return bcrypt.hash(plainPassword, BCRYPT_SALT_ROUNDS);
}

export async function verifyPassword(
  plainPassword: string,
  passwordHash: string,
): Promise<boolean> {
  return bcrypt.compare(plainPassword, passwordHash);
}

/**
 * 经由 SHA-256 摘要做常量时间比对，避免长度与时序侧信道泄露
 */
export function timingSafeStringEqual(left: string, right: string): boolean {
  const leftDigest = createHash("sha256").update(left, "utf8").digest();
  const rightDigest = createHash("sha256").update(right, "utf8").digest();
  return timingSafeEqual(leftDigest, rightDigest);
}

function getJwtSecretBytes(explicitSecret?: string): Uint8Array {
  const raw = explicitSecret ?? process.env.JWT_SECRET;
  if (!raw || raw.length < MIN_JWT_SECRET_LENGTH) {
    throw new Error(
      `JWT_SECRET 未配置或长度不足 ${MIN_JWT_SECRET_LENGTH} 位，请检查环境变量。`,
    );
  }
  return new TextEncoder().encode(raw);
}

export async function signSessionToken(
  payload: SessionPayload,
  options?: { secret?: string; expiresIn?: string | number },
): Promise<string> {
  const secretBytes = getJwtSecretBytes(options?.secret);
  return new SignJWT({ role: payload.role })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(JWT_ISSUER)
    .setAudience(JWT_AUDIENCE)
    .setSubject(payload.sub)
    .setIssuedAt()
    .setExpirationTime(options?.expiresIn ?? `${SESSION_MAX_AGE_SECONDS}s`)
    .sign(secretBytes);
}

export async function verifySessionToken(
  token: string,
  options?: { secret?: string },
): Promise<SessionPayload | null> {
  if (!token) {
    return null;
  }
  try {
    const secretBytes = getJwtSecretBytes(options?.secret);
    const { payload } = await jwtVerify(token, secretBytes, {
      algorithms: ["HS256"],
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
    });
    const parsed = SessionPayloadSchema.safeParse({
      sub: payload.sub,
      role: payload.role,
    });
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function getSessionCookieOptions(isProd = process.env.NODE_ENV === "production") {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    path: "/",
    secure: isProd,
    maxAge: SESSION_MAX_AGE_SECONDS,
  };
}

export function setSessionCookie(response: NextResponse, token: string): void {
  response.cookies.set(SESSION_COOKIE_NAME, token, getSessionCookieOptions());
}

export function clearSessionCookie(response: NextResponse): void {
  response.cookies.set(SESSION_COOKIE_NAME, "", {
    ...getSessionCookieOptions(),
    maxAge: 0,
  });
}

export function extractSessionTokenFromRequest(request: Request): string | null {
  // 优先兼容 NextRequest.cookies
  const maybeNextReq = request as Request & {
    cookies?: { get?: (name: string) => { value: string } | undefined };
  };
  const cookieFromApi = maybeNextReq.cookies?.get?.(SESSION_COOKIE_NAME)?.value;
  if (cookieFromApi) {
    return cookieFromApi;
  }

  const cookieHeader = request.headers.get("cookie");
  if (!cookieHeader) {
    return null;
  }

  for (const part of cookieHeader.split(";")) {
    const trimmed = part.trim();
    const eqIndex = trimmed.indexOf("=");
    if (eqIndex <= 0) {
      continue;
    }
    const name = trimmed.slice(0, eqIndex).trim();
    if (name === SESSION_COOKIE_NAME) {
      const rawValue = trimmed.slice(eqIndex + 1).trim();
      try {
        return decodeURIComponent(rawValue);
      } catch {
        return null;
      }
    }
  }
  return null;
}

/**
 * 守卫 1：校验有效登录态并实时读取脱敏用户资料（BR-AUTH-02）
 */
export async function requireAuth(
  request: Request,
  options?: { db?: AuthDbClient; secret?: string },
): Promise<AuthGuardResult> {
  const token = extractSessionTokenFromRequest(request);
  if (!token) {
    return { ok: false, response: jsonError(401, "UNAUTHORIZED", "请先登录后再继续操作") };
  }

  const payload = await verifySessionToken(token, { secret: options?.secret });
  if (!payload) {
    return { ok: false, response: jsonError(401, "UNAUTHORIZED", "登录态已失效，请重新登录") };
  }

  const db = options?.db ?? prisma;
  const user = await db.user.findUnique({
    where: { id: payload.sub },
    select: SAFE_USER_SELECT,
  });

  if (!user) {
    return { ok: false, response: jsonError(401, "UNAUTHORIZED", "账号不存在或登录态已失效") };
  }

  return { ok: true, user: toSafeUserDto(user) };
}

/**
 * 守卫 2：校验已登录且角色为 ADMIN（BR-AUTH-04）
 */
export async function requireAdmin(
  request: Request,
  options?: { db?: AuthDbClient; secret?: string },
): Promise<AuthGuardResult> {
  const auth = await requireAuth(request, options);
  if (!auth.ok) {
    return auth;
  }
  if (auth.user.role !== "ADMIN") {
    return { ok: false, response: jsonError(403, "FORBIDDEN", "需要管理员权限") };
  }
  return auth;
}

/**
 * 守卫 3a：校验演示切换总开关是否开启（BR-AUTH-05）
 */
export function requireDemoSwitchEnabled(
  env: Record<string, string | undefined> = process.env,
): GuardCheckResult {
  if (env.ENABLE_DEMO_SWITCH !== "true") {
    return { ok: false, response: jsonError(403, "FORBIDDEN", "演示功能未开启") };
  }
  return { ok: true };
}

/**
 * 守卫 3b：高危演示接口双重门禁（ENABLE_DEMO_SWITCH + x-demo-pin，BR-AUTH-05）
 */
export function requireDemoPin(
  request: Request,
  env: Record<string, string | undefined> = process.env,
): GuardCheckResult {
  const switchCheck = requireDemoSwitchEnabled(env);
  if (!switchCheck.ok) {
    return switchCheck;
  }

  const expectedPin = env.DEMO_PIN?.trim();
  const providedPin = request.headers.get("x-demo-pin")?.trim();
  if (!expectedPin || !providedPin || !timingSafeStringEqual(providedPin, expectedPin)) {
    return {
      ok: false,
      response: jsonError(403, "DEMO_PIN_REQUIRED", "演示口令缺失或错误"),
    };
  }
  return { ok: true };
}

/**
 * 守卫 4：定时清扫接口独立 Bearer 鉴权（BR-AUTH-06）
 */
export function requireCronSecret(
  request: Request,
  env: Record<string, string | undefined> = process.env,
): GuardCheckResult {
  const expectedSecret = env.CRON_SECRET?.trim();
  const authHeader = request.headers.get("authorization");
  if (!expectedSecret || !authHeader || !authHeader.startsWith("Bearer ")) {
    return { ok: false, response: jsonError(401, "UNAUTHORIZED", "无效的定时任务凭证") };
  }

  const providedToken = authHeader.slice("Bearer ".length).trim();
  if (!providedToken || !timingSafeStringEqual(providedToken, expectedSecret)) {
    return { ok: false, response: jsonError(401, "UNAUTHORIZED", "无效的定时任务凭证") };
  }
  return { ok: true };
}
