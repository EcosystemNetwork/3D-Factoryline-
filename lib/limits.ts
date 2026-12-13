import type { Limits } from "./types";

function clamp(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

/** Hobby sandboxes allow 10 concurrent VMs. Pro allows 10,000. */
export function readLimits(): Limits {
  return {
    maxConcurrency: clamp(Number(process.env.MAX_CONCURRENCY ?? 10), 1, 10_000, 10),
    tripoMaxConcurrent: clamp(Number(process.env.TRIPO_MAX_CONCURRENT ?? 2), 1, 8, 2),
    tripoMinIntervalMs: clamp(Number(process.env.TRIPO_MIN_INTERVAL_MS ?? 1100), 200, 60_000, 1100),
    sandboxHobbyCap: 10,
    sandboxProCap: 10_000,
  };
}
