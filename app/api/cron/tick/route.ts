import { readLimits } from "@/lib/limits";

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (secret) {
    const header = request.headers.get("authorization") ?? "";
    if (header !== `Bearer ${secret}`) return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  const limits = readLimits();
  return Response.json({
    ok: true,
    limits,
    note: "Queue state lives in the open board. This tick does not start Tripo or Sandbox work.",
  });
}
