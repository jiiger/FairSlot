import { jsonError, jsonSuccess, requireAuth } from "@/lib/auth";
import { getDbClock } from "@/lib/clock";
import { getUserCreditLedger, ServiceError } from "@/services";

export async function GET(request: Request) {
  const auth = await requireAuth(request);
  if (!auth.ok) {
    return auth.response;
  }

  try {
    const clock = await getDbClock();
    const data = await getUserCreditLedger({
      userId: auth.user.id,
      now: clock.now(),
    });
    return jsonSuccess(data, 200);
  } catch (error) {
    if (error instanceof ServiceError) {
      return jsonError(error.status, error.code, error.message, error.details);
    }
    return jsonError(500, "INTERNAL_ERROR", "读取信用账本失败");
  }
}
