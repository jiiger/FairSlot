import { jsonError, jsonSuccess, requireAdmin } from "@/lib/auth";
import { getDbClock } from "@/lib/clock";
import { executeSpaceNodeMaintenance, ServiceError } from "@/services";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireAdmin(request);
  if (!auth.ok) {
    return auth.response;
  }

  const { id } = await context.params;

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonError(400, "VALIDATION_ERROR", "请求体必须为合法 JSON");
  }

  try {
    const clock = await getDbClock();
    const data = await executeSpaceNodeMaintenance({
      spaceNodeId: id,
      rawBody,
      now: clock.now(),
    });
    return jsonSuccess(data, 200);
  } catch (error) {
    if (error instanceof ServiceError) {
      return jsonError(error.status, error.code, error.message, error.details);
    }
    return jsonError(500, "INTERNAL_ERROR", "执行空间节点维护操作失败");
  }
}
