import { getIdentity } from "../../../cursor/identity.js";
import { readLimits } from "@/lib/limits";

export async function POST(request: Request) {
  const identity = await getIdentity(request);
  if (!identity.verified) return Response.json({ error: "Sign in required." }, { status: 401 });
  if (!process.env.BOARD_TOKEN && !process.env.VERCEL_OIDC_TOKEN) {
    return Response.json({
      created: false,
      reason: "Vercel Board uses the deployment OIDC token, or BOARD_TOKEN. The on-page queue is the demo board.",
    });
  }
  const body = (await request.json().catch(() => null)) as { names?: string[] } | null;
  const names = (body?.names ?? []).map((name) => name.slice(0, 180)).slice(0, readLimits().maxConcurrency);
  if (!names.length) return Response.json({ error: "No task names." }, { status: 400 });
  const { board } = await import("@vercel/board");
  const team = board().as("greenwood");
  const tasks = await team.tasks.createMany(
    "greenwood",
    names.map((name, index) => ({
      key: `job${index}`,
      text: name,
      labels: { factory: "greenwood", step: "fit" },
    })),
  );
  return Response.json({ created: true, count: tasks.length });
}
