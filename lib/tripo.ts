import { readLimits } from "./limits";

type Waiter = () => void;

let inFlight = 0;
let nextStart = 0;
const waiters: Waiter[] = [];

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function acquire(): Promise<void> {
  const { tripoMaxConcurrent } = readLimits();
  if (inFlight < tripoMaxConcurrent) {
    inFlight += 1;
    return;
  }
  await new Promise<void>((resolve) => waiters.push(resolve));
  inFlight += 1;
}

function release(): void {
  inFlight = Math.max(0, inFlight - 1);
  const next = waiters.shift();
  if (next) next();
}

/** At most TRIPO_MAX_CONCURRENT calls, and starts at least TRIPO_MIN_INTERVAL_MS apart. */
export async function withTripoThrottle<T>(run: () => Promise<T>): Promise<T> {
  await acquire();
  try {
    const gap = readLimits().tripoMinIntervalMs;
    const now = Date.now();
    const hold = Math.max(0, nextStart - now);
    nextStart = Math.max(nextStart, now) + gap;
    if (hold) await sleep(hold);
    return await run();
  } finally {
    release();
  }
}

export async function tripoRequest(path: string, body?: Record<string, unknown>): Promise<Record<string, unknown>> {
  const key = process.env.TRIPO_API_KEY;
  if (!key) throw new Error("TRIPO_API_KEY is not set");
  return withTripoThrottle(async () => {
    let backoff = 2000;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await fetch(`https://openapi.tripo3d.ai/v3${path}`, {
        method: body ? "POST" : "GET",
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(30_000),
      });
      if (response.status === 429) {
        const retryAfter = Number(response.headers.get("retry-after"));
        const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : backoff;
        await sleep(Math.min(wait, 30_000));
        backoff = Math.min(backoff * 2, 30_000);
        continue;
      }
      const json = (await response.json()) as { code?: number; data?: Record<string, unknown>; message?: string };
      if (!response.ok || (typeof json.code === "number" && json.code !== 0)) {
        throw new Error(`Tripo ${response.status}`);
      }
      return json.data ?? (json as Record<string, unknown>);
    }
    throw new Error("Tripo kept returning 429");
  });
}
