"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { Backlog, Limits } from "@/lib/types";
import { counts, isDrained, pickSample, resetJobs, stageOf, stagesFor, tickQueue, type FitOutcome, type QueueJob, type Stage, type TickOptions } from "@/lib/scheduler";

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
  const sampleMax = Math.max(1, Math.min(backlog.jobs.length, limits.sandboxHobbyCap));
  const [sampleSize, setSampleSize] = useState(() => Math.min(6, sampleMax));
  const [sampleIds, setSampleIds] = useState<ReadonlySet<string> | null>(null);
  const [sampleSummary, setSampleSummary] = useState<string | null>(null);
  /** True while Run sample is the active run; false for Run all (demo replay of the whole backlog). */
  const [sampleRunning, setSampleRunning] = useState(false);
  const [fit, setFit] = useState<Record<string, FitOutcome>>({});
  const [results, setResults] = useState<Record<string, SandboxResult>>({});
  const jobsRef = useRef(jobs);
  jobsRef.current = jobs;
  const runRef = useRef<AbortController | null>(null);

  // Restore the queue after a refresh. Runs after hydration so server and client render match.
  const [restored, setRestored] = useState(false);
  useEffect(() => {
    let cancelled = false;
    (async () => {
    const remote = await fetch("/api/board/state")
      .then((response) => (response.ok ? response.json() : null))
      .catch(() => null);
    if (cancelled) return;
    const saved = remote?.storage === "neon" && remote.state
      ? applySaved(remote.state, backlog)
      : loadBoard(backlog);
    if (saved) {
      setJobs(saved.jobs);
      setFit(saved.fit);
      setResults(saved.results);
      setBackends(saved.backends);
      setSampleIds(saved.sampleIds ? new Set(saved.sampleIds) : null);
      setSampleSummary(saved.sampleSummary);
      setSampleRunning(saved.sampleRunning);
      setSampleSize(Math.min(saved.sampleSize, sampleMax));
      setActive(saved.active);
      const prior = saved.logSummary ?? [];
      if (saved.interrupted.length) {
        setLiveLog([
          ...prior,
          `Page reloaded during a run. ${saved.interrupted.length} sandbox result(s) were not received and are marked Needs human: ${saved.interrupted.join(", ")}. The queue resumed.`,
        ].slice(-40));
      } else if (saved.active) {
        setLiveLog([...prior, "Page reloaded. The queue resumed where it was."].slice(-40));
      } else if (prior.length) {
        setLiveLog(prior);
      }
    }
    setRestored(true);
    })();
    return () => {
      cancelled = true;
    };
    // Only on mount: later backlog changes come with a full page load anyway.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!restored) return;
    const board = {
      jobs,
      fit,
      results,
      backends,
      sampleIds: sampleIds ? [...sampleIds] : null,
      sampleSummary,
      sampleRunning,
      sampleSize,
      active,
      logSummary: liveLog.slice(-40),
    };
    saveBoard(board);
    const handle = window.setTimeout(() => {
      void fetch("/api/board/state", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(board),
      }).catch(() => undefined);
    }, 800);
    return () => window.clearTimeout(handle);
  }, [restored, jobs, fit, results, backends, sampleIds, sampleSummary, sampleRunning, sampleSize, active, liveLog]);

  function clearBoard() {
    stop();
    window.localStorage.removeItem(BOARD_KEY);
    setJobs(seedJobs(backlog));
    setFit({});
    setResults({});
    setBackends({});
    setSampleIds(null);
    setSampleSummary(null);
    setSampleRunning(false);
    setLiveLog([]);
  }

  useEffect(() => {
    fetch("/fitcheck/wren/report.json")
      .then((response) => response.json())
      .then((body: FitReport) => setReport(body))
      .catch(() => setReport(null));
  }, []);

  const opts = useMemo<TickOptions>(
    () => ({
      concurrency,
      tripoMax: limits.tripoMaxConcurrent,
      featuredId,
      featuredPass: Boolean(report?.pass),
      only: sampleRunning && sampleIds ? sampleIds : undefined,
      fit,
    }),
    [concurrency, limits.tripoMaxConcurrent, featuredId, report?.pass, sampleIds, sampleRunning, fit],
  );

  useEffect(() => {
    if (!active) return;
    const id = window.setInterval(() => {
      const next = tickQueue(jobsRef.current, opts);
      setJobs(next);
      if (!isDrained(next, opts.only)) return;
      setActive(false);
      if (opts.only) {
        const only = opts.only;
        const ran = counts(next.filter((job) => only.has(job.id)));
        const real = [...only].filter((id) => opts.fit?.[id]).length;
        setSampleSummary(
          `Sample of ${only.size}: ${ran.passed} shipped, ${ran.needsHuman} need a human, ${ran.replayed} not shipped (demo timing only). ${real} ran Blender in Vercel Sandbox.`,
        );
      }
    }, 420);
    return () => window.clearInterval(id);
  }, [active, opts]);

  const tally = counts(jobs);
  const selected = jobs.find((job) => job.id === selectedId) ?? jobs[0];
  const needsModel = backlog.jobs.filter((job) => job.gaps.includes("model")).length;
  const sandboxCap = Math.min(concurrency, limits.sandboxHobbyCap);
  const previewIds = useMemo(
    () => (sampleIds ? [...sampleIds] : pickSample(jobs, sampleSize, featuredId)),
    // The pick depends on job ids and gaps, not on status, so a running queue does not reshuffle it.
    [sampleIds, sampleSize, featuredId, jobs.length],
  );

  /** Jobs that can run Equip + Fit for real: they already have a rigged LOAR model. */
  function canRunReal(job: QueueJob): boolean {
    return !job.gaps.includes("model") && !job.gaps.includes("rig");
  }

  /** Starts real sandbox fit checks for these jobs, at most sandboxCap at once. */
  function startSandboxRuns(ids: string[]) {
    runRef.current?.abort();
    const controller = new AbortController();
    runRef.current = controller;
    const real = jobsRef.current.filter((job) => ids.includes(job.id) && canRunReal(job));
    setFit(Object.fromEntries(real.map((job) => [job.id, { state: "running" } as FitOutcome])));
    if (!real.length) return;
    setLiveLog([`Starting ${real.length} Vercel Sandbox fit checks, ${sandboxCap} at a time.`]);
    const queue = [...real];
    const worker = async () => {
      for (let job = queue.shift(); job && !controller.signal.aborted; job = queue.shift()) {
        const current = job;
        const prefix = current.name.replace(/\s*\(.*\)$/, "");
        setBackends((map) => ({ ...map, [current.id]: "Vercel Sandbox starting…" }));
        const result = await streamFit(current.id, (line) => setLiveLog((log) => [...log, `${prefix}: ${line}`].slice(-120)), controller.signal);
        const outcome = outcomeOf(result);
        setFit((map) => ({ ...map, [current.id]: outcome }));
        setResults((map) => ({ ...map, [current.id]: result }));
        setBackends((map) => ({ ...map, [current.id]: backendLabel(result) }));
      }
    };
    void Promise.all(Array.from({ length: Math.min(sandboxCap, real.length) }, worker));
  }

  function runSample() {
    const reset = resetJobs(jobsRef.current);
    const only = new Set(pickSample(reset, sampleSize, featuredId));
    setSampleIds(only);
    setSampleSummary(null);
    setBackends({});
    setResults({});
    setSampleRunning(true);
    startSandboxRuns([...only]);
    setJobs(tickQueue(reset, { ...opts, only, fit: {} }));
    setActive(true);
  }

  /** Demo replay of the whole backlog. Starts no sandbox; sampled characters keep their real result. */
  function runAll() {
    const all = jobsRef.current;
    if (!sampleSummary && !window.confirm(`No sample has run yet. Replay all ${all.length} jobs as the demo anyway?`)) return;
    const reset = resetJobs(all);
    setSampleRunning(false);
    setJobs(tickQueue(reset, { ...opts, only: undefined }));
    setActive(true);
  }

  function stop() {
    setActive(false);
    if (runRef.current) {
      runRef.current.abort();
      runRef.current = null;
      setLiveLog((log) => [...log, "Stopped. No new sandboxes start. Ones already running finish on the server."]);
    }
  }

  async function runSandbox(jobId: string) {
    if (sandboxBusy) return;
    setSandboxBusy(true);
    setLiveLog(["Starting Vercel Sandbox…"]);
    setSelectedId(jobId);
    try {
      const result = await streamFit(null, (line) => setLiveLog((lines) => [...lines, line].slice(-80)));
      setBackends((current) => ({ ...current, [jobId]: backendLabel(result) }));
      const fitReport = result.report as FitReport | null;
      if (fitReport && Array.isArray(fitReport.attempts)) setReport(fitReport);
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
    sampleRunning && sampleIds && active ? `local: sample run, ${sampleIds.size} of ${jobs.length} jobs. The rest stay queued.` : null,
    sampleSummary ? `local: ${sampleSummary}` : null,
    backlog.warning ? `local: ${backlog.warning}` : `local: backlog source ${backlog.source} LOAR entities.list.`,
    ...liveLog,
  ].filter((line): line is string => !!line);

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
          <label className="mono">
            SAMPLE{" "}
            <input
              className="field"
              style={{ width: 64 }}
              type="number"
              min={1}
              max={sampleMax}
              value={sampleSize}
              onChange={(event) => setSampleSize(Math.min(sampleMax, Math.max(1, Number(event.target.value) || 1)))}
            />
          </label>
          <button className="gold" type="button" onClick={runSample} disabled={active} title="Real run: Blender in Vercel Sandbox for sampled characters that have a rigged LOAR model.">
            Run sample
          </button>
          <button className="ghost" type="button" onClick={runAll} disabled={active} title="Demo replay of the whole backlog. Starts no sandbox.">
            Demo all {jobs.length}
          </button>
          <button className="ghost" type="button" onClick={stop} disabled={!active && !runRef.current}>
            Stop
          </button>
          <button className="ghost" type="button" onClick={clearBoard} title="The board is saved in this browser and survives a refresh. This clears it back to the LOAR backlog.">
            Reset board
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
      {sampleSummary ? (
        <p className="mono" style={{ marginTop: 0 }}>
          {sampleSummary}
        </p>
      ) : null}
      <p className="mono" style={{ color: "rgba(244,241,232,0.7)", marginTop: 0 }}>
        {needsModel} need a body. {backlog.jobs.length - needsModel} need gear. Tripo starts are {limits.tripoMinIntervalMs}ms apart. Demo cards stay local until a sandbox run returns an id.
      </p>
      <SamplePreview
        jobs={previewIds.map((id) => jobs.find((job) => job.id === id)).filter((job): job is QueueJob => !!job)}
        started={!!sampleIds}
        canRunReal={canRunReal}
        featuredId={featuredId}
        fit={fit}
        results={results}
        selectedId={selected?.id ?? null}
        onSelect={setSelectedId}
      />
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

const BOARD_KEY = "factoryline.board.v1";

type SavedBoard = {
  jobs: QueueJob[];
  fit: Record<string, FitOutcome>;
  results: Record<string, SandboxResult>;
  backends: Record<string, string>;
  sampleIds: string[] | null;
  sampleSummary: string | null;
  sampleRunning: boolean;
  sampleSize: number;
  active: boolean;
  logSummary?: string[];
};

/** Saves the board; drops render images first if the browser's storage is full. */
function saveBoard(board: SavedBoard) {
  try {
    window.localStorage.setItem(BOARD_KEY, JSON.stringify(board));
  } catch {
    const lean = Object.fromEntries(Object.entries(board.results).map(([id, result]) => [id, { ...result, renders: null }]));
    try {
      window.localStorage.setItem(BOARD_KEY, JSON.stringify({ ...board, results: lean }));
    } catch {
      // Storage unavailable (private mode or full). The board still works; it just won't survive a refresh.
    }
  }
}

/**
 * Loads a saved board and lines it up with the current backlog: jobs that left the backlog
 * are dropped, new ones are queued, typed prompts are kept. A sandbox that was still running
 * when the page closed cannot report back to this tab, so it becomes an error (Needs human).
 */
function loadBoard(backlog: Backlog): (SavedBoard & { interrupted: string[] }) | null {
  try {
    const raw = window.localStorage.getItem(BOARD_KEY);
    if (!raw) return null;
    return applySaved(JSON.parse(raw), backlog);
  } catch {
    return null;
  }
}

function applySaved(raw: unknown, backlog: Backlog): (SavedBoard & { interrupted: string[] }) | null {
  let saved: SavedBoard;
  try {
    saved = raw as SavedBoard;
    if (!saved || !Array.isArray(saved.jobs)) return null;
  } catch {
    return null;
  }
  const byId = new Map(saved.jobs.map((job) => [job.id, job]));
  const fresh = seedJobs(backlog);
  const prompts = saved.jobs.filter((job) => job.id.startsWith("prompt-"));
  const jobs = [...prompts, ...fresh.map((job) => {
    const old = byId.get(job.id);
    return old ? { ...job, status: old.status, stageIndex: old.stageIndex, fitSeen: old.fitSeen, hold: old.hold } : job;
  })];
  const ids = new Set(jobs.map((job) => job.id));
  const interrupted: string[] = [];
  const fit: Record<string, FitOutcome> = {};
  for (const [id, outcome] of Object.entries(saved.fit ?? {})) {
    if (!ids.has(id)) continue;
    if (outcome.state === "running") {
      fit[id] = { state: "error", detail: "Page reloaded while this sandbox ran; its result never reached this tab. Run it again." };
      interrupted.push(jobs.find((job) => job.id === id)?.name ?? id);
    } else {
      fit[id] = outcome;
    }
  }
  const backends = { ...(saved.backends ?? {}) };
  for (const name of interrupted) {
    const id = jobs.find((job) => job.name === name)?.id;
    if (id) backends[id] = "Vercel Sandbox result lost on reload";
  }
  return {
    ...saved,
    jobs,
    fit,
    backends,
    results: saved.results ?? {},
    sampleIds: saved.sampleIds?.filter((id) => ids.has(id)) ?? null,
    interrupted,
  };
}

type SandboxResult = {
  ok: boolean;
  backend: string;
  sandboxId: string | null;
  durationMs: number;
  reason: string;
  report: unknown;
  renders?: Record<string, string> | null;
};

/** POSTs /api/sandbox/fit (Wren when jobId is null) and reads its server-sent events until the final result. */
async function streamFit(jobId: string | null, onLine: (line: string) => void, signal?: AbortSignal): Promise<SandboxResult> {
  const failed = (reason: string): SandboxResult => ({ ok: false, backend: "local", sandboxId: null, durationMs: 0, reason, report: null });
  try {
    const response = await fetch("/api/sandbox/fit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(jobId ? { jobId } : {}),
      signal,
    });
    if (!response.ok || !response.body) {
      const text = await response.text();
      onLine(text || `Sandbox route returned ${response.status}.`);
      return failed(text || `Sandbox route returned ${response.status}.`);
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let result: SandboxResult | null = null;
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      const events = buffer.split("\n\n");
      buffer = events.pop() ?? "";
      for (const event of events) {
        const data = event.split("\n").filter((line) => line.startsWith("data: ")).map((line) => line.slice(6)).join("");
        if (!data) continue;
        const parsed = JSON.parse(data) as { type?: string; line?: string; result?: SandboxResult };
        if (parsed.type === "log" && parsed.line) onLine(parsed.line);
        if (parsed.type === "done" && parsed.result) {
          result = parsed.result;
          if (result.reason) onLine(result.reason);
        }
      }
    }
    return result ?? failed("Sandbox stream ended without a result.");
  } catch (error) {
    const message = signal?.aborted ? "Stopped before this sandbox finished." : error instanceof Error ? error.message : "Sandbox stream failed";
    onLine(message);
    return failed(message);
  }
}

