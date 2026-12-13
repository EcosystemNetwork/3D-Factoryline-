import { readFile } from "node:fs/promises";
import path from "node:path";
import { Writable } from "node:stream";

export type SandboxAuth = "token" | "oidc" | "missing";

export type FitRunResult = {
  ok: boolean;
  backend: "sandbox" | "local";
  sandboxId: string | null;
  sandboxName: string | null;
  snapshotId: string | null;
  durationMs: number;
  report: unknown;
  reason: string;
};

type Creds = { token: string; teamId: string; projectId: string };

export function sandboxCredentials(): Creds | undefined {
  const token = process.env.SANDBOX_ACCESS_TOKEN || process.env.VERCEL_TOKEN;
  const teamId = process.env.SANDBOX_TEAM_ID || process.env.VERCEL_TEAM_ID || process.env.VERCEL_ORG_ID;
  const projectId = process.env.SANDBOX_PROJECT_ID || process.env.VERCEL_PROJECT_ID;
  if (token && teamId && projectId) return { token, teamId, projectId };
  return undefined;
}

export function sandboxAuth(): SandboxAuth {
  if (sandboxCredentials()) return "token";
  if (process.env.VERCEL_OIDC_TOKEN) return "oidc";
  return "missing";
}

export async function sandboxAvailable(): Promise<boolean> {
  return sandboxAuth() !== "missing";
}

function scrub(text: string, secret?: string): string {
  if (!secret) return text;
  return text.split(secret).join("[redacted]");
}

function lineSink(onLine: (line: string) => void): Writable {
  let pending = "";
  return new Writable({
    write(chunk, _encoding, callback) {
      pending += chunk.toString();
      const parts = pending.split(/\r?\n/);
      pending = parts.pop() ?? "";
      for (const line of parts) {
        if (line.trim()) onLine(line);
      }
      callback();
    },
    final(callback) {
      if (pending.trim()) onLine(pending);
      callback();
    },
  });
}

const BLENDER_PACKAGES =
  "blender libxi6 libxxf86vm1 libxrender1 libgl1 libsm6 libxext6 libxfixes3";

/**
 * Runs Wren's fit check inside a Vercel Sandbox.
 * Access-token auth is token + teamId + projectId passed to Sandbox.create,
 * which the SDK prefers over OIDC. A saved snapshot id skips apt-get.
 * snapshot() stops the VM, so the report is read first.
 */
export async function runWrenFitInSandbox(onLine: (line: string) => void): Promise<FitRunResult> {
  const started = Date.now();
  const creds = sandboxCredentials();
  const auth = sandboxAuth();
  if (auth === "missing") {
    onLine("Vercel Sandbox did not start. No access token or OIDC token on this host.");
    return {
      ok: false,
      backend: "local",
      sandboxId: null,
      sandboxName: null,
      snapshotId: null,
      durationMs: Date.now() - started,
      report: null,
      reason: "Sandbox credentials are not set. The fit check on this card is still the local Blender recording.",
    };
  }

  const { Sandbox } = await import("@vercel/sandbox");
  const snapshotId = process.env.GREENWOOD_SANDBOX_SNAPSHOT?.trim();
  const name = `gf-wren-${Date.now().toString(36)}`;
  const sink = lineSink((line) => onLine(scrub(line, creds?.token)));
  let sandbox: Awaited<ReturnType<typeof Sandbox.create>> | undefined;

  try {
    onLine(snapshotId ? `Creating sandbox ${name} from snapshot ${snapshotId}.` : `Creating sandbox ${name}. Blender is not in the base image, so this boot installs it.`);
    const common = {
      name,
      persistent: false as const,
      timeout: 15 * 60 * 1000,
      ...(creds ?? {}),
    };
    sandbox = snapshotId
      ? await Sandbox.create({
          ...common,
          networkPolicy: "deny-all",
          source: { type: "snapshot", snapshotId },
        })
      : await Sandbox.create({
          ...common,
          networkPolicy: "allow-all",
        });
    const sessionId = sandbox.currentSession().sessionId;
    onLine(`Vercel Sandbox ${sessionId} is up (name ${sandbox.name}).`);

    if (!snapshotId) {
      onLine(`Installing ${BLENDER_PACKAGES}.`);
      const install = await sandbox.runCommand({
        cmd: "bash",
        args: ["-lc", `export DEBIAN_FRONTEND=noninteractive; apt-get update && apt-get install -y ${BLENDER_PACKAGES}`],
        sudo: true,
        timeoutMs: 4 * 60 * 1000,
        stdout: sink,
        stderr: sink,
      });
      if (install.exitCode !== 0) {
        return {
          ok: false,
          backend: "sandbox",
          sandboxId: sessionId,
          sandboxName: sandbox.name,
          snapshotId: null,
          durationMs: Date.now() - started,
          report: null,
          reason: `Vercel Sandbox ${sessionId} started, but apt-get blender exited ${install.exitCode}. Fit check did not run.`,
        };
      }
    }

    const script = await readFile(path.join(process.cwd(), "scripts", "blender", "fit_check.py"));
    const glb = await readFile(path.join(process.cwd(), "public", "models", "wren-under-test.glb"));
    await sandbox.writeFiles([
      { path: "fit_check.py", content: script },
      { path: "wren.glb", content: glb },
    ]);
    onLine("Uploaded fit_check.py and the Wren stand-in GLB. Starting blender --background.");
    const fit = await sandbox.runCommand({
      cmd: "blender",
      args: ["--background", "--python", "fit_check.py", "--", "--character", "wren.glb", "--out-dir", "fit-out", "--name", "Wren Ashby", "--gear", "bow"],
      timeoutMs: 8 * 60 * 1000,
      stdout: sink,
      stderr: sink,
    });
    let report: unknown = null;
    if (fit.exitCode === 0) {
      const raw = await sandbox.fs.readFile("fit-out/report.json", "utf8");
      report = JSON.parse(String(raw));
      onLine("Read fit-out/report.json from the sandbox.");
    } else {
      onLine(`blender exited ${fit.exitCode}.`);
    }

    let madeSnapshot: string | null = snapshotId || null;
    if (!snapshotId && fit.exitCode === 0) {
      onLine("Saving a snapshot with Blender installed so the next job can skip apt-get. This stops the VM.");
      const snap = await sandbox.snapshot({ expiration: 0 });
      madeSnapshot = snap.snapshotId;
      onLine(`Snapshot ${madeSnapshot}. Set GREENWOOD_SANDBOX_SNAPSHOT to that id.`);
      sandbox = undefined;
    }

    const durationMs = Date.now() - started;
    onLine(`Finished in ${Math.round(durationMs / 1000)}s.`);
    return {
      ok: fit.exitCode === 0,
      backend: "sandbox",
      sandboxId: sessionId,
      sandboxName: name,
      snapshotId: madeSnapshot,
      durationMs,
      report,
      reason: fit.exitCode === 0
        ? `Vercel Sandbox ${sessionId} ran Blender in ${Math.round(durationMs / 1000)}s.`
        : `Vercel Sandbox ${sessionId} ran, and Blender exited ${fit.exitCode}.`,
    };
  } catch (error) {
    const message = scrub(error instanceof Error ? error.message : "Sandbox call failed", creds?.token);
    onLine(message);
    return {
      ok: false,
      backend: "local",
      sandboxId: null,
      sandboxName: null,
      snapshotId: null,
      durationMs: Date.now() - started,
      report: null,
      reason: message,
    };
  } finally {
    await sandbox?.stop().catch(() => undefined);
  }
}
