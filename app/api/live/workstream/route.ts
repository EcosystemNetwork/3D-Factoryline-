import { getIdentity } from "../../../../cursor/identity.js";
import { startBacklogWorkstream } from "@/lib/factory";

export async function POST(request: Request) {
  const identity = await getIdentity(request);
  if (!identity.verified) return Response.json({ error: "Sign in required." }, { status: 401 });
  const body = (await request.json().catch(() => null)) as { title?: string; brief?: string } | null;
  const title = (body?.title ?? "Greenwood backlog").slice(0, 120);
  const brief = (body?.brief ?? "Fit-check Greenwood characters that still lack a mesh or gear.").slice(0, 4000);
  const result = await startBacklogWorkstream(title, brief);
  return Response.json(result);
}