function outcomeOf(result: SandboxResult): FitOutcome {
  const report = result.report as FitReport | null;
  if (!result.ok || !report) return { state: "error", detail: result.reason };
  if (report.pass) return { state: "pass" };
  const last = report.attempts[report.attempts.length - 1];
  return { state: "fail", detail: last?.issues[0] ?? "" };
}

function backendLabel(result: SandboxResult): string {
  if (result.backend !== "sandbox" || !result.sandboxId) return "local";
  return `Vercel Sandbox ${result.sandboxId} · ${Math.round(result.durationMs / 1000)}s`;
}

function SamplePreview({
  jobs,
  started,
  canRunReal,
  featuredId,
  fit,
  results,
  selectedId,
  onSelect,
}: {
  jobs: QueueJob[];
  started: boolean;
  canRunReal: (job: QueueJob) => boolean;
  featuredId: string;
  fit: Record<string, FitOutcome>;
  results: Record<string, SandboxResult>;
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  const real = jobs.filter(canRunReal).length;
  return (
    <section className="sample">
      <div className="sample-h">
        <h2>{started ? "Sample run" : "Sample preview"}</h2>
        <span className="mono">
          {jobs.length} characters · {real} run Blender in Vercel Sandbox · {jobs.length - real} replay demo timing
          {started ? "" : " · nothing has started"}
        </span>
      </div>
      <div className="sample-grid">
        {jobs.map((job) => {
          const isReal = canRunReal(job);
          const outcome = fit[job.id];
          const result = results[job.id];
          const report = result?.report as FitReport | null | undefined;
          const last = report?.attempts[report.attempts.length - 1];
          const overlap = last ? Math.max(0, ...Object.values(last.poses)) : null;
          const plan = isReal
            ? "Equip bow → Fit check in Vercel Sandbox"
            : job.id === featuredId
              ? "Featured: recorded fit check"
              : job.gaps.includes("model")
                ? "Needs a body from Tripo · demo replay"
                : "No rig on LOAR · demo replay";
          const [label, kind] = !started
            ? ["Not started", ""]
            : outcome?.state === "running"
              ? ["Blender running", "run"]
              : outcome?.state === "pass"
                ? ["Passed", "ok"]
                : outcome?.state === "fail"
                  ? ["Needs human", "human"]
                  : outcome?.state === "error"
                    ? ["Run failed", "bad"]
                    : job.status === "needs-human"
                      ? ["Needs human", "human"]
                      : job.status === "replayed"
                        ? ["Demo only", ""]
                        : job.status === "queued"
                          ? ["Queued", ""]
                          : ["Replaying", "run"];
          return (
            <button
              key={job.id}
              type="button"
              className={job.id === selectedId ? "sample-tile selected" : "sample-tile"}
              onClick={() => onSelect(job.id)}
            >
              <div className="sample-top">
                {job.imageUrl ? <img src={job.imageUrl} alt="" /> : <span className="ph">{job.name.slice(0, 1)}</span>}
                <div>
                  <h3>{job.name}</h3>
                  <p className={isReal ? "plan real" : "plan"}>{plan}</p>
                  <span className={`pill ${kind}`}>{label}</span>
                </div>
              </div>
              {result?.renders ? (
                <div className="sample-shots">
                  {(["front", "side", "back"] as const).map((view) =>
                    result.renders?.[view] ? <img key={view} src={result.renders[view]} alt={`${job.name} ${view} render`} /> : null,
                  )}
                </div>
              ) : outcome?.state === "running" ? (
                <div className="sample-shots waiting">Renders appear when Blender finishes.</div>
              ) : null}
              {last ? (
                <p className="sample-note">
                  Try {last.try}: {last.pass ? "no overlap" : `${overlap} overlapping triangle pairs`} · gear on {last.gear.bone ?? "nothing"}
                  {last.issues[0] ? <><br />{last.issues[0]}</> : null}
                </p>
              ) : outcome && outcome.state === "error" ? (
                <p className="sample-note">{outcome.detail}</p>
              ) : null}
              {result?.sandboxId ? (
                <p className="backend">
                  {result.sandboxId} · {Math.round(result.durationMs / 1000)}s
                </p>
              ) : null}
            </button>
          );
        })}
      </div>
    </section>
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
