import type { Gap } from "./types";

export type Stage = "generate" | "texture" | "rig" | "equip" | "fit" | "ship";
export type JobStatus = "queued" | "running" | "holding" | "passed" | "needs-human" | "replayed";

export type QueueJob = {
  id: string;
  name: string;
  gaps: Gap[];
  imageUrl: string | null;
  wiki: string | null;
  description: string;
  bodyType: string | null;
  status: JobStatus;
  stageIndex: number;
  fitSeen: boolean;
  hold: string | null;
};

export const TRIPO_STAGES: ReadonlySet<Stage> = new Set(["generate", "texture", "rig"]);

export function stagesFor(gaps: Gap[]): Stage[] {
  if (gaps.includes("model")) return ["generate", "texture", "rig", "equip", "fit", "ship"];
  return ["equip", "fit", "ship"];
}

export function stageOf(job: QueueJob): Stage | null {
  if (job.stageIndex < 0) return null;
  return stagesFor(job.gaps)[job.stageIndex] ?? null;
}

export function isActive(job: QueueJob): boolean {
  return job.status === "running" || job.status === "holding";
}

export function counts(jobs: QueueJob[]) {
  return {
    running: jobs.filter(isActive).length,
    queued: jobs.filter((job) => job.status === "queued").length,
    tripo: jobs.filter((job) => {
      const stage = stageOf(job);
      return job.status === "running" && !!stage && TRIPO_STAGES.has(stage);
    }).length,
    holding: jobs.filter((job) => job.status === "holding").length,
    passed: jobs.filter((job) => job.status === "passed").length,
    needsHuman: jobs.filter((job) => job.status === "needs-human").length,
    replayed: jobs.filter((job) => job.status === "replayed").length,
  };
}

function onTripo(job: QueueJob): boolean {
  const stage = stageOf(job);
  return job.status === "running" && !!stage && TRIPO_STAGES.has(stage);
}

export function tickQueue(
  jobs: QueueJob[],
  opts: { concurrency: number; tripoMax: number; featuredId: string; featuredPass: boolean },
): QueueJob[] {
  const next = jobs.map((job) => ({ ...job }));
  const tripoUsed = (except?: QueueJob) => next.filter((job) => job !== except && onTripo(job)).length;
  const activeCount = () => next.filter(isActive).length;

  for (const job of next) {
    if (job.status !== "holding") continue;
    if (tripoUsed() < opts.tripoMax) {
      job.status = "running";
      job.hold = null;
    }
  }

  for (const job of next) {
    if (job.status !== "running") continue;
    const stages = stagesFor(job.gaps);
    const stage = stages[job.stageIndex];
    if (!stage) {
      job.status = "replayed";
      job.hold = "No remaining stage.";
      continue;
    }
    if (stage === "fit") {
      if (!job.fitSeen) {
        job.fitSeen = true;
        continue;
      }
      if (job.id === opts.featuredId) {
        if (opts.featuredPass) {
          job.stageIndex += 1;
          job.hold = null;
        } else {
          job.status = "needs-human";
          job.hold = "Fit check failed after 2 auto-fix tries. Not shipped.";
        }
      } else {
        job.status = "replayed";
        job.hold = "Demo timing only. Not fit-checked, not shipped.";
      }
      continue;
    }
    if (stage === "ship") {
      job.status = "passed";
      job.hold = null;
      continue;
    }
    const upcoming = stages[job.stageIndex + 1];
    const leavingTripo = TRIPO_STAGES.has(stage);
    if (upcoming && TRIPO_STAGES.has(upcoming)) {
      const used = leavingTripo ? tripoUsed(job) : tripoUsed();
      if (used >= opts.tripoMax) {
        job.status = "holding";
        job.hold = "Waiting on the Tripo throttle";
        continue;
      }
    }
    job.stageIndex += 1;
    job.hold = null;
  }

  for (const job of next) {
    if (activeCount() >= opts.concurrency) break;
    if (job.status !== "queued") continue;
    const first = stagesFor(job.gaps)[0];
    if (first && TRIPO_STAGES.has(first) && tripoUsed() >= opts.tripoMax) continue;
    job.status = "running";
    job.stageIndex = 0;
    job.fitSeen = false;
    job.hold = null;
  }

  return next;
}

export function resetJobs(jobs: QueueJob[]): QueueJob[] {
  return jobs.map((job) => ({
    ...job,
    status: "queued",
    stageIndex: -1,
    fitSeen: false,
    hold: null,
  }));
}
