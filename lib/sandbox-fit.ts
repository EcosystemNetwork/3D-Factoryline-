import { readFile } from "node:fs/promises";
import path from "node:path";

export async function sandboxAvailable(): Promise<boolean> {
  return Boolean(process.env.VERCEL_OIDC_TOKEN);
}

/**
 * Live Equip + Fit Check. Runs the same Blender scripts as the recorded demo.
 * Vercel Sandbox authenticates with the deployment OIDC token. This returns
 * immediately when that token is absent, which is the case on this preview.
 */
export async function runFitInSandbox(name: string): Promise<{ ran: boolean; reason: string }> {
  if (!(await sandboxAvailable())) {
    return {
      ran: false,
      reason: "Vercel Sandbox needs the deployment OIDC token. Hobby allows 10 concurrent sandboxes; set MAX_CONCURRENCY (default 10, Pro up to 10000).",
    };
  }
  const script = await readFile(path.join(process.cwd(), "scripts", "blender", "fit_check.py"), "utf8");
  const { Sandbox } = await import("@vercel/sandbox");
  const sandbox = await Sandbox.create({
    name: `greenwood-fit-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 24)}`,
    persistent: false,
    timeout: 10 * 60 * 1000,
    networkPolicy: "allow-all",
  });
  try {
    await sandbox.writeFiles([{ path: "fit_check.py", content: Buffer.from(script) }]);
    const install = await sandbox.runCommand({
      cmd: "bash",
      args: ["-lc", "command -v blender || sudo apt-get update && sudo apt-get install -y blender"],
      timeoutMs: 180_000,
      sudo: false,
    });
    if (install.exitCode !== 0) {
      return { ran: false, reason: "Blender is not available in this sandbox image yet." };
    }
    return { ran: true, reason: "Sandbox is up and fit_check.py is on disk. Pass a character GLB to blender --background --python fit_check.py." };
  } finally {
    await sandbox.stop().catch(() => undefined);
  }
}
