import { jsonError, jsonSuccess, requireAuth } from "@/lib/auth";
import { getDbClock } from "@/lib/clock";
import { getVenueFloorLayout, ServiceError } from "@/services";

function parseOptionalInt(raw: string | null): number | null {
  if (raw === null || raw.trim() === "") return null;
  const num = Number(raw);
  if (!Number.isInteger(num) || num < 0) {
    throw new ServiceError(400, "VALIDATION_ERROR", "时段槽位参数必须为非负整数");
  }
  return num;
}

export async function GET(
  request: Request,
  context: { params: Promise<{ slug: string }> },
) {
  const { slug } = await context.params;
  const { searchParams } = new URL(request.url);

  try {
    const startSlot = parseOptionalInt(searchParams.get("startSlot"));
    const endSlot = parseOptionalInt(searchParams.get("endSlot"));
    const [clock, auth] = await Promise.all([getDbClock(), requireAuth(request)]);

    const data = await getVenueFloorLayout({
      venueSlug: slug,
      spaceNodeId: searchParams.get("spaceNodeId"),
      nodePath: searchParams.get("nodePath"),
      date: searchParams.get("date"),
      startSlot,
      endSlot,
      currentUserId: auth.ok ? auth.user.id : null,
      now: clock.now(),
    });

    return jsonSuccess(data, 200);
  } catch (error) {
    if (error instanceof ServiceError) {
      return jsonError(error.status, error.code, error.message, error.details);
    }
    return jsonError(500, "INTERNAL_ERROR", "获取场馆轻量平面图失败");
  }
}
