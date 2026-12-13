import { getIdentity } from "../../../../cursor/identity.js";
import { readLimits } from "@/lib/limits";
import { downloadLoarGlb, ENTITY_ID } from "@/lib/loar-model";
import { runFitInSandbox, runWrenFitInSandbox, type FitRunResult } from "@/lib/sandbox-fit";

export const runtime = "nodejs";
export const maxDuration = 300; // Vercel Hobby cap; Pro allows up to 800

/** Sandboxes this server instance is running. Hobby allows 10 concurrent sandboxes per account. */
let running = 0;

/**
 * POST {} runs Wren's stand-in GLB.
 * POST { jobId } downloads that Greenwood character's rigged GLB from LOAR, equips a bow, and fit-checks it.
 * Streams log lines and a final result as server-sent events.
 */
export async function POST(request: Request) {
  const identity = await getIdentity(request);
  if (!identity.verified) {
    return Response.json({ error: "Sign in to start a Vercel Sandbox." }, { status: 401 });
  }
  const body = (await request.json().catch(() => null)) as { jobId?: string } | null;
  const jobId = body?.jobId?.trim() || null;
  if (jobId && !ENTITY_ID.test(jobId)) return Response.json({ error: "Unknown character." }, { status: 400 });
  const cap = Math.min(readLimits().maxConcurrency, readLimits().sandboxHobbyCap);
  if (running >= cap) {
    return Response.json({ error: `${running} sandbox fit checks are already running (cap ${cap}).`, retryAfterMs: 5000 }, { status: 429 });
  }
  running += 1;
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      // The browser may disconnect (Stop, reload). The sandbox run still finishes and cleans up.
      let open = true;
      const send = (event: unknown) => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        } catch {
          open = false;
        }
      };
      const log = (line: string) => send({ type: "log", line });
      try {
        let result: FitRunResult;
        if (jobId) {
          log("Downloading the rigged GLB from LOAR.");
          const model = await downloadLoarGlb(jobId, log);
          result = await runFitInSandbox({ name: model.name, glb: model.glb, equip: true }, log);
        } else {
          result = await runWrenFitInSandbox(log);
        }
        send({ type: "done", result });
      } catch (error) {
        const line = error instanceof Error ? error.message : "Sandbox stream failed";
        log(line);
        send({
          type: "done",
          result: { ok: false, backend: "local", sandboxId: null, reason: line, durationMs: 0, report: null, renders: null },
        });
      } finally {
        running -= 1;
        if (open) controller.close();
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
