import { jsonSuccess, requireAuth } from "@/lib/auth";
import { getDbClock } from "@/lib/clock";

export async function GET(request: Request) {
  const auth = await requireAuth(request);
  if (!auth.ok) {
    return auth.response;
  }
  const clock = await getDbClock();
  return jsonSuccess(
    {
      user: auth.user,
      serverNow: clock.now().toISOString(),
    },
    200,
  );
}
