import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Sign in with Vercel (OAuth 2.0 + PKCE). The session is an HMAC-signed cookie.
 * Docs: https://vercel.com/docs/sign-in-with-vercel
 */

export const AUTHORIZE_URL = "https://vercel.com/oauth/authorize";
const TOKEN_URL = "https://api.vercel.com/login/oauth/token";
const USERINFO_URL = "https://api.vercel.com/login/oauth/userinfo";

export const SESSION_COOKIE = "gf_session";
export const FLOW_COOKIE = "gf_oauth";
const SESSION_TTL_S = 60 * 60 * 12;
const FLOW_TTL_S = 60 * 10;

export type Viewer = { sub: string; name: string; email: string | null; picture: string | null };

export type Identity =
  | ({ verified: true; simulated: boolean } & Viewer)
  | { verified: false; reason: "signin_unconfigured" | "signed_out" };

export function clientId(): string | undefined {
  return process.env.NEXT_PUBLIC_VERCEL_APP_CLIENT_ID || process.env.VERCEL_APP_CLIENT_ID || undefined;
}

function clientSecret(): string | undefined {
  return process.env.VERCEL_APP_CLIENT_SECRET || undefined;
}

function sessionSecret(): string | undefined {
  return process.env.SESSION_SECRET || clientSecret();
}

export function signinConfigured(): boolean {
  return Boolean(clientId() && sessionSecret());
}

/** Local `next dev` without an OAuth app: a simulated viewer, so the demo still runs. Never on a deploy. */
function devFallback(): boolean {
  return !signinConfigured() && !process.env.VERCEL && process.env.NODE_ENV !== "production";
}

const DEV_VIEWER: Viewer = { sub: "dev", name: "Local dev", email: null, picture: null };

function b64url(buf: Buffer): string {
  return buf.toString("base64url");
}

function sign(payload: object): string {
  const body = b64url(Buffer.from(JSON.stringify(payload)));
  const mac = b64url(createHmac("sha256", sessionSecret()!).update(body).digest());
  return `${body}.${mac}`;
}

function unsign<T>(value: string | undefined): T | null {
  const secret = sessionSecret();
  if (!value || !secret) return null;
  const [body, mac] = value.split(".");
  if (!body || !mac) return null;
  const want = createHmac("sha256", secret).update(body).digest();
  const got = Buffer.from(mac, "base64url");
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  try {
    const data = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as T & { exp?: number };
    if (typeof data.exp === "number" && data.exp < Date.now() / 1000) return null;
    return data;
  } catch {
    return null;
  }
}

function readCookie(request: Request, name: string): string | undefined {
  const header = request.headers.get("cookie");
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return decodeURIComponent(rest.join("="));
  }
  return undefined;
}

export function cookie(name: string, value: string, maxAge: number): string {
  const secure = process.env.VERCEL || process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

/** Who is calling. Routes that spend credits require `verified`. */
export async function getIdentity(request: Request): Promise<Identity> {
  const session = unsign<Viewer & { exp: number }>(readCookie(request, SESSION_COOKIE));
  if (session) return { verified: true, simulated: false, sub: session.sub, name: session.name, email: session.email, picture: session.picture };
  if (devFallback()) return { verified: true, simulated: true, ...DEV_VIEWER };
  return { verified: false, reason: signinConfigured() ? "signed_out" : "signin_unconfigured" };
}

export function redirectUri(request: Request): string {
  const url = new URL(request.url);
  const proto = request.headers.get("x-forwarded-proto") ?? url.protocol.replace(":", "");
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? url.host;
  return `${proto}://${host}/api/auth/callback`;
}

/** Builds the authorize redirect and the short-lived cookie holding state, nonce, and the PKCE verifier. */
export function startSignin(request: Request, returnTo: string): { location: string; setCookie: string } {
  const verifier = b64url(randomBytes(32));
  const state = b64url(randomBytes(16));
  const nonce = b64url(randomBytes(16));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const params = new URLSearchParams({
    client_id: clientId()!,
    redirect_uri: redirectUri(request),
    response_type: "code",
    scope: "openid email profile",
    state,
    nonce,
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  const flow = sign({ verifier, state, returnTo: safeReturn(returnTo), exp: Math.floor(Date.now() / 1000) + FLOW_TTL_S });
  return { location: `${AUTHORIZE_URL}?${params}`, setCookie: cookie(FLOW_COOKIE, flow, FLOW_TTL_S) };
}

export function safeReturn(value: string | null | undefined): string {
  return value && value.startsWith("/") && !value.startsWith("//") ? value : "/";
}

/** Exchanges the code, reads userinfo, and returns the session cookie. */
export async function finishSignin(request: Request): Promise<{ setCookie: string; returnTo: string }> {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const flow = unsign<{ verifier: string; state: string; returnTo: string }>(readCookie(request, FLOW_COOKIE));
  if (url.searchParams.get("error")) throw new Error(`Vercel returned ${url.searchParams.get("error")}.`);
  if (!code || !state || !flow || flow.state !== state) throw new Error("Sign-in expired or the state did not match. Try again.");

  const body = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: clientId()!,
    code,
    code_verifier: flow.verifier,
    redirect_uri: redirectUri(request),
  });
  const secret = clientSecret();
  if (secret) body.set("client_secret", secret);
  const tokenRes = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!tokenRes.ok) throw new Error(`Token exchange failed (${tokenRes.status}).`);
  const token = (await tokenRes.json()) as { access_token?: string };
  if (!token.access_token) throw new Error("Token exchange returned no access token.");

  const infoRes = await fetch(USERINFO_URL, { headers: { authorization: `Bearer ${token.access_token}` } });
  if (!infoRes.ok) throw new Error(`Userinfo failed (${infoRes.status}).`);
  const info = (await infoRes.json()) as { sub: string; name?: string; preferred_username?: string; email?: string; picture?: string };

  const viewer: Viewer = {
    sub: info.sub,
    name: info.name || info.preferred_username || "Vercel user",
    email: info.email ?? null,
    picture: info.picture ?? null,
  };
  const session = sign({ ...viewer, exp: Math.floor(Date.now() / 1000) + SESSION_TTL_S });
  return { setCookie: cookie(SESSION_COOKIE, session, SESSION_TTL_S), returnTo: flow.returnTo };
}
