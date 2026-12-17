import { jsonError, jsonSuccess, requireDemoPin } from "@/lib/auth";
import { advanceDemoClock, ServiceError } from "@/services";

export async function POST(request: Request) {
  const pinGuard = requireDemoPin(request);
  if (!pinGuard.ok) {
    return pinGuard.response;
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonError(400, "VALIDATION_ERROR", "请求体必须为合法 JSON");
  }

  try {
    const data = await advanceDemoClock({ rawBody });
    return jsonSuccess(data, 200);
  } catch (error) {
    if (error instanceof ServiceError) {
      return jsonError(error.status, error.code, error.message, error.details);
    }
    return jsonError(500, "INTERNAL_ERROR", "快进虚拟时钟失败");
  }
}
