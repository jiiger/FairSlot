import {
  jsonError,
  jsonSuccess,
  requireDemoSwitchEnabled,
  SAFE_USER_SELECT,
  setSessionCookie,
  signSessionToken,
  toSafeUserDto,
} from "@/lib/auth";
import { getDbClock } from "@/lib/clock";
import { DemoSwitchInputSchema } from "@/lib/contracts";
import { prisma } from "@/lib/prisma";

export async function POST(request: Request) {
  const switchGuard = requireDemoSwitchEnabled();
  if (!switchGuard.ok) {
    return switchGuard.response;
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonError(400, "VALIDATION_ERROR", "请求体必须为合法 JSON");
  }

  const parsed = DemoSwitchInputSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonError(400, "VALIDATION_ERROR", "仅允许切换预设演示账号", parsed.error.flatten());
  }

  const user = await prisma.user.findUnique({
    where: { id: parsed.data.userId },
    select: SAFE_USER_SELECT,
  });

  if (!user) {
    return jsonError(404, "NOT_FOUND", "预设演示账号尚未初始化，请先执行种子脚本");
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
