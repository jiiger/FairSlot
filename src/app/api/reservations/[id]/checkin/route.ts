import { jsonError, jsonSuccess, requireAuth, requireDemoSwitchEnabled } from "@/lib/auth";
import { getDbClock } from "@/lib/clock";
import { selfCheckInReservation, ServiceError } from "@/services";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const switchGuard = requireDemoSwitchEnabled();
  if (!switchGuard.ok) {
    return switchGuard.response;
  }

  const auth = await requireAuth(request);
  if (!auth.ok) {
    return auth.response;
  }

  const { id } = await context.params;

  try {
    const clock = await getDbClock();
    const data = await selfCheckInReservation({
      reservationId: id,
      userId: auth.user.id,
      now: clock.now(),
      demoSwitchEnabled: process.env.ENABLE_DEMO_SWITCH === "true",
    });
    return jsonSuccess(data, 200);
  } catch (error) {
    if (error instanceof ServiceError) {
      return jsonError(error.status, error.code, error.message, error.details);
    }
    return jsonError(500, "INTERNAL_ERROR", "自助核销签到失败");
  }
}
