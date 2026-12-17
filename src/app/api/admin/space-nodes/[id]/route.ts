import { jsonError, jsonSuccess, requireAdmin } from "@/lib/auth";
import { ServiceError, updateSpaceNode } from "@/services";

export async function PATCH(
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
    const data = await updateSpaceNode({ spaceNodeId: id, rawBody });
    return jsonSuccess(data, 200);
  } catch (error) {
    if (error instanceof ServiceError) {
      return jsonError(error.status, error.code, error.message, error.details);
    }
    return jsonError(500, "INTERNAL_ERROR", "更新空间节点策略失败");
  }
}
