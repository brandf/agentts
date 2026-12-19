// gc — the garbage collector for finished runs (BRA-178).
//
// A completed workflow's queue entry, journal, work dir, and
// per-run blobs linger in the state dir forever unless something
// reclaims them. GC is that something: a workflow like everything
// else — not a script, not an outside cron. It sweeps terminal
// runs, checks age + mark, and collects the eligible ones,
// journaling what it did.
//
// Settled semantics (the BRA-178 open questions, decided in the
// lead's implementation brief — the PM review checks these; the
// Director can overrule):
//
// - Archive before delete: the journal is the audit trail, so GC
//   archives first, then deletes. A collected run's journal + run
//   entry + queue entry + ledger record + frozen hash are copied
//   to `<stateDir>/archive/<runId>/` (the journal file, the run
//   entry, and a `run.json` with the queue entry + ledger record +
//   frozen hash), and only then are the live records removed. The
//   report names the archive path per run. The archive dir is the
//   operator's to prune.
// - The mark: a `keep?: boolean` flag on the queue entry
//   (QueueEntry in src/host.ts), set at submit via `agentts run
//   --keep` (default false). A kept run is never collected. The
//   human-mark verb (`queue keep <runId>`) is a follow-up, not v0.
// - What is collected: the run's queue entry, its journal file
//   (`<stateDir>/journals/<runId>.journal`), its work dir (the
//   `workDir` recorded in the run's input, when one exists under
//   the state dir), and its per-run blobs (the RunEntry snap/out/
//   log paths, src/host.ts:809). After collection the run is
//   un-resumable by design: no queue entry, no frozen path, no
//   snapshot. The ledger record is NEVER deleted — the ledger
//   (`<stateDir>/ledger/run-ledger.jsonl`, one record per terminal
//   run, BRA-165) is append-only by design, and GC appends a
//   `collected` record to it naming the run, the archive path, and
//   the reason (Director ruling, Nov 21, 2026). Frozen closures
//   are NEVER deleted in v0: they are content-addressed by hash
//   and shared by every run with the same workflow source
//   (frozenHash on the entry) — deleting one could break another
//   live run. §D case D5 proves the sharing (two runs, one frozen
//   hash, collect one, the other still resumes).
// - The 30-day clock runs from completion — the `finishedAt`
//   timestamp on the run's ledger record (src/run-ledger.ts:88,
//   the wall timestamp of the terminal event). A run is eligible
//   when `now - finishedAt >= retentionDays` and it is not kept.
//   A kept run stays forever — there is no longer clock. The
//   retention window lives in the PROJECT CONFIG
//   (`project.retentionDays`, default 30, set design §6 /
//   mechanics §11 Q3), not in the run input. A cancelled run
//   leaves no ledger entry (host.ts: a cancelled run is neither
//   done nor failed), so for a cancelled run GC dates from the
//   journal's last wallTs — the same source the ledger builds
//   finishedAt from. A terminal run with neither a ledger record
//   nor a journal wallTs is undated and is never collected
//   (skipped `undated`).
// - Terminal only, always: only runs whose queue-entry status is
//   `done`, `failed`, or `cancelled` are candidates. `queued`,
//   `running`, and `held` runs are never collected, at any age.
//   `held` is not terminal for GC purposes (a held run is waiting
//   on a gate, not finished).
// - Loud, never silent: every collection is journaled — the GC
//   run's own journal carries one event per collected run (one
//   exec trap per collected run, so one trap-result per
//   collection), the ledger gains the `collected` record, and the
//   report lists every collected + every skipped run with its
//   reason. A run skipped because it is kept, live, or too young
//   appears in `skipped` with the reason named.
// - Idempotency: re-running GC over an already-reclaimed run is a
//   no-op — the run appears in `skipped` with the reason
//   `already-collected` (archive exists + no queue entry), not an
//   error and not a second deletion. Exactly one `collected`
//   ledger record per run, ever: the ledger-append trap checks
//   first and appends no duplicate (Quality tightened D9 to pin this).
// - Corrupt-entry guard: guards run before any deletion and fail
//   closed — a corrupt journal or queue entry in the set refuses
//   the WHOLE run and nothing is deleted (§D case D8). The sweep
//   validates the queue file, every journal, and every run entry
//   in the set; ledger lines are corrupt-tolerant by the ledger's
//   own contract (loadLedger skips them, never fatal), so a
//   corrupt ledger line never refuses a GC run.
//
// The workflow's steps (exec traps, direct adapter):
//
// 0. Validate the input (pure): project + run fields present,
//    owner present (never assume launcher == owner — the Director
//    launches with owner set to the lead and never owns),
//    retentionDays a positive number. Any failure refuses the run,
//    writing nothing. GC writes no scratch files of its own — all
//    state changes go through the collect / ledger / finalize
//    traps below.
// 1. Sweep: an inline-python trap reads queue.json + the ledger +
//    the run entries + the journals + the archive dir in-shell and
//    returns one JSON line of FACTS (per queue entry: status, keep,
//    finishedAt, frozenHash, work dir, blob paths; plus the
//    already-collected run ids). The workflow classifies the facts
//    with the pure `classifyRun` helper — the trap decides
//    nothing. A corrupt set refuses the whole run, writing
//    nothing. A sweep whose summary would exceed ~50KB refuses
//    loudly rather than truncating (the trap cap is ~60KB).
// 2. Cancel check (when runId is present): read the run's status
//    from the queue.json in project.stateDir in-shell — the queue
//    the run was submitted into — and refuse, writing nothing,
//    when it is cancelled — check-then-act before any collection.
//    The swept dir (run.stateDir) holds the collected runs'
//    entries, never this run's own entry. When runId is absent the
//    check is skipped (cancelChecked false).
// 3. Dry-run: the plan is clean and nothing is collected; verdict
//    `dry-run`. The eligible runs are carried under `planned`, not
//    `collected`, so the report's completion fields stay truthful
//    (`collected` empty, `archived` 0).
// 4. Collect, one exec trap per eligible run: archive first
//    (`cp -a` the journal + run entry into the archive dir, and a
//    small python step writes `run.json` there from the queue entry
//    + ledger record + frozen hash read from disk), then delete
//    the live paths (`rm -rf`), then verify the paths are gone.
//    A failure stops the run with verdict `failed` and notes
//    naming what was already collected — a re-run is idempotent.
// 5. Ledger, one exec trap per collected run: append the
//    `collected` record (built by the pure `collectedRecordJson`
//    helper — the same shape `buildCollectedRecord` in
//    src/run-ledger.ts builds; the §A tests assert the two agree)
//    to the ledger, but only when no collected record for the run
//    exists yet. The append happens only after the deletion is
//    verified.
// 6. Finalize, one exec trap: rewrite queue.json under the
//    enqueue lock (the host's lock protocol, mirrored in-shell:
//    `<stateDir>/queue.lock/` with holder.json, stale when the
//    holder pid is dead or the lock is older than 30s), removing
//    the collected entries, with the previous good queue backed up
//    to queue.json.bak first (atomic tmp file + rename, mirroring
//    writeQueueLocked).
// 7. Produce a GC report.
//
// Design decisions:
//
// 1. Deletion is via exec traps (`rm -rf`, `mv`, `cp -a`) with
//    paths computed by pure helpers in this file; no separate
//    script. A trap carries only paths + small summaries — never
//    journal/ledger contents. The archive copy runs before the
//    live deletion, and the deletion is verified (paths gone)
//    before the ledger's `collected` record is appended.
// 2. The sweep trap returns facts, not decisions: classification
//    (`classifyRun`) is a pure helper in this file, unit-tested in
//    §A. The trap never decides eligibility.
// 3. The work dir is collected only when the run's input records
//    one (`input.run.workDir` or `input.workDir`) AND it lies
//    under the swept state dir AND it is not the state dir itself
//    and not under the archive dir. A work dir outside the state
//    dir is never touched (it belongs to something else).
// 4. The queue rewrite is the last step and the only queue write:
//    a crash between the ledger append and the finalize leaves a
//    collected run with its queue entry still present, and the
//    next GC run re-collects it (the collect is a no-op on already
//    gone paths, the ledger append sees the duplicate and writes
//    nothing, the finalize removes the entry). A crash mid-collect
//    (between the archive copy and the queue rewrite) is the same
//    shape; the archive holds whatever the first copy wrote.
// 5. Trap-stdout budget: the same ~60KB cap as merge/triage. The
//    sweep returns one JSON line (bounded at ~50KB, refusing
//    loudly above it); the collect trap returns one COLLECTED
//    line; the ledger trap returns one LEDGER line; the finalize
//    returns one QUEUE line; the cancel trap returns one STATUS
//    line. No trap returns a listing, a manifest, or file
//    contents.
//
// Known v0 limits, carried verbatim in every report:
//
// - Frozen closures are never deleted (shared, content-addressed);
//   the human-mark verb (queue keep) is a follow-up; the archive
//   dir is the operator's to prune.

