import { GREENWOOD_UNIVERSE } from "@/lib/backlog";

const ID = /^[0-9a-f-]{36}$/i;

export async function GET(request: Request) {
  const entityId = new URL(request.url).searchParams.get("entityId") ?? "";
  if (!ID.test(entityId)) return Response.json({ error: "Unknown character." }, { status: 400 });
  const base = (process.env.LOAR_API_BASE_URL || "https://api.loar.fun").replace(/\/$/, "");
  const input = encodeURIComponent(JSON.stringify({ "0": { entityId, universeAddress: GREENWOOD_UNIVERSE } }));
  const listed = await fetch(`${base}/trpc/entities.get?batch=1&input=${input}`, { cache: "no-store" });
  if (!listed.ok) return Response.json({ error: "LOAR did not return this character." }, { status: 502 });
  const body = (await listed.json()) as Array<{ result?: { data?: { metadata?: { modelUrl?: string; model3d?: { glbUrl?: string }; puppet?: { riggedModelUrl?: string } } } } }>;
  const meta = body[0]?.result?.data?.metadata;
  const modelUrl = meta?.puppet?.riggedModelUrl || meta?.modelUrl || meta?.model3d?.glbUrl;
  if (!modelUrl) return Response.json({ error: "This character has no GLB on LOAR." }, { status: 404 });
  let target: URL;
  try {
    target = new URL(modelUrl);
  } catch {
    return Response.json({ error: "Model URL was not usable." }, { status: 502 });
  }
  if (target.protocol !== "https:" || !target.hostname.endsWith("firebasestorage.googleapis.com")) {
    return Response.json({ error: "Model host is not the LOAR file store." }, { status: 502 });
  }
  const file = await fetch(target, { cache: "no-store" });
  if (!file.ok || !file.body) return Response.json({ error: "Model download failed." }, { status: 502 });
  const length = Number(file.headers.get("content-length") ?? 0);
  if (length > 20_000_000) return Response.json({ error: "Model is over 20MB." }, { status: 413 });
  return new Response(file.body, {
    headers: {
      "Content-Type": "model/gltf-binary",
      "Content-Disposition": `attachment; filename="${entityId}.glb"`,
    },
  });
}
