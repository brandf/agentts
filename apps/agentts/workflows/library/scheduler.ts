// scheduler — the dynamic scheduler's lead-facing surface (BRA-160).
//
// The scheduler itself is engine code (src/scheduler.ts — pure
// selection: owner routing, run queues + work-stealing, the
// serial-commit lock — plus the pure `detectDeadOwners`). The server
// owns the store and the endpoints (src/worker-server.ts:
// POST /reassign-run, GET /owners). This file is the thin workflow
// surface over ONE of those operations: reassigning a run to a new
// owner, the Director's supervisor operation for a dead or
// unresponsive owner.
//
// What this file does NOT carry, and why:
// - Dead-owner DETECTION has no workflow entry here. Detection is a
//   query, not an operation: the Director's supervision check reads
//   GET /owners (the engine's liveness signals) and applies the pure
//   `detectDeadOwners` from scheduler.ts. A workflow entry that only
//   wrapped a GET would be ceremony, not an operation. When the
//   leadLoop skeleton lands, its supervision step imports
//   `detectDeadOwners` directly — the same way daily-feed imports
//   `parseGoalOrder` from triage.
// - The scheduler's per-cycle assignment computation (the old BRA-160
//   issue text: "compute worker count + assignment per cycle from the
//   dependency/conflict graph") is NOT a workflow: the assignment IS
//   the engine's per-get-job selection. A workflow that recomputed it
//   would be a second scheduler that could disagree with the first.
//
// The workflow's steps (exec traps, direct adapter):
//
// 0. Validate the input (pure): project + run fields present, owner
//    present (never assume launcher == owner — the Director launches
//    with owner set to the lead performing the reassignment and never
//    owns), targetRunId + newOwner + serverUrl present. Any failure
//    refuses the run, writing nothing.
// 1. Cancel check (when runId is present): read the run's status
//    from the queue.json in stateDir in-shell and refuse, writing
//    nothing, when it is cancelled — check-then-act before the
//    reassign step. The driver also checks before each drive step;
//    this is the workflow's own gate for the mutation. When runId
//    is absent the check is skipped (cancelChecked false).
// 2. Reassign: a bun script (scripts/scheduler-reassign.ts) POSTs
//    /reassign-run to the server URL from the input and writes the
//    full response to a file in workDir — the response never crosses
//    a trap boundary. Only a one-line JSON summary returns. Exit 1
//    = the server refused (run not found, bad input — the message
//    names it); exit 2 = unreachable or malformed. Both refuse the
//    run, and a refusal means NOTHING was retagged: the server
//    updates the run record first and retags only after the record
//    update succeeds, so a failed record update retags nothing.
// 3. Produce a reassign report. The verdict is evidence, NOT
//    acceptance: the Director reviews the report and decides the
//    reassignment stands. (This workflow never closes, merges, or
//    decides acceptance — that rule holds everywhere in the set.)
//
// Design decisions:
//
// 1. The server is the authority on the retag, not this workflow:
//    the workflow carries the request (run + new owner) and reports
//    the server's answer. It never edits queue.json, runs/<run>.json,
//    or the worker store itself — those are the server's + the
//    Host's write paths, and a second writer would race them.
// 2. The pending decide is named explicitly in the report: when the
//    run has a queued decide, the report carries its job id and
//    decideRetagged true; when it has none, decideRetagged is false
//    and the note says so. A reassignment that silently left a
//    pending decide on a dead owner would strand the run.
// 3. Trap-stdout budget: the same ~60KB cap as merge/triage. The
//    reassign trap returns one JSON summary line (counts + ids,
//    never a job listing); the cancel trap returns one STATUS line.
//    No trap returns a listing, a manifest, or a full response.
//
// Known v0 limits, carried verbatim in every report:
//
// - Reassignment is defined for dead or unresponsive owners. A live
//   Host that already loaded the run's registry entry keeps resolving
//   the old owner from its in-memory copy until it reloads (a fresh
//   Host construction re-reads from disk); the server-side retag
//   still covers every already-enqueued job.
// - The dead-owner trigger itself is not this workflow: lease expiry
//   on the owner's claimed jobs (primary, Director-settled) is
//   observed via GET /owners + `detectDeadOwners`; the Director's
//   supervision check is the secondary trigger.
// - Cancellation is check-then-act before the reassign step only;
//   the driver also checks before each drive step. A cancel landing
//   mid-slice still finishes that slice's request (read-only until
//   the reassign trap runs).

import { exec } from "../../src/agentts";
import { cancelCheckScript, parseRunStatus, shellQuote } from "./triage";

