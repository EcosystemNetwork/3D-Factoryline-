import { signinConfigured, startSignin } from "@/lib/auth";

export const runtime = "nodejs";

/** GET /api/auth/signin?returnTo=/ redirects to Sign in with Vercel. */
export async function GET(request: Request) {
  if (!signinConfigured()) {
    return Response.json(
      { error: "Sign in with Vercel is not configured. Set NEXT_PUBLIC_VERCEL_APP_CLIENT_ID, VERCEL_APP_CLIENT_SECRET, and SESSION_SECRET." },
      { status: 503 },
    );
  }
  const returnTo = new URL(request.url).searchParams.get("returnTo");
  const { location, setCookie } = startSignin(request, returnTo ?? "/");
  return new Response(null, { status: 302, headers: { location, "set-cookie": setCookie } });
}
