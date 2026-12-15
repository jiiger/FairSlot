import { jsonError, jsonSuccess } from "@/lib/auth";
import { getVenueTree, ServiceError } from "@/services/venueTreeService";

export async function GET(
  _request: Request,
  context: { params: Promise<{ slug: string }> },
) {
  const { slug } = await context.params;

  try {
    const data = await getVenueTree(slug);
    return jsonSuccess(data, 200);
  } catch (error) {
    if (error instanceof ServiceError) {
      return jsonError(error.status, error.code, error.message, error.details);
    }
    return jsonError(500, "INTERNAL_ERROR", "获取场馆空间树失败");
  }
}
