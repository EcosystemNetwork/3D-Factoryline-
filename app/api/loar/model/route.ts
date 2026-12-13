import { LoarModelError, MAX_GLB_BYTES, loarModel } from "@/lib/loar-model";

export async function GET(request: Request) {
  const entityId = new URL(request.url).searchParams.get("entityId") ?? "";
  let target: URL;
  try {
    target = (await loarModel(entityId)).url;
  } catch (error) {
    const status = error instanceof LoarModelError ? error.status : 502;
    const message = error instanceof Error ? error.message : "LOAR lookup failed.";
    return Response.json({ error: message }, { status });
  }
  const file = await fetch(target, { cache: "no-store" });
  if (!file.ok || !file.body) return Response.json({ error: "Model download failed." }, { status: 502 });
  const length = Number(file.headers.get("content-length") ?? 0);
  if (length > MAX_GLB_BYTES) return Response.json({ error: "Model is over 20MB." }, { status: 413 });
  return new Response(file.body, {
    headers: {
      "Content-Type": "model/gltf-binary",
      "Content-Disposition": `attachment; filename="${entityId}.glb"`,
    },
  });
}