import { exec } from "../../src/agentts";
import { cancelCheckScript, parseRunStatus, shellQuote } from "./triage";

/** Default retention window in days (the 30-day clock, BRA-178). */
export const GC_DEFAULT_RETENTION_DAYS = 30;
/** The collection reason recorded on the ledger's `collected` record. */
export const GC_COLLECTED_REASON = "retention-expired";
/** Sweep-summary bound: the sweep refuses loudly above this many
 * summary bytes rather than risking the ~60KB trap cap. */
export const GC_SWEEP_SUMMARY_MAX_BYTES = 50_000;

/** Per-project config (mechanics §3 — the same shape for every
 * lead workflow). The workflow never reads agentts.project.json
 * itself; the launcher inlines it here. */
export interface GcProjectConfig {
  /** Linear project id/key (e.g. "P-BRA-2"). */
  linearProject: string;
  /** Absolute path of the project's repo (the live tree). */
  repo: string;
  /** Absolute path of the project's AgentTS state dir. */
  stateDir: string;
  /** Lead roster: role -> chat/session id. Carried for future
   * per-lead routing; GC does not dispatch. */
  roster: Record<string, string>;
  /** Numeric thresholds the workflow enforces (unused by GC v0 —
   * carried for the set). */
  thresholds?: Record<string, number>;
  /** The retention window in days (default 30). A terminal run is
   * eligible when `now - finishedAt >= retentionDays` and it is
   * not kept. */
  retentionDays?: number;
}

/** Per-run GC input (the workflow's own contract). */
export interface GcRunInput {
  /** e.g. "BRA-178-GC-2026-11-21". */
  gcId: string;
  /** The state dir being swept. Defaults to project.stateDir
   * (sweeping your own state dir). The §D cases pass a scratch
   * state dir here. */
  stateDir?: string;
  /** Where collected runs are archived. Defaults to
   * `<stateDir>/archive`. */
  archiveDir?: string;
  /** "Now" as ISO (for tests — default the real clock). */
  now?: string;
  /** Plan the collections but collect nothing (default false). */
  dryRun?: boolean;
  /** The run's own id — when present, the workflow checks the run's
   * cancelled flag in project.stateDir/queue.json (the queue the
   * run was submitted into) before collecting. The swept dir
   * (run.stateDir) is never read for this check. */
  runId?: string;
}

/** Input to the GC workflow (two layers, mechanics §3). */
export interface GarbageCollectInput {
  project: GcProjectConfig;
  run: GcRunInput;
  /** Launching session (provenance). */
  launchedBy?: string;
  /** Owning session — the session that executes and drives the run
   * (the lead performing it). Required: never assume launcher ==
   * owner. */
  owner: string;
}

/** One collected run, as reported. */
export interface GcCollected {
  runId: string;
  archivePath: string;
  finishedAt: string;
  ageDays: number;
}

/** One skipped run, as reported. */
export interface GcSkipped {
  runId: string;
  /** kept | live | too-young | already-collected | undated |
   * no-journal. */
  reason: string;
}

/** The GC report — the workflow's output. */
export interface GarbageCollectReport {
  gcId: string;
  /** "done" means the eligible runs were collected. "dry-run"
   * means the plan is clean and nothing was collected. "failed"
   * means the collection did not happen (or stopped part-way —
   * notes name what was already collected). None of these is
   * acceptance. */
  verdict: string;
  dryRun: boolean;
  owner: string;
  launchedBy?: string;
  /** Runs collected by this run. */
  collected: GcCollected[];
  /** Runs the dry-run plan would collect; set only on dry-run
   * reports. `collected` is empty on dry-run, so `archived` is 0 —
   * the plan is visible here, not in the completion fields. */
  planned?: GcCollected[];
  /** Runs seen but not collected, with the reason named. */
  skipped: GcSkipped[];
  /** Runs archived by this run (== collected.length when done). */
  archived: number;
  /** The cancelled flag was checked before the collect step. */
  cancelChecked: boolean;
  /** The run was cancelled when checked. */
  cancelled: boolean;
  /** The known v0 limits, carried verbatim in every report. */
  knownLimit: string;
  /** Every discrepancy, named with its counts. Empty when done. */
  notes: string[];
}

export const GC_KNOWN_LIMIT =
  "v0 limit: frozen closures are never deleted (shared, content-addressed); the human-mark verb (queue keep) is a follow-up; the archive dir is the operator's to prune.";

/** Queue-entry statuses GC treats as terminal (candidates). */
export const GC_TERMINAL_STATUSES = ["done", "failed", "cancelled"] as const;
/** Queue-entry statuses GC never collects, at any age. */
export const GC_LIVE_STATUSES = ["queued", "running", "held"] as const;

/** One queue entry as the sweep reports it (facts only — the
 * workflow classifies). */
export interface SweptRun {
  runId: string;
  status: string;
  keep: boolean;
  workflow: string;
  /** Completion time: the ledger record's finishedAt, else the
   * journal's last wallTs (cancelled runs), else null (undated). */
  finishedAt: string | null;
  frozenHash: string | null;
  /** The run's work dir from its input, when one exists under the
   * swept state dir; else null. */
  workDir: string | null;
  /** The RunEntry snap/out/log paths, when the run entry exists
   * and names them; else null (the conventional paths are derived
   * by livePathsForRun). */
  snap: string | null;
  out: string | null;
  log: string | null;
}

/** The sweep trap's one-line JSON summary (facts, never decisions). */
export interface SweepSummary {
  ok: boolean;
  gcId: string;
  now: string;
  retentionDays: number;
  runs: SweptRun[];
  /** Run ids with an archive dir and/or a collected ledger record
   * and no queue entry — already reclaimed by an earlier GC run. */
  alreadyCollected: string[];
}

/** The archive/live filename stem for a run id — the same rule as
 * host.prefixFor ("/" -> "_"), so a child run id like
 * "trap/child" becomes one flat name, never a nested dir. Pure. */
export function gcPrefixFor(runId: string): string {
  return runId.replace(/\//g, "_");
}

/** True when the queue status is a GC candidate (terminal). Pure. */
export function isTerminalStatus(status: string): boolean {
  return (GC_TERMINAL_STATUSES as readonly string[]).includes(status);
}

/** True when the queue status is never collected, at any age. Pure. */
export function isLiveStatus(status: string): boolean {
  return (GC_LIVE_STATUSES as readonly string[]).includes(status);
}

/** Lexically normalize a path (resolve "." and ".." segments
 * without touching the filesystem — no symlink resolution; the
 * sweep only ever passes absolute paths it built itself). Pure. */
export function normalizePath(p: string): string {
  const absolute = p.startsWith("/");
  const out: string[] = [];
  for (const seg of p.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      out.pop();
      continue;
    }
    out.push(seg);
  }
  return (absolute ? "/" : "") + out.join("/");
}