/** Default bun binary. */
export const SCHEDULER_BUN_PATH = "/opt/hatch-image/bin/bun";

/** Per-project config (mechanics §3 — the same shape for every
 * lead workflow). The workflow never reads agentts.project.json
 * itself; the launcher inlines it here. */
export interface SchedulerProjectConfig {
  /** Linear project id/key (e.g. "P-BRA-2"). */
  linearProject: string;
  /** Absolute path of the project's repo (the live tree). */
  repo: string;
  /** Absolute path of the project's AgentTS state dir. */
  stateDir: string;
  /** Lead roster: role -> chat/session id. Carried for future
   * per-lead routing; the scheduler does not dispatch. */
  roster: Record<string, string>;
  /** Numeric thresholds the workflow enforces (unused by the
   * scheduler v0 — carried for the set). */
  thresholds?: Record<string, number>;
}

/** Per-run reassign input (the workflow's own contract). */
export interface SchedulerRunInput {
  /** Id for this reassignment, e.g. "BRA-160-REASSIGN-2026-11-21". */
  reassignId: string;
  /** The run to reassign (its runId in the queue + registry). */
  targetRunId: string;
  /** The new owner session (a lead session id — never the Director,
   * which does not loop and never owns). */
  newOwner: string;
  /** Worker-server URL (e.g. http://127.0.0.1:18741). The launcher
   * passes it; the workflow never guesses the production port. */
  serverUrl: string;
  /** Absolute scratch dir (work files). Created by the workflow. */
  workDir: string;
  /** bun binary (default /opt/hatch-image/bin/bun). */
  bunPath?: string;
  /** Plan the reassignment but call nothing (default false). */
  dryRun?: boolean;
  /** The run's own id — when present, the workflow checks the run's
   * cancelled flag in stateDir/queue.json before reassigning. */
  runId?: string;
}

/** Input to the scheduler workflow (two layers, mechanics §3). */
export interface SchedulerInput {
  project: SchedulerProjectConfig;
  run: SchedulerRunInput;
  /** Launching session (provenance). */
  launchedBy?: string;
  /** Owning session — the session that executes and drives this
   * reassignment run (the lead performing it, or the new owner).
   * Required: never assume launcher == owner. */
  owner: string;
}

/** The reassign report — the workflow's output, for the Director's
 * review. */
export interface ReassignReport {
  reassignId: string;
  /** "reassigned" means the server retagged the run's jobs and
   * updated the run record. "dry-run" means the plan is clean and
   * nothing was called. "failed" means the reassignment did not
   * happen. None of these is acceptance: the Director reviews the
   * report and decides the reassignment stands. */
  verdict: string;
  dryRun: boolean;
  owner: string;
  launchedBy?: string;
  /** The cancelled flag was checked before the reassign step. */
  cancelChecked: boolean;
  /** The run was cancelled when checked. */
  cancelled: boolean;
  /** The run that was (or was to be) reassigned. */
  targetRunId: string;
  /** The run's owner before the reassignment (null when the run had
   * none recorded — the server still retags its jobs). */
  oldOwner: string | null;
  /** The new owner session. */
  newOwner: string;
  /** Queued jobs retagged by this reassignment. */
  retaggedQueued: number;
  /** Running jobs retagged by this reassignment. */
  retaggedRunning: number;
  /** A queued decide of this run now carries the new owner. */
  decideRetagged: boolean;
  /** The pending decide's job id (null when the run has no pending
   * decide). */
  pendingDecideJobId: string | null;
  /** The known v0 limits, carried verbatim in every report. */
  knownLimit: string;
  /** Every discrepancy, named with its counts. Empty when reassigned. */
  notes: string[];
}

/** The reassign script's one-line JSON summary (returned by the
 * reassign trap). The full server response rides in the out file in
 * workDir — the summary carries only the counts + ids, far under
 * the ~60KB trap cap. */
export interface ReassignSummary {
  ok: boolean;
  runId: string;
  oldOwner: string | null;
  newOwner: string;
  retaggedQueued: number;
  retaggedRunning: number;
  decideRetagged: boolean;
  pendingDecideJobId: string | null;
}

export const SCHEDULER_KNOWN_LIMIT =
  "v0 limit: reassignment is defined for dead or unresponsive owners - a live Host that already loaded the run's registry entry keeps resolving the old owner from its in-memory copy until it reloads, while the server-side retag still covers every already-enqueued job; the dead-owner trigger itself is not this workflow - lease expiry on the owner's claimed jobs (primary, Director-settled) is observed via GET /owners + detectDeadOwners, and the Director's supervision check is the secondary trigger; cancellation is check-then-act before the reassign step only - the driver also checks before each drive step, and a cancel landing mid-slice still finishes that slice's request.";

