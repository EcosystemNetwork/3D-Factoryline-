"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { Backlog, Limits } from "@/lib/types";
import { counts, resetJobs, stageOf, stagesFor, tickQueue, type QueueJob, type Stage } from "@/lib/scheduler";

type FitAttempt = {
  try: number;
  pass: boolean;
  issues: string[];
  poses: Record<string, number>;
  fixesApplied: string[];
  renders: { front: string; side: string; back: string };
  gear: { bone: string | null; longestM: number };
};

type FitReport = {
  pass: boolean;
  needsHuman: boolean;
  note: string;
  attempts: FitAttempt[];
};

const STAGE_LABEL: Record<Stage, string> = {
  generate: "Generate",
  texture: "Texture",
  rig: "Rig",
  equip: "Equip",
  fit: "Fit check",
  ship: "Ship",
};

function seedJobs(backlog: Backlog): QueueJob[] {
  return backlog.jobs.map((job) => ({
    id: job.id,
    name: job.name,
    gaps: job.gaps,
    imageUrl: job.imageUrl,
    wiki: job.wiki,
    description: job.description,
    bodyType: job.bodyType,
    status: "queued",
    stageIndex: -1,
    fitSeen: false,
    hold: null,
  }));
}

export function FactoryBoard({ backlog, limits }: { backlog: Backlog; limits: Limits }) {
  const featuredId = backlog.jobs.find((job) => job.name === "Wren Ashby")?.id ?? backlog.jobs[0]?.id ?? "";
  const [jobs, setJobs] = useState<QueueJob[]>(() => seedJobs(backlog));
  const [active, setActive] = useState(false);
  const [concurrency, setConcurrency] = useState(limits.maxConcurrency);
  const [selectedId, setSelectedId] = useState(featuredId);
  const [prompt, setPrompt] = useState("Greenwood ranger with bow and leather armor");
  const [report, setReport] = useState<FitReport | null>(null);
  const [backends, setBackends] = useState<Record<string, string>>({});
  const [liveLog, setLiveLog] = useState<string[]>([]);
  const [sandboxBusy, setSandboxBusy] = useState(false);
  const jobsRef = useRef(jobs);
  jobsRef.current = jobs;

  useEffect(() => {
    fetch("/fitcheck/wren/report.json")
      .then((response) => response.json())
      .then((body: FitReport) => setReport(body))
      .catch(() => setReport(null));
  }, []);

  const opts = useMemo(
    () => ({
      concurrency,
      tripoMax: limits.tripoMaxConcurrent,
      featuredId,
      featuredPass: Boolean(report?.pass),
    }),
    [concurrency, limits.tripoMaxConcurrent, featuredId, report?.pass],
  );

  useEffect(() => {
    if (!active) return;
    const id = window.setInterval(() => {
      const next = tickQueue(jobsRef.current, opts);
      setJobs(next);
      const tally = counts(next);
      if (tally.running === 0 && tally.queued === 0) setActive(false);
    }, 420);
    return () => window.clearInterval(id);
  }, [active, opts]);

  const tally = counts(jobs);
  const selected = jobs.find((job) => job.id === selectedId) ?? jobs[0];
  const needsModel = backlog.jobs.filter((job) => job.gaps.includes("model")).length;

  function runAll() {
    const reset = resetJobs(jobsRef.current);
    setJobs(tickQueue(reset, opts));
    setActive(true);
  }

  function stop() {
    setActive(false);
  }

  async function runSandbox(jobId: string) {
    if (sandboxBusy) return;
    setSandboxBusy(true);
    setLiveLog(["Starting Vercel Sandbox…"]);
    setSelectedId(jobId);
    try {
      const response = await fetch("/api/sandbox/fit", { method: "POST" });
      if (!response.ok || !response.body) {
        const text = await response.text();
        setLiveLog((lines) => [...lines, text || `Sandbox route returned ${response.status}.`]);
        return;
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        buffer += decoder.decode(chunk.value, { stream: true });
        const events = buffer.split("\n\n");
        buffer = events.pop() ?? "";
        for (const event of events) {
          const data = event.split("\n").filter((line) => line.startsWith("data: ")).map((line) => line.slice(6)).join("");
          if (!data) continue;
          const parsed = JSON.parse(data) as {
            type?: string;
            line?: string;
            result?: { ok?: boolean; backend?: string; sandboxId?: string | null; durationMs?: number; reason?: string; report?: FitReport | null };
          };
          if (parsed.type === "log" && parsed.line) {
            setLiveLog((lines) => [...lines, parsed.line as string].slice(-80));
          }
          if (parsed.type === "done" && parsed.result) {
            const result = parsed.result;
            if (result.backend === "sandbox" && result.sandboxId) {
              const seconds = Math.round((result.durationMs ?? 0) / 1000);
              setBackends((current) => ({ ...current, [jobId]: `Vercel Sandbox ${result.sandboxId} · ${seconds}s` }));
            } else {
              setBackends((current) => ({ ...current, [jobId]: "local" }));
            }
            if (result.report && Array.isArray(result.report.attempts)) setReport(result.report);
            if (result.reason) setLiveLog((lines) => [...lines, result.reason as string].slice(-80));
          }
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "Sandbox stream failed";
      setLiveLog((lines) => [...lines, message]);
    } finally {
      setSandboxBusy(false);
    }
  }

  function addPrompt(event: React.FormEvent) {
    event.preventDefault();
    const name = prompt.trim();
    if (!name) return;
    const job: QueueJob = {
      id: `prompt-${Date.now()}`,
      name,
      gaps: ["model", "texture", "rig", "gear"],
      imageUrl: null,
      wiki: null,
      description: "Typed prompt. Secondary to the LOAR backlog. Demo replay does not call Tripo.",
      bodyType: null,
      status: "queued",
      stageIndex: -1,
      fitSeen: false,
      hold: null,
    };
    setJobs((current) => [job, ...current]);
    setSelectedId(job.id);
  }

  return (
    <>
      <p className="banner">
        Demo queue. Running and queued counts are the real scheduler (max {limits.maxConcurrency}, Tripo lane{" "}
        {limits.tripoMaxConcurrent} with {limits.tripoMinIntervalMs}ms between starts). Cards say local until a Vercel
        Sandbox run finishes. Wren’s contact sheets are a local Blender recording, not a sandbox. Other cards are timing
        only, and nothing is shipped unless a fit check passed.
        {backlog.warning ? ` ${backlog.warning}` : ` Backlog source: live LOAR entities.list.`}
      </p>
      <section className="meter">
        <div className="stat">
          <b>
            Running {tally.running} / queued {tally.queued}
          </b>
          <span>
            {needsModel} need a body · {backlog.jobs.length - needsModel} need gear · {backlog.gearAssets.length} outfit
            meshes already on LOAR
          </span>
        </div>
        <div className="stat">
          <b>
            Tripo {tally.tripo}/{limits.tripoMaxConcurrent}
          </b>
          <span>{tally.holding} holding for a Tripo slot · 429s back off on the live route</span>
        </div>
        <div className="stat">
          <b>
            Slots {tally.running}/{concurrency}
          </b>
          <span>
            Hobby sandbox cap {limits.sandboxHobbyCap}. Pro cap {limits.sandboxProCap.toLocaleString()}. Passed {tally.passed}{" "}
            · needs human {tally.needsHuman}
          </span>
        </div>
        <div className="controls">
          <label>
            MAX_CONCURRENCY
            <input
              type="number"
              min={1}
              max={limits.maxConcurrency}
              value={concurrency}
              onChange={(event) => setConcurrency(Math.min(limits.maxConcurrency, Math.max(1, Number(event.target.value) || 1)))}
            />
          </label>
          <button className="primary" type="button" onClick={runAll}>
            Run all backlog
          </button>
          <button className="ghost" type="button" onClick={stop} disabled={!active}>
            Stop
          </button>
        </div>
      </section>
      <section className="layout">
        <div className="panel">
          <div className="panel-h">
            <h2>Job queue</h2>
            <span className="note">{backlog.universeName}</span>
          </div>
          <div className="queue">
            {jobs.map((job) => {
              const stage = stageOf(job);
              return (
                <button key={job.id} className={job.id === selected?.id ? "row selected" : "row"} type="button" onClick={() => setSelectedId(job.id)}>
                  {job.imageUrl ? <img src={job.imageUrl} alt="" /> : <span className="ph">{job.name.slice(0, 1)}</span>}
                  <span>
                    <span className="name">{job.name}</span>
                    <span className="sub">{job.gaps.join(" · ") || "clear"}</span>
                  </span>
                  <span>
                    <span className="sub">{stage ? STAGE_LABEL[stage] : "Waiting"}</span>
                    <span className="sub">{backends[job.id] ?? "local"}</span>
                  </span>
                  <Status job={job} />
                </button>
              );
            })}
          </div>
          <form className="prompt" onSubmit={addPrompt}>
            <input value={prompt} onChange={(event) => setPrompt(event.target.value)} aria-label="Optional character prompt" maxLength={200} />
            <button className="ghost" type="submit">
              Add prompt
            </button>
          </form>
        </div>
        <aside className="panel detail">
          {selected ? (
            <Detail
              job={selected}
              report={report}
              featured={selected.id === featuredId}
              backend={backends[selected.id] ?? "local"}
              liveLog={selected.id === featuredId ? liveLog : []}
              sandboxBusy={sandboxBusy}
              onSandbox={() => void runSandbox(selected.id)}
            />
          ) : null}
        </aside>
      </section>
    </>
  );
}

function Status({ job }: { job: QueueJob }) {
  const label =
    job.status === "running" ? "Running" : job.status === "holding" ? "Tripo wait" : job.status === "queued" ? "Queued" : job.status === "passed" ? "Shipped" : job.status === "needs-human" ? "Needs human" : "Not shipped";
  const kind = job.status === "running" ? "run" : job.status === "needs-human" ? "bad" : job.status === "holding" ? "hold" : job.status === "passed" ? "ok" : "";
  return <span className={`pill ${kind}`}>{label}</span>;
}

function Detail({
  job,
  report,
  featured,
  backend,
  liveLog,
  sandboxBusy,
  onSandbox,
}: {
  job: QueueJob;
  report: FitReport | null;
  featured: boolean;
  backend: string;
  liveLog: string[];
  sandboxBusy: boolean;
  onSandbox: () => void;
}) {
  const stages = stagesFor(job.gaps);
  const current = stageOf(job);
  const showReport = featured && (current === "fit" || job.status === "needs-human" || job.status === "passed" || report);
  return (
    <>
      <p className="eyebrow">{job.bodyType || "Prompt"}</p>
      <h2>{job.name}</h2>
      <p className="note">{job.description}</p>
      <p className="pill">{backend}</p>
      {job.wiki ? <p><a href={job.wiki}>Open on LOAR</a></p> : null}
      {featured ? (
        <p>
          <button className="ghost" type="button" onClick={onSandbox} disabled={sandboxBusy}>
            {sandboxBusy ? "Sandbox running" : "Run fit check in Vercel Sandbox"}
          </button>
        </p>
      ) : null}
      <div className="stages">
        {stages.map((stage) => {
          const index = stages.indexOf(stage);
          const state = current === stage && (job.status === "running" || job.status === "holding") ? "on" : job.stageIndex > index || job.status === "passed" ? "done" : "";
          const word = current === stage ? (job.status === "holding" ? "Hold" : "Now") : job.stageIndex > index || job.status === "passed" ? "Done" : "Wait";
          return (
            <div key={stage} className={`stage ${state}`}>
              <strong>{STAGE_LABEL[stage]}</strong>
              <em>{word}</em>
            </div>
          );
        })}
      </div>
      {job.hold ? <p className="note">{job.hold}</p> : null}
      <pre className="log">{[logsFor(job, featured, report, backend), ...liveLog].filter(Boolean).join("\n")}</pre>
      {showReport && report ? <FitSheets report={report} /> : null}
    </>
  );
}

function logsFor(job: QueueJob, featured: boolean, report: FitReport | null, backend: string): string {
  const stage = stageOf(job);
  const lines = [
    `Backend: ${backend}.`,
    backend.startsWith("Vercel Sandbox")
      ? "This card's latest fit check ran in that sandbox."
      : "No Vercel Sandbox run is recorded for this card. Local means the build machine, or demo timing.",
    "Demo replay lines below are the scheduler, not a live vendor call.",
    stage ? `Stage ${stage}.` : "Queued for a free sandbox slot.",
  ];
  if (stage === "generate" || stage === "texture" || stage === "rig") {
    lines.push("Live mode would call Tripo through the throttle (POST /v3/generation/text-to-model, /v3/models/texture, /v3/animations/rig).");
  }
  if (stage === "equip" || stage === "fit") {
    lines.push("Live mode runs blender --background --python in Vercel Sandbox, capped by MAX_CONCURRENCY.");
  }
  if (featured && report && (stage === "fit" || job.status === "needs-human" || job.status === "passed")) {
    lines.push(report.pass ? "Recorded fit check passed. Ship is allowed." : "Recorded fit check needs a human. Ship stays closed.");
    const last = report.attempts[report.attempts.length - 1];
    if (last) lines.push(`Last try overlap idle ${last.poses.idle ?? "?"} / arms ${last.poses.armsUp ?? "?"} / walk ${last.poses.walk ?? "?"}.`);
  }
  if (!featured) lines.push("Only Wren has a recorded Blender report. This card will not ship in the demo.");
  return lines.join("\n");
}

function FitSheets({ report }: { report: FitReport }) {
  const first = report.attempts[0];
  const last = report.attempts[report.attempts.length - 1];
  if (!first || !last) return null;
  return (
    <div>
      <p className="eyebrow">{report.pass ? "Fit check passed" : "Needs human"}</p>
      <p className="note">{report.note}</p>
      <h2>Before</h2>
      <Sheet attempt={first} />
      {last.try !== first.try ? (
        <>
          <h2>After auto-fix</h2>
          <Sheet attempt={last} />
        </>
      ) : null}
    </div>
  );
}

function Sheet({ attempt }: { attempt: FitAttempt }) {
  return (
    <>
      <ul className="issues">
        {attempt.fixesApplied.map((fix) => <li key={fix}>Fix: {fix}</li>)}
        {attempt.issues.map((issue) => <li key={issue}>{issue}</li>)}
        {!attempt.issues.length ? <li>No overlap on idle, arms-up, or walk.</li> : null}
      </ul>
      <div className="shots">
        {(["front", "side", "back"] as const).map((view) => (
          <figure key={view}>
            <img src={`/fitcheck/wren/${attempt.renders[view]}`} alt={`${view} view, try ${attempt.try}`} />
            <figcaption>Try {attempt.try} · {view} · bone {attempt.gear.bone ?? "none"}</figcaption>
          </figure>
        ))}
      </div>
    </>
  );
}