/** True when `child` lies strictly under `parent` (lexically, after
 * normalization). `child === parent` is NOT under. Pure. */
export function isPathUnder(child: string, parent: string): boolean {
  const c = normalizePath(child);
  const p = normalizePath(parent);
  if (p === "/") return c.startsWith("/") && c !== "/";
  return c.startsWith(p + "/");
}

/** Classify one swept run: collect it, or skip it with the reason
 * named. Pure — unit-tested directly. The decision order is the
 * settled semantics: live first (never, at any age), then kept
 * (never, forever), then undated (never — a run GC cannot date is
 * never collected), then the age check against the retention. */
export function classifyRun(args: {
  status: string;
  keep: boolean;
  finishedAt: string | null;
  nowMs: number;
  retentionDays: number;
}): { decision: "collect" | "skip"; reason: "kept" | "live" | "too-young" | "undated" | null; ageDays: number | null } {
  if (isLiveStatus(args.status)) {
    return { decision: "skip", reason: "live", ageDays: null };
  }
  if (!isTerminalStatus(args.status)) {
    // An unknown status is not a skip — the sweep refuses the whole
    // run on it before classification ever runs. Reaching here
    // means a caller passed one directly: fail closed as live
    // (never collect what is not a known terminal status).
    return { decision: "skip", reason: "live", ageDays: null };
  }
  if (args.keep) {
    return { decision: "skip", reason: "kept", ageDays: null };
  }
  if (args.finishedAt === null) {
    return { decision: "skip", reason: "undated", ageDays: null };
  }
  const finishedMs = Date.parse(args.finishedAt);
  if (Number.isNaN(finishedMs)) {
    return { decision: "skip", reason: "undated", ageDays: null };
  }
  const ageDays = (args.nowMs - finishedMs) / 86_400_000;
  if (ageDays >= args.retentionDays) {
    return { decision: "collect", reason: null, ageDays };
  }
  return { decision: "skip", reason: "too-young", ageDays };
}

/** The archive dir for one run. Pure. */
export function archivePathFor(archiveDir: string, runId: string): string {
  return archiveDir + "/" + gcPrefixFor(runId);
}

/** The live paths GC removes for one collected run. Pure — the
 * delete list is explicit: the journal, the run entry (+ its .bak
 * mirror + its gate-answers file), the conventional per-run blobs
 * (snap/out/log, plus the RunEntry's own paths when they differ),
 * and the work dir when the sweep found one under the state dir.
 * The work dir is EXCLUDED when it is the state dir itself or
 * under the archive dir (the archive is GC's own output, never a
 * run's work dir) — a caller that needs to know why gets the
 * exclusion in the returned `excludedWorkDir` flag. Frozen
 * closures are never in this list (v0: never deleted). */
export function livePathsForRun(args: {
  stateDir: string;
  archiveDir: string;
  runId: string;
  workDir: string | null;
  snap: string | null;
  out: string | null;
  log: string | null;
}): { paths: string[]; journalPath: string; runEntryPath: string; excludedWorkDir: boolean } {
  const prefix = gcPrefixFor(args.runId);
  const journalPath = args.stateDir + "/journals/" + prefix + ".journal";
  const runEntryPath = args.stateDir + "/runs/" + prefix + ".json";
  const paths: string[] = [journalPath, runEntryPath, runEntryPath + ".bak", runEntryPath.replace(/\.json$/, ".gate-answers.json")];
  const conventional = [
    args.stateDir + "/blobs/" + prefix + ".snap",
    args.stateDir + "/slices/" + prefix + ".out",
    args.stateDir + "/slices/" + prefix + ".log",
  ];
  for (const p of conventional) paths.push(p);
  for (const p of [args.snap, args.out, args.log]) {
    if (typeof p === "string" && p !== "" && !paths.includes(p)) paths.push(p);
  }
  let excludedWorkDir = false;
  if (typeof args.workDir === "string" && args.workDir !== "") {
    const w = normalizePath(args.workDir);
    const state = normalizePath(args.stateDir);
    const archive = normalizePath(args.archiveDir);
    if (w === state || isPathUnder(w, archive) || w === archive) {
      excludedWorkDir = true;
    } else if (isPathUnder(w, state)) {
      paths.push(w);
    } else {
      excludedWorkDir = true;
    }
  }
  return { paths, journalPath, runEntryPath, excludedWorkDir };
}

/** Build the `collected` ledger record for a run GC is collecting,
 * as a JSON string — the same shape `buildCollectedRecord` in
 * src/run-ledger.ts builds (the §A tests assert the two agree, so
 * the shape is defined once in the engine and mirrored here
 * rather than imported: a workflow imports only the agentts trap
 * surface and sibling library modules). Pure. */
export function collectedRecordJson(args: {
  runId: string;
  workflow: string;
  finishedAt: string | null;
  archivePath: string;
  reason: string;
  collectedAt: string;
}): string {
  return JSON.stringify({
    version: 1,
    kind: "collected",
    runId: args.runId,
    workflow: args.workflow,
    status: "collected",
    adapter: "gc",
    startedAt: null,
    finishedAt: args.finishedAt,
    wallMs: null,
    gateHoldMs: null,
    traps: { total: 0, byType: {}, jobsCompleted: 0, jobsFailed: 0 },
    tokens: { total: null, reportedTraps: 0, totalTraps: 0 },
    error: null,
    collected: {
      archivePath: args.archivePath,
      reason: args.reason,
      collectedAt: args.collectedAt,
    },
  });
}

/** Parse the sweep trap's one-line JSON summary. Pure — unit-tested
 * directly. Throws loudly on any malformation: a collection
 * planned from a misparsed sweep would delete the wrong runs. */
export function parseSweepSummary(text: string): SweepSummary {
  const line = text
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.startsWith("{") && l.endsWith("}"));
  if (!line) {
    throw new Error("gc: sweep summary has no JSON line: " + JSON.stringify(text.slice(0, 200)));
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch (e) {
    throw new Error("gc: sweep summary is not valid JSON: " + (e as Error).message);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("gc: sweep summary is not a JSON object");
  }
  const o = parsed as Record<string, unknown>;
  if (o.ok !== true) {
    throw new Error("gc: sweep summary says ok is not true: " + JSON.stringify(line.slice(0, 200)));
  }
  if (
    typeof o.gcId !== "string" ||
    typeof o.now !== "string" ||
    typeof o.retentionDays !== "number" ||
    !Array.isArray(o.runs) ||
    !Array.isArray(o.alreadyCollected)
  ) {
    throw new Error("gc: sweep summary is missing fields: " + JSON.stringify(line.slice(0, 200)));
  }
  const runs: SweptRun[] = [];
  for (const raw of o.runs as unknown[]) {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      throw new Error("gc: sweep summary run is not a JSON object");
    }
    const r = raw as Record<string, unknown>;
    if (
      typeof r.runId !== "string" ||
      r.runId === "" ||
      typeof r.status !== "string" ||
      typeof r.keep !== "boolean" ||
      typeof r.workflow !== "string" ||
      !(r.finishedAt === null || typeof r.finishedAt === "string") ||
      !(r.frozenHash === null || typeof r.frozenHash === "string") ||
      !(r.workDir === null || typeof r.workDir === "string") ||
      !(r.snap === null || typeof r.snap === "string") ||
      !(r.out === null || typeof r.out === "string") ||
      !(r.log === null || typeof r.log === "string")
    ) {
      throw new Error("gc: sweep summary run is malformed: " + JSON.stringify(raw).slice(0, 200));
    }
    runs.push({
      runId: r.runId as string,
      status: r.status as string,
      keep: r.keep as boolean,
      workflow: r.workflow as string,
      finishedAt: r.finishedAt as string | null,
      frozenHash: r.frozenHash as string | null,
      workDir: r.workDir as string | null,
      snap: r.snap as string | null,
      out: r.out as string | null,
      log: r.log as string | null,
    });
  }
  const alreadyCollected: string[] = [];
  for (const raw of o.alreadyCollected as unknown[]) {
    if (typeof raw !== "string") {
      throw new Error("gc: sweep summary alreadyCollected entry is not a string");
    }
    alreadyCollected.push(raw);
  }
  return {
    ok: true,
    gcId: o.gcId as string,
    now: o.now as string,
    retentionDays: o.retentionDays as number,
    runs,
    alreadyCollected,
  };
}

