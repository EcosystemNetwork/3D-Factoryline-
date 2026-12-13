import { getIdentity, signinConfigured } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const identity = await getIdentity(request);
  return Response.json({ configured: signinConfigured(), identity });
}
