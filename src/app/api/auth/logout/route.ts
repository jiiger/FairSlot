import { clearSessionCookie, jsonSuccess } from "@/lib/auth";

export async function POST() {
  const response = jsonSuccess({ loggedOut: true as const }, 200);
  clearSessionCookie(response);
  return response;
}