/** The first line of a trap's stdout, bounded — the message for a
 * trap that refused or failed. Pure. */
export function trapErrorMessage(stdout: string | undefined): string {
  const text = (stdout ?? "").trim();
  if (!text) return "(no output)";
  return text.split("\n")[0].slice(0, 200);
}

/** Parse a `COLLECTED <runId> <archivePath>` line from a collect
 * trap. Pure — throws loudly when the line is missing or names a
 * different run (a collect that cannot be trusted is worse than
 * no collect at all). */
export function parseCollectLine(text: string, runId: string): string {
  const line = text
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.startsWith("COLLECTED "));
  if (!line) {
    throw new Error("gc: collect trap has no COLLECTED line: " + JSON.stringify(text.slice(0, 200)));
  }
  const m = line.match(/^COLLECTED (\S+) (\S+)$/);
  if (!m) {
    throw new Error("gc: collect line is malformed: " + JSON.stringify(line.slice(0, 200)));
  }
  if (m[1] !== runId) {
    throw new Error("gc: collect trap collected " + m[1] + " but the requested run is " + runId + " — refusing rather than reporting the wrong run");
  }
  return m[2];
}

/** Parse a `LEDGER-APPENDED <runId>` / `LEDGER-DUPLICATE <runId>`
 * line from a ledger-append trap. Pure — throws loudly when the
 * line is missing or names a different run. */
export function parseLedgerLine(text: string, runId: string): "appended" | "duplicate" {
  const line = text
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.startsWith("LEDGER-APPENDED ") || l.startsWith("LEDGER-DUPLICATE "));
  if (!line) {
    throw new Error("gc: ledger trap has no LEDGER line: " + JSON.stringify(text.slice(0, 200)));
  }
  const m = line.match(/^LEDGER-(APPENDED|DUPLICATE) (\S+)$/);
  if (!m || m[2] !== runId) {
    throw new Error("gc: ledger line is malformed or names the wrong run: " + JSON.stringify(line.slice(0, 200)));
  }
  return m[1] === "APPENDED" ? "appended" : "duplicate";
}

/** Parse a `QUEUE-REWROTE <removed> <remaining>` line from the
 * finalize trap. Pure — throws loudly when the line is missing or
 * the removed count is not the number of runs collected. */
export function parseFinalizeLine(text: string, expectedRemoved: number): { removed: number; remaining: number } {
  const line = text
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.startsWith("QUEUE-REWROTE "));
  if (!line) {
    throw new Error("gc: finalize trap has no QUEUE-REWROTE line: " + JSON.stringify(text.slice(0, 200)));
  }
  const m = line.match(/^QUEUE-REWROTE (\d+) (\d+)$/);
  if (!m) {
    throw new Error("gc: finalize line is malformed: " + JSON.stringify(line.slice(0, 200)));
  }
  const removed = parseInt(m[1], 10);
  const remaining = parseInt(m[2], 10);
  if (removed !== expectedRemoved) {
    throw new Error("gc: finalize removed " + removed + " queue entries but " + expectedRemoved + " runs were collected — refusing rather than reporting a partial queue rewrite");
  }
  return { removed, remaining };
}

/** The sweep script: inline python that reads queue.json + the
 * ledger + the run entries + the journals + the archive dir and
 * prints one JSON line of FACTS (never decisions). Exit codes:
 * 0 = swept (the JSON line is on stdout), 2 = the summary would
 * exceed the ~50KB bound (refuse loudly rather than truncate),
 * 3 = the set is corrupt or unreadable (refuse the whole run,
 * nothing deleted). Ledger lines are corrupt-tolerant per the
 * ledger's own contract (skipped, never fatal); a corrupt queue
 * file, journal, or run entry is fatal. Pure — the script's shape
 * is unit-tested; the §D cases drive it end to end. */
