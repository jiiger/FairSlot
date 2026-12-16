import { jsonError, jsonSuccess, requireAuth } from "@/lib/auth";
import { getDbClock } from "@/lib/clock";
import { getResourceDayGrid, ServiceError } from "@/services";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const { searchParams } = new URL(request.url);
  const bookingDate = searchParams.get("date");

  try {
    const [clock, auth] = await Promise.all([getDbClock(), requireAuth(request)]);
    const data = await getResourceDayGrid({
      resourceId: id,
      bookingDate,
      userId: auth.ok ? auth.user.id : null,
      now: clock.now(),
    });
    return jsonSuccess(data, 200);
  } catch (error) {
    if (error instanceof ServiceError) {
      return jsonError(error.status, error.code, error.message, error.details);
    }
    return jsonError(500, "INTERNAL_ERROR", "读取资源单日时间网格失败");
  }
}
