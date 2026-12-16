import { jsonError, jsonSuccess, requireAuth } from "@/lib/auth";
import { getDbClock } from "@/lib/clock";
import { cancelWaitlistEntry, ServiceError } from "@/services";

export async function DELETE(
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
    const data = await cancelWaitlistEntry({
      waitlistId: id,
      userId: auth.user.id,
      now: clock.now(),
    });
    return jsonSuccess(data, 200);
  } catch (error) {
    if (error instanceof ServiceError) {
      return jsonError(error.status, error.code, error.message, error.details);
    }
    return jsonError(500, "INTERNAL_ERROR", "取消候补排队失败");
  }
}