export function sweepScript(args: {
  stateDir: string;
  archiveDir: string;
  gcId: string;
  now: string;
  retentionDays: number;
}): string {
  const py = [
    "import json, os, sys",
    "state_dir, archive_dir, gc_id, now_iso, retention = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4], float(sys.argv[5])",
    "MAX_BYTES = " + String(GC_SWEEP_SUMMARY_MAX_BYTES),
    "def die(code, msg):",
    "    print(\"SWEEP-ERROR \" + msg[:200])",
    "    raise SystemExit(code)",
    "queue_path = os.path.join(state_dir, \"queue.json\")",
    "try:",
    "    with open(queue_path) as f:",
    "        queue = json.load(f)",
    "except FileNotFoundError:",
    "    die(3, \"queue.json not found: \" + queue_path)",
    "except ValueError as e:",
    "    die(3, \"queue.json is not valid JSON: \" + str(e)[:150])",
    "if not isinstance(queue, list):",
    "    die(3, \"queue.json is not a JSON array\")",
    "seen_ids = set()",
    "for e in queue:",
    "    if not isinstance(e, dict) or not isinstance(e.get(\"runId\"), str) or e.get(\"runId\") == \"\" or not isinstance(e.get(\"status\"), str):",
    "        die(3, \"corrupt queue entry (no runId/status string): \" + json.dumps(e)[:150])",
    "    if e[\"runId\"] in seen_ids:",
    "        die(3, \"duplicate queue entry for run \" + e[\"runId\"])",
    "    seen_ids.add(e[\"runId\"])",
    "    if e[\"status\"] not in (\"queued\", \"running\", \"held\", \"done\", \"failed\", \"cancelled\"):",
    "        die(3, \"queue entry for run \" + e[\"runId\"] + \" has unknown status \" + json.dumps(e[\"status\"]))",
    "# Ledger: corrupt lines skipped per loadLedger's contract.",
    "ledger_path = os.path.join(state_dir, \"ledger\", \"run-ledger.jsonl\")",
    "terminal = {}",
    "collected_ids = set()",
    "if os.path.exists(ledger_path):",
    "    with open(ledger_path) as f:",
    "        for line in f:",
    "            line = line.strip()",
    "            if not line:",
    "                continue",
    "            try:",
    "                rec = json.loads(line)",
    "            except ValueError:",
    "                continue",
    "            if not isinstance(rec, dict) or not isinstance(rec.get(\"runId\"), str):",
    "                continue",
    "            if rec.get(\"kind\") == \"collected\":",
    "                collected_ids.add(rec[\"runId\"])",
    "                continue",
    "            if rec.get(\"status\") in (\"done\", \"failed\") and isinstance(rec.get(\"finishedAt\"), str):",
    "                prev = terminal.get(rec[\"runId\"])",
    "                if prev is None or rec[\"finishedAt\"] > prev:",
    "                    terminal[rec[\"runId\"]] = rec[\"finishedAt\"]",
    "def prefix(run_id):",
    "    return run_id.replace(\"/\", \"_\")",
    "def last_wall_ts(journal_path):",
    "    last = None",
    "    with open(journal_path) as f:",
    "        for line in f:",
    "            line = line.strip()",
    "            if not line:",
    "                continue",
    "            try:",
    "                ev = json.loads(line)",
    "            except ValueError:",
    "                die(3, \"corrupt journal line in \" + journal_path)",
    "            if isinstance(ev, dict) and isinstance(ev.get(\"wallTs\"), str):",
    "                last = ev[\"wallTs\"]",
    "    return last",
    "def work_dir_of(entry):",
    "    inp = entry.get(\"input\")",
    "    if not isinstance(inp, dict):",
    "        return None",
    "    cand = None",
    "    run_in = inp.get(\"run\")",
    "    if isinstance(run_in, dict) and isinstance(run_in.get(\"workDir\"), str):",
    "        cand = run_in[\"workDir\"]",
    "    elif isinstance(inp.get(\"workDir\"), str):",
    "        cand = inp[\"workDir\"]",
    "    if cand is None:",
    "        return None",
    "    norm = os.path.normpath(cand)",
    "    state_norm = os.path.normpath(state_dir)",
    "    arch_norm = os.path.normpath(archive_dir)",
    "    if norm == state_norm or norm == arch_norm or norm.startswith(arch_norm + os.sep):",
    "        return None",
    "    if norm.startswith(state_norm + os.sep):",
    "        return cand",
    "    return None",
    "runs = []",
    "for e in queue:",
    "    run_id = e[\"runId\"]",
    "    p = prefix(run_id)",
    "    journal_path = os.path.join(state_dir, \"journals\", p + \".journal\")",
    "    journal_ts = None",
    "    if os.path.exists(journal_path):",
    "        journal_ts = last_wall_ts(journal_path)",
    "    run_entry_path = os.path.join(state_dir, \"runs\", p + \".json\")",
    "    snap = out = log = None",
    "    if os.path.exists(run_entry_path):",
    "        try:",
    "            with open(run_entry_path) as f:",
    "                rent = json.load(f)",
    "        except ValueError as ex:",
    "            die(3, \"corrupt run entry for \" + run_id + \": \" + str(ex)[:150])",
    "        if not isinstance(rent, dict):",
    "            die(3, \"corrupt run entry for \" + run_id + \": not a JSON object\")",
    "        if isinstance(rent.get(\"snap\"), str):",
    "            snap = rent[\"snap\"]",
    "        if isinstance(rent.get(\"out\"), str):",
    "            out = rent[\"out\"]",
    "        if isinstance(rent.get(\"log\"), str):",
    "            log = rent[\"log\"]",
    "    finished = terminal.get(run_id)",
    "    if finished is None:",
    "        finished = journal_ts",
    "    runs.append({",
    "        \"runId\": run_id,",
    "        \"status\": e[\"status\"],",
    "        \"keep\": e.get(\"keep\") is True,",
    "        \"workflow\": e.get(\"workflowPath\") if isinstance(e.get(\"workflowPath\"), str) else \"\",",
    "        \"finishedAt\": finished,",
    "        \"frozenHash\": e.get(\"frozenHash\") if isinstance(e.get(\"frozenHash\"), str) else None,",
    "        \"workDir\": work_dir_of(e),",
    "        \"snap\": snap, \"out\": out, \"log\": log,",
    "    })",
    "# Already-collected: an archive dir and/or a collected ledger",
    "# record with no queue entry — reclaimed by an earlier GC run.",
    "already = set()",
    "if os.path.isdir(archive_dir):",
    "    for name in os.listdir(archive_dir):",
    "        if os.path.isdir(os.path.join(archive_dir, name)) and name not in seen_ids:",
    "            already.add(name)",
    "for rid in collected_ids:",
    "    if rid not in seen_ids:",
    "        already.add(rid)",
    "summary = {\"ok\": True, \"gcId\": gc_id, \"now\": now_iso, \"retentionDays\": retention, \"runs\": runs, \"alreadyCollected\": sorted(already)}",
    "text = json.dumps(summary)",
    "if len(text.encode(\"utf-8\")) > MAX_BYTES:",
    "    die(2, \"sweep summary is \" + str(len(text.encode(\"utf-8\"))) + \" bytes, over the \" + str(MAX_BYTES) + \" bound — refusing rather than truncating\")",
    "print(text)",
  ];
  return (
    "python3 - " +
    shellQuote(args.stateDir) +
    " " +
    shellQuote(args.archiveDir) +
    " " +
    shellQuote(args.gcId) +
    " " +
    shellQuote(args.now) +
    " " +
    shellQuote(String(args.retentionDays)) +
    " <<'GC_SWEEP_PY'\n" +
    py.join("\n") +
    "\nGC_SWEEP_PY"
  );
}

/** The per-run collect script: archive first, then delete the live
 * paths, then verify the paths are gone. The archive copy (`cp -a`)
 * runs before the live deletion; a small python step writes
 * `run.json` into the archive from the queue entry + ledger record
 * + frozen hash read from disk (never through a trap return). The
 * copy steps tolerate already-gone sources (a re-run over a run a
 * crashed earlier GC run already archived) — `rm -rf` tolerates
 * missing paths and the verification passes when they are gone.
 * Exit 0 = COLLECTED line on stdout; 1 = the collect failed (the
 * COLLECT-ERROR line names it) — the workflow stops with verdict
 * `failed` and notes naming what was already collected. Pure —
 * the script's shape is unit-tested; the §D cases drive it end to
 * end. */
export function collectRunScript(args: {
  stateDir: string;
  archiveDir: string;
  runId: string;
  finishedAt: string | null;
  workflow: string;
  frozenHash: string | null;
  collectedAt: string;
  deletePaths: string[];
  journalPath: string;
  runEntryPath: string;
}): string {
  const archive = archivePathFor(args.archiveDir, args.runId);
  const py = [
    "import json, os, sys",
    "state_dir, run_id, run_json, finished_at, workflow, frozen, collected_at = sys.argv[1:8]",
    "queue_path = os.path.join(state_dir, \"queue.json\")",
    "try:",
    "    with open(queue_path) as f:",
    "        queue = json.load(f)",
    "except Exception as e:",
    "    print(\"COLLECT-ERROR cannot read queue.json: \" + str(e)[:150])",
    "    raise SystemExit(1)",
    "entry = None",
    "for e in queue:",
    "    if isinstance(e, dict) and e.get(\"runId\") == run_id:",
    "        entry = e",
    "        break",
    "if entry is None:",
    "    print(\"COLLECT-ERROR no queue entry for run \" + run_id)",
    "    raise SystemExit(1)",
    "ledger_rec = None",
    "ledger_path = os.path.join(state_dir, \"ledger\", \"run-ledger.jsonl\")",
    "if os.path.exists(ledger_path):",
    "    with open(ledger_path) as f:",
    "        for line in f:",
    "            line = line.strip()",
    "            if not line:",
    "                continue",
    "            try:",
    "                rec = json.loads(line)",
    "            except ValueError:",
    "                continue",
    "            if isinstance(rec, dict) and rec.get(\"runId\") == run_id and rec.get(\"kind\") != \"collected\" and rec.get(\"status\") in (\"done\", \"failed\"):",
    "                ledger_rec = rec",
    "doc = {\"queueEntry\": entry, \"ledgerRecord\": ledger_rec, \"frozenHash\": frozen if frozen != \"\" else None, \"finishedAt\": finished_at if finished_at != \"\" else None, \"workflow\": workflow, \"archivedAt\": collected_at}",
    "with open(run_json, \"w\") as f:",
    "    json.dump(doc, f, indent=2)",
    "    f.write(\"\\n\")",
  ];
  const lines: string[] = [];
  lines.push("mkdir -p " + shellQuote(archive));
  lines.push("if [ -e " + shellQuote(args.journalPath) + " ]; then cp -a " + shellQuote(args.journalPath) + " " + shellQuote(archive + "/journal") + "; fi");
  lines.push("if [ -e " + shellQuote(args.runEntryPath) + " ]; then cp -a " + shellQuote(args.runEntryPath) + " " + shellQuote(archive + "/run-entry.json") + "; fi");
  lines.push(
    "python3 - " +
      shellQuote(args.stateDir) +
      " " +
      shellQuote(args.runId) +
      " " +
      shellQuote(archive + "/run.json") +
      " " +
      shellQuote(args.finishedAt ?? "") +
      " " +
      shellQuote(args.workflow) +
      " " +
      shellQuote(args.frozenHash ?? "") +
      " " +
      shellQuote(args.collectedAt) +
      " <<'GC_RUNJSON_PY'\n" +
      py.join("\n") +
      "\nGC_RUNJSON_PY",
  );
  if (args.deletePaths.length > 0) {
    lines.push("rm -rf " + args.deletePaths.map((p) => shellQuote(p)).join(" "));
    for (const p of args.deletePaths) {
      // printf with quoted arguments — the run id and the path
      // never sit raw inside a double-quoted string.
      lines.push(
        "if [ -e " +
          shellQuote(p) +
          " ]; then printf 'COLLECT-ERROR %s path still exists: %s\\n' " +
          shellQuote(args.runId) +
          " " +
          shellQuote(p) +
          "; exit 1; fi",
      );
    }
  }
  lines.push("echo " + shellQuote("COLLECTED " + args.runId + " " + archive));
  return lines.join("\n");
}

