import { jsonError, jsonSuccess, requireAuth } from "@/lib/auth";
import { getDbClock } from "@/lib/clock";
import { confirmHoldingReservation, ServiceError } from "@/services";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireAuth(request);
  if (!auth.ok) {
    return auth.response;
  }

  const { id } = await context.params;

  try {
    const clock = await getDbClock();
    const data = await confirmHoldingReservation({
      reservationId: id,
      userId: auth.user.id,
      now: clock.now(),
    });
    return jsonSuccess(data, 200);
  } catch (error) {
    if (error instanceof ServiceError) {
      return jsonError(error.status, error.code, error.message, error.details);
    }
    return jsonError(500, "INTERNAL_ERROR", "确认候补预锁失败");
  }
}