/** The reassign script invocation: run scripts/scheduler-reassign.ts
 * under bun. The script POSTs /reassign-run to the server URL and
 * writes the full response to the out file; only a one-line JSON
 * summary returns. Pure — the script's shape is unit-tested; the §D
 * cases drive it end to end. */
export function reassignScript(args: {
  bunPath: string;
  scriptPath: string;
  serverUrl: string;
  targetRunId: string;
  newOwner: string;
  outFile: string;
}): string {
  return [
    shellQuote(args.bunPath),
    shellQuote(args.scriptPath),
    "--server",
    shellQuote(args.serverUrl),
    "--run",
    shellQuote(args.targetRunId),
    "--new-owner",
    shellQuote(args.newOwner),
    "--out",
    shellQuote(args.outFile),
  ].join(" ");
}

/** Parse the reassign script's one-line JSON summary. Pure —
 * unit-tested directly. Throws loudly on any malformation: a
 * reassignment reported from a misparsed summary would claim a
 * retag that never happened. */
export function parseReassignSummary(text: string): ReassignSummary {
  const line = text
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.startsWith("{") && l.endsWith("}"));
  if (!line) {
    throw new Error("scheduler: reassign summary has no JSON line");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch (e) {
    throw new Error("scheduler: reassign summary is not valid JSON: " + (e as Error).message);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("scheduler: reassign summary is not a JSON object");
  }
  const o = parsed as Record<string, unknown>;
  if (o.ok !== true) {
    throw new Error("scheduler: reassign summary says ok is not true");
  }
  for (const f of ["runId", "newOwner"] as const) {
    if (typeof o[f] !== "string" || (o[f] as string) === "") {
      throw new Error(`scheduler: reassign summary has no ${f} string`);
    }
  }
  for (const f of ["retaggedQueued", "retaggedRunning"] as const) {
    if (typeof o[f] !== "number") {
      throw new Error(`scheduler: reassign summary has no ${f} number`);
    }
  }
  if (typeof o.decideRetagged !== "boolean") {
    throw new Error("scheduler: reassign summary has no decideRetagged boolean");
  }
  if (o.pendingDecideJobId !== null && typeof o.pendingDecideJobId !== "string") {
    throw new Error("scheduler: reassign summary has no pendingDecideJobId string-or-null");
  }
  return {
    ok: true,
    runId: o.runId as string,
    oldOwner: typeof o.oldOwner === "string" ? o.oldOwner : null,
    newOwner: o.newOwner as string,
    retaggedQueued: o.retaggedQueued as number,
    retaggedRunning: o.retaggedRunning as number,
    decideRetagged: o.decideRetagged as boolean,
    pendingDecideJobId: (o.pendingDecideJobId as string | null) ?? null,
  };
}

/** The server-refusal message from a reassign trap's stdout (one
 * line, bounded): the script prints "ERROR <message>" on exit 1/2.
 * Pure — unit-tested directly. */
export function reassignErrorMessage(stdout: string | undefined): string {
  const text = (stdout ?? "").trim();
  if (!text) return "(no output)";
  const first = text.split("\n")[0];
  return first.slice(0, 200);
}

/** Assemble the report and its verdict from the step results. Pure —
 * unit-tested directly. The verdict is "reassigned" only when the
 * server answered ok; "dry-run" when the plan is clean and nothing
 * was called; "failed" otherwise. Every failure is named in notes. */
export function buildReassignReport(args: {
  reassignId: string;
  verdict: "reassigned" | "failed" | "dry-run";
  dryRun: boolean;
  owner: string;
  launchedBy?: string;
  cancelChecked: boolean;
  cancelled: boolean;
  targetRunId: string;
  oldOwner: string | null;
  newOwner: string;
  retaggedQueued: number;
  retaggedRunning: number;
  decideRetagged: boolean;
  pendingDecideJobId: string | null;
  extraNotes?: string[];
}): ReassignReport {
  const notes: string[] = [...(args.extraNotes ?? [])];
  if (args.verdict === "reassigned" && !args.decideRetagged) {
    notes.push(`run ${args.targetRunId} has no pending decide — nothing to retag on the decide path`);
  }
  if (args.verdict === "reassigned" && args.retaggedQueued + args.retaggedRunning === 0) {
    notes.push(`run ${args.targetRunId} had no queued or running jobs to retag — the record update is the whole reassignment`);
  }
  return {
    reassignId: args.reassignId,
    verdict: args.verdict,
    dryRun: args.dryRun,
    owner: args.owner,
    launchedBy: args.launchedBy,
    cancelChecked: args.cancelChecked,
    cancelled: args.cancelled,
    targetRunId: args.targetRunId,
    oldOwner: args.oldOwner,
    newOwner: args.newOwner,
    retaggedQueued: args.retaggedQueued,
    retaggedRunning: args.retaggedRunning,
    decideRetagged: args.decideRetagged,
    pendingDecideJobId: args.pendingDecideJobId,
    knownLimit: SCHEDULER_KNOWN_LIMIT,
    notes,
  };
}