/** The per-run ledger-append script: append the `collected` record
 * (one JSON line, passed as an argument — never built in-shell)
 * to the ledger, but only when no collected record for the run
 * exists yet. Exit 0 = LEDGER-APPENDED or LEDGER-DUPLICATE on
 * stdout (a duplicate is a no-op, not a failure); 1 = the append
 * failed (LEDGER-ERROR names it). Pure — the script's shape is
 * unit-tested; the §D cases drive it end to end. */
export function appendLedgerScript(args: { stateDir: string; runId: string; recordJson: string }): string {
  const py = [
    "import json, os, sys",
    "state_dir, run_id, record = sys.argv[1], sys.argv[2], sys.argv[3]",
    "ledger_path = os.path.join(state_dir, \"ledger\", \"run-ledger.jsonl\")",
    "if os.path.exists(ledger_path):",
    "    with open(ledger_path) as f:",
    "        for line in f:",
    "            line = line.strip()",
    "            if not line:",
    "                continue",
    "            try:",
    "                rec = json.loads(line)",
    "            except ValueError:",
    "                continue",
    "            if isinstance(rec, dict) and rec.get(\"kind\") == \"collected\" and rec.get(\"runId\") == run_id:",
    "                print(\"LEDGER-DUPLICATE \" + run_id)",
    "                raise SystemExit(0)",
    "try:",
    "    os.makedirs(os.path.dirname(ledger_path), exist_ok=True)",
    "    with open(ledger_path, \"a\") as f:",
    "        f.write(record + \"\\n\")",
    "except OSError as e:",
    "    print(\"LEDGER-ERROR cannot append to the ledger: \" + str(e)[:150])",
    "    raise SystemExit(1)",
    "print(\"LEDGER-APPENDED \" + run_id)",
  ];
  return (
    "python3 - " +
    shellQuote(args.stateDir) +
    " " +
    shellQuote(args.runId) +
    " " +
    shellQuote(args.recordJson) +
    " <<'GC_LEDGER_PY'\n" +
    py.join("\n") +
    "\nGC_LEDGER_PY"
  );
}

/** The finalize script: rewrite queue.json under the enqueue lock,
 * removing the collected entries. The lock protocol mirrors the
 * host's (src/host.ts, BRA-82): the lock is a directory
 * `<stateDir>/queue.lock/` holding `holder.json` {pid, startedAt,
 * command}; a lock is stale when its holder pid is dead or the
 * lock is older than 30s; a live lock makes the acquirer wait
 * (polling) up to 30s and then refuse loudly. The previous good
 * queue is backed up to queue.json.bak first, and the new queue is
 * written to a temp file and renamed (atomic, mirroring
 * writeQueueLocked). Exit 0 = QUEUE-REWROTE line on stdout;
 * 1 = the lock could not be acquired or the write failed;
 * 3 = queue.json missing or unparsable (nothing rewritten). Pure —
 * the script's shape is unit-tested; the §D cases drive it end to
 * end. */
export function finalizeQueueScript(args: { stateDir: string; collectedRunIds: string[] }): string {
  const py = [
    "import json, os, shutil, sys, time",
    "state_dir, ids = sys.argv[1], set(json.loads(sys.argv[2]))",
    "queue_path = os.path.join(state_dir, \"queue.json\")",
    "lock_dir = os.path.join(state_dir, \"queue.lock\")",
    "holder_path = os.path.join(lock_dir, \"holder.json\")",
    "STALE_MS = 30000",
    "WAIT_MS = 30000",
    "def lock_age_ms():",
    "    try:",
    "        return (time.time() * 1000) - (os.stat(lock_dir).st_mtime * 1000)",
    "    except OSError:",
    "        return float(\"inf\")",
    "def holder_pid():",
    "    try:",
    "        with open(holder_path) as f:",
    "            return json.load(f).get(\"pid\")",
    "    except Exception:",
    "        return None",
    "def pid_dead(pid):",
    "    if not isinstance(pid, int):",
    "        return False",
    "    try:",
    "        os.kill(pid, 0)",
    "        return False",
    "    except ProcessLookupError:",
    "        return True",
    "    except PermissionError:",
    "        return False",
    "    except OSError:",
    "        return False",
    "def is_stale():",
    "    pid = holder_pid()",
    "    if pid is not None and pid_dead(pid):",
    "        return True",
    "    return lock_age_ms() > STALE_MS",
    "def acquire():",
    "    deadline = time.time() + WAIT_MS / 1000.0",
    "    while True:",
    "        try:",
    "            os.mkdir(lock_dir)",
    "            with open(holder_path, \"w\") as f:",
    "                json.dump({\"pid\": os.getpid(), \"startedAt\": time.strftime(\"%Y-%m-%dT%H:%M:%SZ\", time.gmtime()), \"command\": \"gc-finalize\"}, f)",
    "            return True",
    "        except FileExistsError:",
    "            pass",
    "        if is_stale():",
    "            try:",
    "                shutil.rmtree(lock_dir)",
    "            except OSError:",
    "                pass",
    "            continue",
    "        if time.time() > deadline:",
    "            return False",
    "        time.sleep(0.05)",
    "def release():",
    "    try:",
    "        if holder_pid() == os.getpid():",
    "            shutil.rmtree(lock_dir)",
    "    except OSError:",
    "        pass",
    "if not acquire():",
    "    print(\"QUEUE-ERROR the enqueue lock is held by a live process — refusing rather than rewriting the queue under contention\")",
    "    raise SystemExit(1)",
    "try:",
    "    try:",
    "        with open(queue_path) as f:",
    "            queue = json.load(f)",
    "    except FileNotFoundError:",
    "        print(\"QUEUE-ERROR queue.json not found: \" + queue_path)",
    "        raise SystemExit(3)",
    "    except ValueError as e:",
    "        print(\"QUEUE-ERROR queue.json is not valid JSON: \" + str(e)[:150])",
    "        raise SystemExit(3)",
    "    if not isinstance(queue, list):",
    "        print(\"QUEUE-ERROR queue.json is not a JSON array\")",
    "        raise SystemExit(3)",
    "    kept = [e for e in queue if not (isinstance(e, dict) and e.get(\"runId\") in ids)]",
    "    removed = len(queue) - len(kept)",
    "    try:",
    "        shutil.copyfile(queue_path, queue_path + \".bak\")",
    "    except OSError as e:",
    "        print(\"QUEUE-ERROR cannot back up queue.json: \" + str(e)[:150])",
    "        raise SystemExit(1)",
    "    tmp_path = queue_path + \".gc-tmp\"",
    "    try:",
    "        with open(tmp_path, \"w\") as f:",
    "            json.dump(kept, f, indent=2)",
    "            f.write(\"\\n\")",
    "        os.replace(tmp_path, queue_path)",
    "    except OSError as e:",
    "        print(\"QUEUE-ERROR cannot rewrite queue.json: \" + str(e)[:150])",
    "        raise SystemExit(1)",
    "    print(\"QUEUE-REWROTE %d %d\" % (removed, len(kept)))",
    "finally:",
    "    release()",
  ];
  return (
    "python3 - " +
    shellQuote(args.stateDir) +
    " " +
    shellQuote(JSON.stringify(args.collectedRunIds)) +
    " <<'GC_FINALIZE_PY'\n" +
    py.join("\n") +
    "\nGC_FINALIZE_PY"
  );
}

