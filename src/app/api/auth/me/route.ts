import { jsonSuccess, requireAuth } from "@/lib/auth";

export async function GET(request: Request) {
  const auth = await requireAuth(request);
  if (!auth.ok) {
    return auth.response;
  }
  return jsonSuccess({ user: auth.user }, 200);
}
