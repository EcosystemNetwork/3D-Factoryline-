import { requireOwner } from "@/lib/owner";
import { startBacklogWorkstream } from "@/lib/factory";
import { ENTITY_ID } from "@/lib/loar-model";

const MAX_JOBS = 50;

/**
 * Starts a Factory workstream on the owner's environment or computer.
 * The title and brief are built here, never taken from the request: the caller can only pick
 * which Greenwood character ids the agent works on.
 */
export async function POST(request: Request) {
  const owner = await requireOwner(request);
  if (!owner.ok) return owner.response;
  const body = (await request.json().catch(() => null)) as { jobIds?: unknown } | null;
  const raw = Array.isArray(body?.jobIds) ? body.jobIds : [];
  const jobIds = [...new Set(raw.filter((id): id is string => typeof id === "string" && ENTITY_ID.test(id)))].slice(0, MAX_JOBS);
  const brief = jobIds.length
    ? `Fit-check these Greenwood characters, which still lack a mesh or gear. LOAR entity ids: ${jobIds.join(", ")}.`
    : "Fit-check Greenwood characters that still lack a mesh or gear.";
  const result = await startBacklogWorkstream("Greenwood backlog", brief);
  return Response.json(result);
}
