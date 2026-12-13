import { getIdentity } from "../../../../cursor/identity.js";
import { runWrenFitInSandbox } from "@/lib/sandbox-fit";

export const runtime = "nodejs";
export const maxDuration = 800;

let busy = false;

export async function POST(request: Request) {
  const identity = await getIdentity(request);
  if (!identity.verified) {
    return Response.json({ error: "Sign in to start a Vercel Sandbox." }, { status: 401 });
  }
  if (busy) {
    return Response.json({ error: "A sandbox fit check is already running." }, { status: 409 });
  }
  busy = true;
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: unknown) => {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
      };
      try {
        const result = await runWrenFitInSandbox((line) => send({ type: "log", line }));
        send({ type: "done", result });
      } catch (error) {
        const line = error instanceof Error ? error.message : "Sandbox stream failed";
        send({ type: "log", line });
        send({
          type: "done",
          result: { ok: false, backend: "local", sandboxId: null, reason: line, durationMs: 0 },
        });
      } finally {
        busy = false;
        controller.close();
      }
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