export default function reassignRun(input: SchedulerInput): ReassignReport {
  // Safe accessors, captured before validation (the line-264 class
  // fix): the top-of-entry reads and the `refused` helper must never
  // dereference `input.run` itself, or a null/absent run throws a
  // TypeError before the "no run object" refusal is reached. The
  // captured ids are "" when the run object is missing — the refusal
  // note names the missing run object, which is the only honest
  // content for the fields when there is no run to read them from
  // (the bottleneck-detect precedent: `?? ""` + a naming note).
  const run = input.run;
  const bun = run?.bunPath ?? SCHEDULER_BUN_PATH;
  const dryRun = run?.dryRun ?? false;
  const reassignId = run?.reassignId ?? "";
  const targetRunId = run?.targetRunId ?? "";
  const newOwner = run?.newOwner ?? "";

  // Whether the cancel check ran (set true by step 1 when a runId is
  // present). Declared here so the `refused` helper reports it live.
  let cancelChecked = false;
  const refused = (extraNotes: string[]): ReassignReport =>
    buildReassignReport({
      reassignId,
      verdict: "failed",
      dryRun,
      owner: input.owner,
      launchedBy: input.launchedBy,
      // The cancel flag is read live: a refusal after the cancel
      // check ran (e.g. a reassign failure) reports cancelChecked
      // true. Early refusals (validation) run before the check and
      // report false.
      cancelChecked,
      cancelled: false,
      targetRunId,
      oldOwner: null,
      newOwner,
      retaggedQueued: 0,
      retaggedRunning: 0,
      decideRetagged: false,
      pendingDecideJobId: null,
      extraNotes,
    });

  // 0. Validate the input (pure): every field the workflow needs
  // must be present before any trap runs. The owner is required —
  // never assume launcher == owner. The project/run null checks sit
  // FIRST, above every write, so a null run reaches the refusal
  // instead of throwing in the reads above.
  if (typeof input.project !== "object" || input.project === null) {
    return refused(["scheduler: input has no project object"]);
  }
  if (typeof input.run !== "object" || input.run === null) {
    return refused(["scheduler: input has no run object"]);
  }
  if (typeof input.run.reassignId !== "string" || input.run.reassignId === "") {
    return refused(["scheduler: run has no reassignId string"]);
  }
  if (typeof input.run.targetRunId !== "string" || input.run.targetRunId === "") {
    return refused(["scheduler: run has no targetRunId string"]);
  }
  if (typeof input.run.newOwner !== "string" || input.run.newOwner === "") {
    return refused(["scheduler: run has no newOwner string — the new owner is a lead session, never the Director"]);
  }
  if (typeof input.run.serverUrl !== "string" || input.run.serverUrl === "") {
    return refused(["scheduler: run has no serverUrl string — the launcher passes the worker-server URL, the workflow never guesses the port"]);
  }
  if (typeof input.run.workDir !== "string" || input.run.workDir === "") {
    return refused(["scheduler: run has no workDir string"]);
  }
  if (typeof input.owner !== "string" || input.owner === "") {
    return refused(["scheduler: input has no owner string — the owner is the driving session, never assumed from the launcher"]);
  }
  if (typeof input.project.repo !== "string" || input.project.repo === "") {
    return refused(["scheduler: project has no repo string"]);
  }
  if (typeof input.project.stateDir !== "string" || input.project.stateDir === "") {
    return refused(["scheduler: project has no stateDir string"]);
  }

  // 0a. Scratch dir for the reassign output — AFTER validation, so
  // a refused input writes nothing (the header's "validates purely"
  // claim; previously the mkdir ran before validation and created
  // the workDir for an input that was then refused).
  const mk = exec({ cmd: "mkdir", args: ["-p", input.run.workDir, input.run.workDir + "/tmp"] });
  if (mk.exitCode !== 0) {
    throw new Error("scheduler: cannot create workDir " + input.run.workDir + " (rc " + mk.exitCode + ")");
  }

  // 1. Cancel check (when runId is present): read the run's status
  // from queue.json in-shell and refuse, writing nothing, when it
  // is cancelled. Check-then-act before the reassign step.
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
        "scheduler: cancel check failed unexpectedly (rc " +
          check.exitCode +
          "): " +
          ((check.stderr ?? "") + (check.stdout ?? "")).slice(0, 200),
      );
    }
    let status: string;
    try {
      status = parseRunStatus(check.stdout);
    } catch (e) {
      throw new Error("scheduler: cancel status is malformed: " + (e as Error).message);
    }
    cancelChecked = true;
    if (status === "cancelled") {
      const r = buildReassignReport({
        reassignId: input.run.reassignId,
        verdict: "failed",
        dryRun,
        owner: input.owner,
        launchedBy: input.launchedBy,
        cancelChecked: true,
        cancelled: true,
        targetRunId: input.run.targetRunId,
        oldOwner: null,
        newOwner: input.run.newOwner,
        retaggedQueued: 0,
        retaggedRunning: 0,
        decideRetagged: false,
        pendingDecideJobId: null,
        extraNotes: ["run cancelled — refusing before the reassign step"],
      });
      return r;
    }
  }

  // 1b. Dry-run: the plan is clean and nothing was called.
  if (dryRun) {
    return buildReassignReport({
      reassignId: input.run.reassignId,
      verdict: "dry-run",
      dryRun: true,
      owner: input.owner,
      launchedBy: input.launchedBy,
      cancelChecked,
      cancelled: false,
      targetRunId: input.run.targetRunId,
      oldOwner: null,
      newOwner: input.run.newOwner,
      retaggedQueued: 0,
      retaggedRunning: 0,
      decideRetagged: false,
      pendingDecideJobId: null,
      extraNotes: ["dry-run: the plan is clean, nothing was called"],
    });
  }

  // 2. Reassign: the bun script POSTs /reassign-run to the server
  // and writes the full response to a file — the response never
  // crosses a trap boundary. Only a one-line JSON summary returns.
  // Exit 1 = the server refused (the message names it); exit 2 =
  // unreachable or malformed. Both refuse the run, and a refusal
  // means nothing was retagged.
  const outFile = input.run.workDir + "/reassign-response.json";
  const reassign = exec({
    cmd: "/bin/sh",
    args: [
      "-c",
      reassignScript({
        bunPath: bun,
        scriptPath: input.project.repo + "/apps/agentts/scripts/scheduler-reassign.ts",
        serverUrl: input.run.serverUrl,
        targetRunId: input.run.targetRunId,
        newOwner: input.run.newOwner,
        outFile,
      }),
    ],
  });
  if (reassign.exitCode === 1) {
    return refused(["reassign refused: " + reassignErrorMessage(reassign.stdout)]);
  }
  if (reassign.exitCode === 2) {
    return refused(["reassign unreachable: " + reassignErrorMessage(reassign.stdout)]);
  }
  if (reassign.exitCode !== 0) {
    return refused(["reassign failed: " + reassignErrorMessage(reassign.stdout) + " " + (reassign.stderr ?? "").slice(0, 200)]);
  }
  let summary: ReassignSummary;
  try {
    summary = parseReassignSummary(reassign.stdout);
  } catch (e) {
    throw new Error("scheduler: reassign summary is malformed: " + (e as Error).message);
  }
  if (summary.runId !== input.run.targetRunId) {
    return refused([
      "reassign summary names run " + summary.runId + " but the target is " + input.run.targetRunId + " — refusing rather than reporting the wrong run",
    ]);
  }

  // 3. Report. The verdict is evidence, NOT acceptance: the
  // Director reviews the report and decides the reassignment stands.
  return buildReassignReport({
    reassignId: input.run.reassignId,
    verdict: "reassigned",
    dryRun,
    owner: input.owner,
    launchedBy: input.launchedBy,
    cancelChecked,
    cancelled: false,
    targetRunId: summary.runId,
    oldOwner: summary.oldOwner,
    newOwner: summary.newOwner,
    retaggedQueued: summary.retaggedQueued,
    retaggedRunning: summary.retaggedRunning,
    decideRetagged: summary.decideRetagged,
    pendingDecideJobId: summary.pendingDecideJobId,
  });
}
