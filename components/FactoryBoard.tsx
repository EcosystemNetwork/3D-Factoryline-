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

  const columns: Stage[] = ["generate", "texture", "rig", "equip", "fit", "ship"];
  const [showPrompt, setShowPrompt] = useState(false);
  const telemetry = [
    `local: Running ${tally.running} / queued ${tally.queued}. Tripo lane ${tally.tripo}/${limits.tripoMaxConcurrent}.`,
    tally.needsHuman ? `local: ${tally.needsHuman} fit check needs a human. Those cards are not shipped.` : "local: no fit check is waiting on a person.",
    backlog.warning ? `local: ${backlog.warning}` : `local: backlog source ${backlog.source} LOAR entities.list.`,
    ...liveLog,
  ];

  return (
    <>
      <section className="hero">
        <div>
          <p className="kicker">Greenwood pipeline · Live factory</p>
          <h1 className="headline">
            {tally.running} Droids are building Greenwood characters. <span className="wait">{tally.queued} are waiting,</span>{" "}
            <span className="need">{tally.needsHuman} needs you.</span>
          </h1>
        </div>
        <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
          <label className="mono">
            MAX_CONCURRENCY{" "}
            <input
              className="field"
              style={{ width: 72 }}
              type="number"
              min={1}
              max={limits.maxConcurrency}
              value={concurrency}
              onChange={(event) => setConcurrency(Math.min(limits.maxConcurrency, Math.max(1, Number(event.target.value) || 1)))}
            />
          </label>
          <button className="ghost" type="button" onClick={() => setShowPrompt((value) => !value)}>
            + New Character
          </button>
          <button className="gold" type="button" onClick={runAll}>
            Run all backlog
          </button>
          <button className="ghost" type="button" onClick={stop} disabled={!active}>
            Stop
          </button>
        </div>
      </section>
      <div className="chips">
        <div className="chip-row">
          <div className="chip"><span>Backlog</span><b>{backlog.jobs.length}</b></div>
          <div className="chip run"><span>Running</span><b>{tally.running}</b></div>
          <div className="chip"><span>Queued</span><b>{tally.queued}</b></div>
          <div className="chip"><span>Shipped</span><b>{tally.passed}</b></div>
          <div className="chip human"><span>Needs human</span><b>{tally.needsHuman}</b></div>
        </div>
        <div className="chip mono">Running {tally.running} / queued {tally.queued}</div>
      </div>
      <p className="mono" style={{ color: "rgba(244,241,232,0.7)", marginTop: 0 }}>
        {needsModel} need a body. {backlog.jobs.length - needsModel} need gear. Tripo starts are {limits.tripoMinIntervalMs}ms apart. Demo cards stay local until a sandbox run returns an id.
      </p>
      <section className="columns">
        {columns.map((column) => {
          const inColumn = jobs.filter((job) => columnFor(job) === column);
          return (
            <div className="column" key={column}>
              <div className="column-h">
                <h2>{STAGE_LABEL[column]}</h2>
                <span className="count">{inColumn.length}</span>
              </div>
              <div className="stack">
                {inColumn.map((job) => (
                  <JobCard
                    key={job.id}
                    job={job}
                    selected={job.id === selected?.id}
                    backend={backends[job.id] ?? "local"}
                    onSelect={() => setSelectedId(job.id)}
                  />
                ))}
              </div>
            </div>
          );
        })}
      </section>
      {showPrompt ? (
        <form className="prompt" onSubmit={addPrompt}>
          <input value={prompt} onChange={(event) => setPrompt(event.target.value)} aria-label="Optional character prompt" maxLength={200} />
          <button className="gold" type="submit">Add prompt</button>
        </form>
      ) : null}
      {selected ? (
        <p className="mono">
          Selected {selected.name}. {selected.hold ?? "No hold."}{" "}
          {selected.id === featuredId ? (
            <button className="ghost" type="button" onClick={() => void runSandbox(selected.id)} disabled={sandboxBusy}>
              {sandboxBusy ? "Sandbox running" : "Run fit check in Vercel Sandbox"}
            </button>
          ) : null}{" "}
          <a href={selected.name === "Wren Ashby" ? "/characters/wren-ashby" : `/characters/${selected.id}`}>Open fit check</a>
        </p>
      ) : null}
      <section className="telemetry">
        <h2>Live droid telemetry</h2>
        <pre className="logline">{telemetry.join("\n")}</pre>
      </section>
    </>
  );
}

function columnFor(job: QueueJob): Stage {
  if (job.status === "needs-human" || job.status === "replayed") return "fit";
  if (job.status === "passed") return "ship";
  return stageOf(job) ?? stagesFor(job.gaps)[0];
}

function JobCard({ job, selected, backend, onSelect }: { job: QueueJob; selected: boolean; backend: string; onSelect: () => void }) {
  const stages = stagesFor(job.gaps);
  const current = columnFor(job);
  const filled = Math.max(0, stages.indexOf(current));
  const label = job.status === "running" ? "Running" : job.status === "holding" ? "Tripo wait" : job.status === "queued" ? "Queued" : job.status === "passed" ? "Shipped" : job.status === "needs-human" ? "Needs human" : "Not shipped";
  const kind = job.status === "running" || job.status === "holding" ? "run" : job.status === "needs-human" ? "human" : job.status === "passed" ? "ok" : "";
  return (
    <button className={selected ? "job selected" : "job"} type="button" onClick={onSelect}>
      {job.imageUrl ? <img src={job.imageUrl} alt="" /> : <span className="ph">{job.name.slice(0, 1)}</span>}
      <h3>{job.name}</h3>
      <div className="bars" aria-hidden="true">
        {(["generate", "texture", "rig", "equip", "fit", "ship"] as Stage[]).map((stage, index) => (
          <i key={stage} className={index <= filled && stages.includes(stage) ? "on" : ""} />
        ))}
      </div>
      <span className={`pill ${kind}`}>{label}</span>
      <p className="backend">{backend}</p>
    </button>
  );
}
