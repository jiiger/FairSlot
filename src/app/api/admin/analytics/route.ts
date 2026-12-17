import { jsonError, jsonSuccess, requireAdmin } from "@/lib/auth";
import { getDbClock } from "@/lib/clock";
import { getVenueAnalytics, ServiceError } from "@/services";

export async function GET(request: Request) {
  const auth = await requireAdmin(request);
  if (!auth.ok) {
    return auth.response;
  }

  const { searchParams } = new URL(request.url);
  const rawQuery: Record<string, string | undefined> = {
    venueId: searchParams.get("venueId") ?? undefined,
    venueSlug: searchParams.get("venueSlug") ?? undefined,
    days: searchParams.get("days") ?? undefined,
    endDate: searchParams.get("endDate") ?? undefined,
  };

  try {
    const clock = await getDbClock();
    const data = await getVenueAnalytics({
      rawQuery,
      now: clock.now(),
    });
    return jsonSuccess(data, 200);
  } catch (error) {
    if (error instanceof ServiceError) {
      return jsonError(error.status, error.code, error.message, error.details);
    }
    return jsonError(500, "INTERNAL_ERROR", "获取经营分析看板数据失败");
  }
}
