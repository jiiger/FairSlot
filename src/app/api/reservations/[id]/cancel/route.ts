import { jsonError, jsonSuccess, requireAuth } from "@/lib/auth";
import { getDbClock } from "@/lib/clock";
import { cancelReservation, ServiceError } from "@/services";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireAuth(request);
  if (!auth.ok) {
    return auth.response;
  }

  const { id } = await context.params;

  let rawBody: unknown = {};
  const text = await request.text();
  if (text.trim() !== "") {
    try {
      rawBody = JSON.parse(text);
    } catch {
      return jsonError(400, "VALIDATION_ERROR", "请求体必须为合法 JSON");
    }
  }

  try {
    const clock = await getDbClock();
    const data = await cancelReservation({
      reservationId: id,
      actorUserId: auth.user.id,
      actorRole: auth.user.role,
      rawBody,
      now: clock.now(),
    });
    return jsonSuccess(data, 200);
  } catch (error) {
    if (error instanceof ServiceError) {
      return jsonError(error.status, error.code, error.message, error.details);
    }
    return jsonError(500, "INTERNAL_ERROR", "取消预约失败");
  }
}
