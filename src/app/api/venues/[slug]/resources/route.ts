import { jsonError, jsonSuccess } from "@/lib/auth";
import { searchVenueResources, ServiceError } from "@/services/venueTreeService";

export async function GET(
  request: Request,
  context: { params: Promise<{ slug: string }> },
) {
  const { slug } = await context.params;
  const { searchParams } = new URL(request.url);
  const nodePath = searchParams.get("nodePath");
  const rawFiltersParam = searchParams.get("filters");
  const onlyAvailable = searchParams.get("onlyAvailable") === "true";

  let rawFilters: unknown = undefined;
  if (rawFiltersParam !== null && rawFiltersParam.trim() !== "") {
    try {
      rawFilters = JSON.parse(rawFiltersParam);
    } catch {
      return jsonError(400, "VALIDATION_ERROR", "filters 查询参数必须为合法 JSON 字符串");
    }
  }

  try {
    const data = await searchVenueResources({
      venueSlug: slug,
      nodePath,
      rawFilters,
      onlyAvailable,
    });
    return jsonSuccess(data, 200);
  } catch (error) {
    if (error instanceof ServiceError) {
      return jsonError(error.status, error.code, error.message, error.details);
    }
    return jsonError(500, "INTERNAL_ERROR", "检索场馆资源失败");
  }
}
