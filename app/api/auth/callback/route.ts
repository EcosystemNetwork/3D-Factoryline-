import { cookie, FLOW_COOKIE, finishSignin } from "@/lib/auth";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    const { setCookie, returnTo } = await finishSignin(request);
    const headers = new Headers({ location: returnTo });
    headers.append("set-cookie", setCookie);
    headers.append("set-cookie", cookie(FLOW_COOKIE, "", 0));
    return new Response(null, { status: 302, headers });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Sign-in failed.";
    return new Response(null, { status: 302, headers: { location: `/?signin_error=${encodeURIComponent(message)}` } });
  }
}
