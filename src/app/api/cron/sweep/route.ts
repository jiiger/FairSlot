import { jsonError, jsonSuccess, requireCronSecret } from "@/lib/auth";
import { getDbClock } from "@/lib/clock";
import { ServiceError, sweepExpiredEntities } from "@/services";

async function handleCronSweep(request: Request) {
  const guard = requireCronSecret(request);
  if (!guard.ok) {
    return guard.response;
  }

  try {
    const clock = await getDbClock();
    const summary = await sweepExpiredEntities({
      now: clock.now(),
    });
    return jsonSuccess(summary, 200);
  } catch (error) {
    if (error instanceof ServiceError) {
      return jsonError(error.status, error.code, error.message, error.details);
    }
    return jsonError(500, "INTERNAL_ERROR", "定时清扫执行失败");
  }
}

export async function POST(request: Request) {
  return handleCronSweep(request);
}

export async function GET(request: Request) {
  return handleCronSweep(request);
}
