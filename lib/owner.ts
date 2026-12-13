import { getIdentity, type Identity } from "./auth";

export type OwnerCheck = { ok: true; identity: Identity } | { ok: false; response: Response };

function deny(status: 401 | 403, error: string): OwnerCheck {
  return { ok: false, response: Response.json({ error }, { status }) };
}

function listEnv(name: string): string[] {
  return (process.env[name] ?? "")
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * Gate for routes that spend credits or act with the owner's keys (Sandbox, Tripo, Factory, Board, LOAR write-back).
 * Identity comes from Sign in with Vercel (lib/auth.ts).
 *
 * - The simulated local viewer exists only on `next dev` with no OAuth app configured; it never passes in production.
 * - OWNER_EMAILS and/or OWNER_VERCEL_SUBS (comma-separated) restrict the gate to those accounts.
 * - With neither set, a deploy (VERCEL or NODE_ENV=production) refuses every account: Sign in with
 *   Vercel admits any Vercel user unless the app's Sign-In Access is narrowed, so the gate fails closed.
 *   A local `next dev` with an OAuth app and no allowlist still admits the signed-in viewer.
 */
export async function requireOwner(request: Request): Promise<OwnerCheck> {
  const identity = await getIdentity(request);
  if (!identity.verified) {
    return deny(
      401,
      identity.reason === "signin_unconfigured"
        ? "Sign in with Vercel is not configured on this deploy."
        : "Sign in with Vercel to run this.",
    );
  }
  if (identity.simulated && process.env.NODE_ENV === "production") {
    return deny(401, "Sign in with Vercel to run this.");
  }
  if (identity.simulated) return { ok: true, identity };

  const emails = listEnv("OWNER_EMAILS");
  const subs = listEnv("OWNER_VERCEL_SUBS");
  if (!emails.length && !subs.length) {
    const deployed = Boolean(process.env.VERCEL) || process.env.NODE_ENV === "production";
    return deployed
      ? deny(403, "No owner is configured. Set OWNER_VERCEL_SUBS or OWNER_EMAILS on this deploy.")
      : { ok: true, identity };
  }
  const allowed = (identity.email && emails.includes(identity.email.toLowerCase())) || subs.includes(identity.sub.toLowerCase());
  return allowed ? { ok: true, identity } : deny(403, "Only the app owner can run this.");
}