/** Assemble the report and its verdict from the step results. Pure —
 * unit-tested directly. The verdict is "done" only when the
 * eligible runs were collected (or there was nothing eligible);
 * "dry-run" when the plan is clean and nothing was collected;
 * "failed" otherwise. Every failure is named in notes with its
 * counts. */
export function buildGcReport(args: {
  gcId: string;
  verdict: "done" | "failed" | "dry-run";
  dryRun: boolean;
  owner: string;
  launchedBy?: string;
  collected: GcCollected[];
  /** Runs the dry-run plan would collect; set only on dry-run
   * reports (see the `planned` field on the report). */
  planned?: GcCollected[];
  skipped: GcSkipped[];
  cancelChecked: boolean;
  cancelled: boolean;
  /** Refusal reasons — carried verbatim at the head of notes. */
  extraNotes?: string[];
}): GarbageCollectReport {
  const notes: string[] = [...(args.extraNotes ?? [])];
  if (args.cancelled) {
    notes.push("run cancelled — GC refused, nothing was collected");
  }
  if (args.verdict === "done" && args.collected.length === 0) {
    notes.push("nothing eligible — no runs were collected");
  }
  return {
    gcId: args.gcId,
    verdict: args.verdict,
    dryRun: args.dryRun,
    owner: args.owner,
    launchedBy: args.launchedBy,
    collected: args.collected,
    planned: args.planned,
    skipped: args.skipped,
    archived: args.collected.length,
    cancelChecked: args.cancelChecked,
    cancelled: args.cancelled,
    knownLimit: GC_KNOWN_LIMIT,
    notes,
  };
}

