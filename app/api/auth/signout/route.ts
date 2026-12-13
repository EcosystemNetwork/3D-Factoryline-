import { cookie, SESSION_COOKIE } from "@/lib/auth";

export async function POST() {
  return new Response(null, { status: 204, headers: { "set-cookie": cookie(SESSION_COOKIE, "", 0) } });
}
