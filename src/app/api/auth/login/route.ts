import {
  jsonError,
  jsonSuccess,
  setSessionCookie,
  signSessionToken,
  toSafeUserDto,
  verifyPassword,
} from "@/lib/auth";
import { getDbClock } from "@/lib/clock";
import { LoginInputSchema } from "@/lib/contracts";
import { prisma } from "@/lib/prisma";

const INVALID_CREDENTIALS_MESSAGE = "邮箱或密码错误";

export async function POST(request: Request) {
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonError(400, "VALIDATION_ERROR", "请求体必须为合法 JSON");
  }

  const parsed = LoginInputSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonError(400, "VALIDATION_ERROR", "登录参数校验失败", parsed.error.flatten());
  }

  const user = await prisma.user.findUnique({
    where: { email: parsed.data.email },
    select: {
      id: true,
      email: true,
      name: true,
      role: true,
      creditScore: true,
      bannedUntil: true,
      passwordHash: true,
    },
  });

  if (!user) {
    return jsonError(401, "UNAUTHORIZED", INVALID_CREDENTIALS_MESSAGE);
  }

  const passwordValid = await verifyPassword(parsed.data.password, user.passwordHash);
  if (!passwordValid) {
    return jsonError(401, "UNAUTHORIZED", INVALID_CREDENTIALS_MESSAGE);
  }

  const token = await signSessionToken({ sub: user.id, role: user.role });
  const clock = await getDbClock();
  const response = jsonSuccess(
    { user: toSafeUserDto(user), serverNow: clock.now().toISOString() },
    200,
  );
  setSessionCookie(response, token);
  return response;
}
