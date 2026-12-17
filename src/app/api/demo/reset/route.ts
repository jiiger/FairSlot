import { jsonError, jsonSuccess, requireDemoPin } from "@/lib/auth";
import { resetDemoEnvironment, ServiceError } from "@/services";

export async function POST(request: Request) {
  const pinGuard = requireDemoPin(request);
  if (!pinGuard.ok) {
    return pinGuard.response;
  }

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
    const data = await resetDemoEnvironment({ rawBody });
    return jsonSuccess(data, 200);
  } catch (error) {
    if (error instanceof ServiceError) {
      return jsonError(error.status, error.code, error.message, error.details);
    }
    return jsonError(500, "INTERNAL_ERROR", "一键重置演示数据失败");
  }
}
