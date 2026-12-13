import { getIdentity } from "../../../../cursor/identity.js";
import { tripoRequest } from "@/lib/tripo";

export const runtime = "nodejs";
const TASK_ID = /^[0-9a-f-]{36}$/i;
let stamps: number[] = [];

function withinBudget(): boolean {
  const now = Date.now();
  stamps = stamps.filter((stamp) => now - stamp < 60_000);
  if (stamps.length >= 24) return false;
  stamps.push(now);
  return true;
}

export async function POST(request: Request) {
  const identity = await getIdentity(request);
  if (!identity.verified) return Response.json({ error: "Sign in to spend Tripo credits." }, { status: 401 });
  if (!withinBudget()) return Response.json({ error: "Tripo budget for this minute is used.", retryAfterMs: 5000 }, { status: 429 });
  const body = (await request.json().catch(() => null)) as { phase?: string; prompt?: string; taskId?: string } | null;
  const phase = body?.phase;
  const prompt = (body?.prompt ?? "").trim().slice(0, 500);
  const taskId = body?.taskId ?? "";
  if (taskId && !TASK_ID.test(taskId)) return Response.json({ error: "Bad task id." }, { status: 400 });
  try {
    if (phase === "poll") {
      const data = await tripoRequest(`/tasks/${taskId}`);
      return Response.json({ phase, status: data.status, progress: data.progress, taskId: data.task_id });
    }
    if (phase === "generate") {
      if (!prompt) return Response.json({ error: "Prompt required." }, { status: 400 });
      const data = await tripoRequest("/generation/text-to-model", { prompt, model: "v3.1-20260211", texture: false, pbr: false });
      return Response.json({ phase, taskId: data.task_id });
    }
    if (phase === "texture") {
      const data = await tripoRequest("/models/texture", { input: taskId, model: "v3.5-20260815", texture_prompt: { text: prompt || "worn leather" } });
      return Response.json({ phase, taskId: data.task_id });
    }
    if (phase === "rig") {
      const data = await tripoRequest("/animations/rig", { input: taskId, model: "v3.0-20260909", rig_type: "biped", spec: "mixamo", out_format: "glb" });
      return Response.json({ phase, taskId: data.task_id });
    }
    return Response.json({ error: "Unknown phase." }, { status: 400 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Tripo call failed";
    const status = message.includes("429") ? 429 : 502;
    return Response.json({ error: message, retryAfterMs: status === 429 ? 4000 : undefined }, { status });
  }
}
