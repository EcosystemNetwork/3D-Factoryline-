import { counts, resetJobs, tickQueue, type QueueJob } from "../lib/scheduler.ts";

const jobs: QueueJob[] = [
  ...Array.from({ length: 6 }, (_, index) => ({
    id: `cast-${index}`,
    name: index === 0 ? "Wren Ashby" : `Cast ${index}`,
    gaps: ["model", "texture", "rig", "gear"] as QueueJob["gaps"],
    imageUrl: null,
    wiki: null,
    description: "",
    bodyType: null,
    status: "queued" as const,
    stageIndex: -1,
    fitSeen: false,
    hold: null,
  })),
  ...Array.from({ length: 20 }, (_, index) => ({
    id: `gear-${index}`,
    name: `Outlaw ${index}`,
    gaps: ["gear"] as QueueJob["gaps"],
    imageUrl: null,
    wiki: null,
    description: "",
    bodyType: null,
    status: "queued" as const,
    stageIndex: -1,
    fitSeen: false,
    hold: null,
  })),
];

let state = resetJobs(jobs);
const opts = { concurrency: 10, tripoMax: 2, featuredId: "cast-0", featuredPass: false };
state = tickQueue(state, opts);
const first = counts(state);
if (first.running !== 10) throw new Error(`expected 10 running, got ${first.running}`);
if (first.queued !== 16) throw new Error(`expected 16 queued, got ${first.queued}`);
if (first.tripo !== 2) throw new Error(`expected 2 tripo, got ${first.tripo}`);
for (let step = 0; step < 40; step += 1) state = tickQueue(state, opts);
const end = counts(state);
if (end.running !== 0 || end.queued !== 0) throw new Error(`queue did not drain ${JSON.stringify(end)}`);
if (end.needsHuman !== 1) throw new Error(`featured should need a human, got ${end.needsHuman}`);
if (end.passed !== 0) throw new Error("failed fit check must not ship");
console.log("queue ok", first, end);
