import { jsonError, jsonSuccess, requireDemoSwitchEnabled } from "@/lib/auth";
import { getDemoClockStatus, ServiceError } from "@/services";

export async function GET() {
  const switchGuard = requireDemoSwitchEnabled();
  if (!switchGuard.ok) {
    return switchGuard.response;
  }

  try {
    const data = await getDemoClockStatus();
    return jsonSuccess(data, 200);
  } catch (error) {
    if (error instanceof ServiceError) {
      return jsonError(error.status, error.code, error.message, error.details);
    }
    return jsonError(500, "INTERNAL_ERROR", "读取虚拟时钟状态失败");
  }
}
