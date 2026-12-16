import { jsonError, jsonSuccess, requireAuth } from "@/lib/auth";
import { getDbClock } from "@/lib/clock";
import {
  createReservation,
  listUserReservations,
  listVenueActiveReservations,
  ServiceError,
} from "@/services";

export async function GET(request: Request) {
  const auth = await requireAuth(request);
  if (!auth.ok) {
    return auth.response;
  }

  const { searchParams } = new URL(request.url);
  const scope = searchParams.get("scope") ?? "mine";
  const venueId = searchParams.get("venueId");
  const demoSelfCheckInEnabled = process.env.ENABLE_DEMO_SWITCH === "true";

  if (scope !== "mine" && scope !== "venue") {
    return jsonError(400, "VALIDATION_ERROR", "scope 仅支持 mine 或 venue");
  }

  try {
    const clock = await getDbClock();
    if (scope === "venue") {
      if (auth.user.role !== "ADMIN") {
        return jsonError(403, "FORBIDDEN", "需要管理员权限方可查看场馆活跃预约列表");
      }
      if (!venueId || venueId.trim() === "") {
        return jsonError(400, "VALIDATION_ERROR", "scope=venue 时必须提供 venueId");
      }
      const data = await listVenueActiveReservations({
        venueId: venueId.trim(),
        now: clock.now(),
        demoSelfCheckInEnabled,
      });
      return jsonSuccess(data, 200);
    }

    const data = await listUserReservations({
      userId: auth.user.id,
      now: clock.now(),
      demoSelfCheckInEnabled,
    });
    return jsonSuccess(data, 200);
  } catch (error) {
    if (error instanceof ServiceError) {
      return jsonError(error.status, error.code, error.message, error.details);
    }
    return jsonError(500, "INTERNAL_ERROR", "读取预约列表失败");
  }
}

export async function POST(request: Request) {
  const auth = await requireAuth(request);
  if (!auth.ok) {
    return auth.response;
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonError(400, "VALIDATION_ERROR", "请求体必须为合法 JSON");
  }

  try {
    const clock = await getDbClock();
    const data = await createReservation({
      userId: auth.user.id,
      rawBody,
      now: clock.now(),
    });
    return jsonSuccess(data, 201);
  } catch (error) {
    if (error instanceof ServiceError) {
      return jsonError(error.status, error.code, error.message, error.details);
    }
    return jsonError(500, "INTERNAL_ERROR", "创建预约失败");
  }
}
