// Runs one sandbox fit check from the terminal, the same code path as POST /api/sandbox/fit.
//   No argument:      Wren's stand-in GLB (already holds a bow).
//   A LOAR entity id: downloads that character's rigged GLB, runs equip.py (bow), then fit_check.py.
// Usage: node --env-file=.env.local --experimental-strip-types scripts/run-fit-sandbox.ts [entityId]
import { register } from "node:module";
import { mkdir, writeFile } from "node:fs/promises";

// lib/ uses extensionless relative imports (Next resolves them); teach Node to try ".ts".
register(
  "data:text/javascript," +
    encodeURIComponent(`
      export async function resolve(specifier, context, next) {
        try { return await next(specifier, context); }
        catch (error) {
          if (specifier.startsWith(".") && !/\\.[cm]?[jt]s$/.test(specifier)) return next(specifier + ".ts", context);
          throw error;
        }
      }`),
  import.meta.url,
);

const { downloadLoarGlb } = await import("../lib/loar-model.ts");
const { runFitInSandbox, runWrenFitInSandbox } = await import("../lib/sandbox-fit.ts");

const entityId = process.argv[2];
const log = (line: string) => console.log(line);
let result;
if (entityId) {
  log("Downloading the rigged GLB from LOAR.");
  const model = await downloadLoarGlb(entityId, log);
  log(`${model.name}: ${Math.round(model.glb.byteLength / 1024)} KB, rigged=${model.rigged}`);
  result = await runFitInSandbox({ name: model.name, glb: model.glb, equip: true }, log);
} else {
  result = await runWrenFitInSandbox(log);
}
await mkdir("fit-runs", { recursive: true });
const file = `fit-runs/${entityId ?? "wren"}-${Date.now()}.json`;
await writeFile(file, JSON.stringify(result, null, 2));
const report = result.report as { pass?: boolean; needsHuman?: boolean } | null;
console.log(`\nRESULT ok=${result.ok} backend=${result.backend} sandbox=${result.sandboxId} pass=${report?.pass} needsHuman=${report?.needsHuman}`);
console.log(`Saved ${file}`);