export default function collectRuns(input: GarbageCollectInput): GarbageCollectReport {
  const dryRun = input.run.dryRun ?? false;
  const retentionDays = input.project.retentionDays ?? GC_DEFAULT_RETENTION_DAYS;
  const stateDir = input.run.stateDir ?? input.project.stateDir;
  const archiveDir = input.run.archiveDir ?? stateDir + "/archive";
  const nowIso = input.run.now ?? new Date().toISOString();
  const nowMs = Date.parse(nowIso);

  // Whether the cancel check ran (set true by step 2 when a runId is
  // present). Declared here so the `refused` helper reports it live.
  let cancelChecked = false;
  const refused = (extraNotes: string[]): GarbageCollectReport =>
    buildGcReport({
      gcId: input.run.gcId,
      verdict: "failed",
      dryRun,
      owner: input.owner,
      launchedBy: input.launchedBy,
      collected: [],
      skipped: [],
      // The cancel flag is read live: a refusal after the cancel
      // check ran (e.g. a collect failure) reports cancelChecked
      // true. Early refusals (validation, sweep, cancel-check
      // failure) run before or during the check and report false.
      cancelChecked,
      cancelled: false,
      extraNotes,
    });

  // 0. Validate the input (pure): every field the workflow needs
  // must be present before any trap runs. The owner is required —
  // never assume launcher == owner.
  if (typeof input.project !== "object" || input.project === null) {
    return refused(["gc: input has no project object"]);
  }
  if (typeof input.run !== "object" || input.run === null) {
    return refused(["gc: input has no run object"]);
  }
  if (typeof input.run.gcId !== "string" || input.run.gcId === "") {
    return refused(["gc: run has no gcId string"]);
  }
  if (typeof input.owner !== "string" || input.owner === "") {
    return refused(["gc: input has no owner string — the owner is the driving session, never assumed from the launcher"]);
  }
  if (typeof input.project.linearProject !== "string" || input.project.linearProject === "") {
    return refused(["gc: project has no linearProject string"]);
  }
  if (typeof input.project.repo !== "string" || input.project.repo === "") {
    return refused(["gc: project has no repo string"]);
  }
  if (typeof input.project.stateDir !== "string" || input.project.stateDir === "") {
    return refused(["gc: project has no stateDir string"]);
  }
  if (typeof stateDir !== "string" || stateDir === "") {
    return refused(["gc: run has no stateDir string"]);
  }
  if (typeof archiveDir !== "string" || archiveDir === "") {
    return refused(["gc: run has no archiveDir string"]);
  }
  if (typeof retentionDays !== "number" || !(retentionDays > 0)) {
    return refused(["gc: retentionDays " + String(retentionDays) + " is not a positive number"]);
  }
  if (Number.isNaN(nowMs)) {
    return refused(["gc: run.now is not a parseable ISO date: " + JSON.stringify(input.run.now ?? null)]);
  }

  // 1. Sweep: read the set in-shell and return one JSON line of
  // facts. A corrupt set refuses the whole run, writing nothing;
  // an over-bound summary refuses loudly rather than truncating.
  const sweep = exec({
    cmd: "/bin/sh",
    args: [
      "-c",
      sweepScript({
        stateDir,
        archiveDir,
        gcId: input.run.gcId,
        now: nowIso,
        retentionDays,
      }),
    ],
  });
  if (sweep.exitCode === 2) {
    return refused(["sweep: " + trapErrorMessage(sweep.stdout)]);
  }
  if (sweep.exitCode === 3) {
    return refused(["sweep: corrupt set — " + trapErrorMessage(sweep.stdout)]);
  }
  if (sweep.exitCode !== 0) {
    throw new Error(
      "gc: sweep failed unexpectedly (rc " +
        sweep.exitCode +
        "): " +
        ((sweep.stderr ?? "") + (sweep.stdout ?? "")).slice(0, 200),
    );
  }
  let summary: SweepSummary;
  try {
    summary = parseSweepSummary(sweep.stdout);
  } catch (e) {
    throw new Error("gc: sweep summary is malformed: " + (e as Error).message);
  }
  if (summary.gcId !== input.run.gcId) {
    return refused([
      "sweep summary names gcId " + summary.gcId + " but the requested gcId is " + input.run.gcId + " — refusing rather than collecting from the wrong sweep",
    ]);
  }

  // 1b. Classify the facts (pure): eligible vs skipped, with the
  // reason named for every skipped run. Already-collected runs
  // (archive + no queue entry) skip with that reason.
  const eligible: { run: SweptRun; ageDays: number }[] = [];
  const skipped: GcSkipped[] = [];
  for (const run of summary.runs) {
    const c = classifyRun({
      status: run.status,
      keep: run.keep,
      finishedAt: run.finishedAt,
      nowMs,
      retentionDays,
    });
    if (c.decision === "collect") {
      eligible.push({ run, ageDays: c.ageDays ?? 0 });
    } else {
      skipped.push({ runId: run.runId, reason: c.reason ?? "live" });
    }
  }
  for (const runId of summary.alreadyCollected) {
    skipped.push({ runId, reason: "already-collected" });
  }

  // 2. Cancel check (when runId is present): read the run's status
  // from queue.json in-shell and refuse, writing nothing, when it
  // is cancelled. Check-then-act before any collection. The check
  // reads project.stateDir — the state dir the run's queue entry
  // lives in (the swept dir is run.stateDir; in tests they differ).
  // The swept dir holds the collected runs' entries, never this
  // run's own entry, so the check must not read the swept queue:
  // a cancelled entry for this runId in the swept queue is a swept
  // run's stale entry, not this run's cancellation (test D7c).
  if (input.run.runId !== undefined && input.run.runId !== "") {
    const check = exec({
      cmd: "/bin/sh",
      args: ["-c", cancelCheckScript(input.project.stateDir, input.run.runId)],
    });
    if (check.exitCode === 2) {
      return refused(["cancel check: no queue entry for run " + input.run.runId]);
    }
    if (check.exitCode === 3) {
      return refused(["cancel check: " + (check.stdout ?? "").trim().slice(0, 200)]);
    }
    if (check.exitCode !== 0) {
      throw new Error(
        "gc: cancel check failed unexpectedly (rc " +
          check.exitCode +
          "): " +
          ((check.stderr ?? "") + (check.stdout ?? "")).slice(0, 200),
      );
    }
    let status: string;
    try {
      status = parseRunStatus(check.stdout);
    } catch (e) {
      throw new Error("gc: cancel status is malformed: " + (e as Error).message);
    }
    cancelChecked = true;
    if (status === "cancelled") {
      return buildGcReport({
        gcId: input.run.gcId,
        verdict: "failed",
        dryRun,
        owner: input.owner,
        launchedBy: input.launchedBy,
        collected: [],
        skipped,
        cancelChecked: true,
        cancelled: true,
      });
    }
  }

  // 3. Dry-run: the plan is clean and nothing is collected.
  if (dryRun) {
    return buildGcReport({
      gcId: input.run.gcId,
      verdict: "dry-run",
      dryRun: true,
      owner: input.owner,
      launchedBy: input.launchedBy,
      collected: [],
      planned: eligible.map((e) => ({
        runId: e.run.runId,
        archivePath: archivePathFor(archiveDir, e.run.runId),
        finishedAt: e.run.finishedAt ?? "",
        ageDays: e.ageDays,
      })),
      skipped,
      cancelChecked,
      cancelled: false,
      extraNotes: ["dry-run: the plan is clean, nothing was collected"],
    });
  }

  // 4–5. Collect each eligible run (archive, delete, verify), then
  // append its `collected` ledger record. A failure stops the run
  // with verdict `failed` and notes naming what was already
  // collected — a re-run is idempotent.
  const collected: GcCollected[] = [];
  const excludedWorkDirs: string[] = [];
  for (const { run, ageDays } of eligible) {
    const archivePath = archivePathFor(archiveDir, run.runId);
    const live = livePathsForRun({
      stateDir,
      archiveDir,
      runId: run.runId,
      workDir: run.workDir,
      snap: run.snap,
      out: run.out,
      log: run.log,
    });
    const collect = exec({
      cmd: "/bin/sh",
      args: [
        "-c",
        collectRunScript({
          stateDir,
          archiveDir,
          runId: run.runId,
          finishedAt: run.finishedAt,
          workflow: run.workflow,
          frozenHash: run.frozenHash,
          collectedAt: nowIso,
          deletePaths: live.paths,
          journalPath: live.journalPath,
          runEntryPath: live.runEntryPath,
        }),
      ],
    });
    if (collect.exitCode !== 0) {
      return buildGcReport({
        gcId: input.run.gcId,
        verdict: "failed",
        dryRun,
        owner: input.owner,
        launchedBy: input.launchedBy,
        collected,
        skipped,
        cancelChecked,
        cancelled: false,
        extraNotes: [
          "collect failed for run " +
            run.runId +
            ": " +
            trapErrorMessage(collect.stdout) +
            " — " +
            collected.length +
            " run(s) already collected this run (" +
            collected.map((c) => c.runId).join(", ") +
            "); re-running GC is idempotent",
        ],
      });
    }
    let collectedArchive: string;
    try {
      collectedArchive = parseCollectLine(collect.stdout, run.runId);
    } catch (e) {
      throw new Error("gc: collect trap for " + run.runId + " is malformed: " + (e as Error).message);
    }
    if (collectedArchive !== archivePath) {
      return buildGcReport({
        gcId: input.run.gcId,
        verdict: "failed",
        dryRun,
        owner: input.owner,
        launchedBy: input.launchedBy,
        collected,
        skipped,
        cancelChecked,
        cancelled: false,
        extraNotes: [
          "collect trap for run " + run.runId + " archived to " + collectedArchive + " but the planned archive path is " + archivePath + " — refusing rather than reporting the wrong archive",
        ],
      });
    }
    if (live.excludedWorkDir && run.workDir !== null) {
      excludedWorkDirs.push(run.runId + " (" + run.workDir + ")");
    }
    // 5. Ledger: append the `collected` record only after the
    // deletion is verified — and only when no collected record
    // for the run exists yet (exactly one per run, ever).
    const recordJson = collectedRecordJson({
      runId: run.runId,
      workflow: run.workflow,
      finishedAt: run.finishedAt,
      archivePath,
      reason: GC_COLLECTED_REASON,
      collectedAt: nowIso,
    });
    const ledger = exec({
      cmd: "/bin/sh",
      args: ["-c", appendLedgerScript({ stateDir, runId: run.runId, recordJson })],
    });
    if (ledger.exitCode !== 0) {
      return buildGcReport({
        gcId: input.run.gcId,
        verdict: "failed",
        dryRun,
        owner: input.owner,
        launchedBy: input.launchedBy,
        collected,
        skipped,
        cancelChecked,
        cancelled: false,
        extraNotes: [
          "ledger append failed for run " +
            run.runId +
            " (its live paths are already deleted and archived to " +
            archivePath +
            "): " +
            trapErrorMessage(ledger.stdout) +
            " — re-running GC finishes the collection idempotently",
        ],
      });
    }
    let ledgerResult: "appended" | "duplicate";
    try {
      ledgerResult = parseLedgerLine(ledger.stdout, run.runId);
    } catch (e) {
      throw new Error("gc: ledger trap for " + run.runId + " is malformed: " + (e as Error).message);
    }
    if (ledgerResult === "duplicate") {
      skipped.push({ runId: run.runId, reason: "already-collected" });
    }
    collected.push({
      runId: run.runId,
      archivePath,
      finishedAt: run.finishedAt ?? "",
      ageDays,
    });
  }

  // 6. Finalize: rewrite queue.json under the enqueue lock,
  // removing the collected entries (skipped when nothing was
  // collected — no queue change is needed).
  if (collected.length > 0) {
    const finalize = exec({
      cmd: "/bin/sh",
      args: [
        "-c",
        finalizeQueueScript({ stateDir, collectedRunIds: collected.map((c) => c.runId) }),
      ],
    });
    if (finalize.exitCode !== 0) {
      return buildGcReport({
        gcId: input.run.gcId,
        verdict: "failed",
        dryRun,
        owner: input.owner,
        launchedBy: input.launchedBy,
        collected,
        skipped,
        cancelChecked,
        cancelled: false,
        extraNotes: [
          "finalize failed: " +
            trapErrorMessage(finalize.stdout) +
            " — " +
            collected.length +
            " run(s) are archived + ledger-recorded (" +
            collected.map((c) => c.runId).join(", ") +
            ") but their queue entries are still present; re-running GC removes them idempotently",
        ],
      });
    }
    try {
      parseFinalizeLine(finalize.stdout, collected.length);
    } catch (e) {
      throw new Error("gc: finalize trap is malformed: " + (e as Error).message);
    }
  }

  // 7. Report. The verdict is evidence, NOT acceptance.
  const extraNotes: string[] = [];
  if (excludedWorkDirs.length > 0) {
    extraNotes.push(
      "work dir excluded from deletion (outside the state dir, the state dir itself, or under the archive dir) for " +
        excludedWorkDirs.join(", "),
    );
  }
  return buildGcReport({
    gcId: input.run.gcId,
    verdict: "done",
    dryRun,
    owner: input.owner,
    launchedBy: input.launchedBy,
    collected,
    skipped,
    cancelChecked,
    cancelled: false,
    extraNotes,
  });
}
