import { jsonError, jsonSuccess, requireAdmin } from "@/lib/auth";
import { listVenues, ServiceError } from "@/services/venueTreeService";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const includeInactive = searchParams.get("includeInactive") === "true";

  if (includeInactive) {
    const adminResult = await requireAdmin(request);
    if (!adminResult.ok) {
      return adminResult.response;
    }
  }

  try {
    const data = await listVenues({ includeInactive });
    return jsonSuccess(data, 200);
  } catch (error) {
    if (error instanceof ServiceError) {
      return jsonError(error.status, error.code, error.message, error.details);
    }
    return jsonError(500, "INTERNAL_ERROR", "获取场馆列表失败");
  }
}
