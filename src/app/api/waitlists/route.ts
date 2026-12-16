import { jsonError, jsonSuccess, requireAuth } from "@/lib/auth";
import { getDbClock } from "@/lib/clock";
import { joinWaitlist, listUserWaitlists, ServiceError } from "@/services";

export async function GET(request: Request) {
  const auth = await requireAuth(request);
  if (!auth.ok) {
    return auth.response;
  }

  try {
    const clock = await getDbClock();
    const data = await listUserWaitlists({
      userId: auth.user.id,
      now: clock.now(),
    });
    return jsonSuccess(data, 200);
  } catch (error) {
    if (error instanceof ServiceError) {
      return jsonError(error.status, error.code, error.message, error.details);
    }
    return jsonError(500, "INTERNAL_ERROR", "读取候补队列失败");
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
    const data = await joinWaitlist({
      userId: auth.user.id,
      rawBody,
      now: clock.now(),
    });
    return jsonSuccess(data, 201);
  } catch (error) {
    if (error instanceof ServiceError) {
      return jsonError(error.status, error.code, error.message, error.details);
    }
    return jsonError(500, "INTERNAL_ERROR", "加入候补队列失败");
  }
}
