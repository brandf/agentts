// worker-lifecycle — the long-lived workers' lead-facing surface (BRA-213).
//
// The workers themselves are engine state: the runner
// (plugins/muse/worker-loop.ts) loops get-job → execute → submit,
// and the server owns the registry (src/worker-registry.ts — pure
// derivation over the worker store; src/worker-server.ts —
// POST /register-worker, GET /workers, POST /close-worker). This
// file is the thin workflow surface over those three operations:
// register a worker under an owner, list workers (one lead's, or
// all for the PM), close a worker. One file, one default entry
// (`manageWorkers`), with `run.operation` selecting the operation:
// `agentts check` gates one entry per file, and the three
// operations share the input shape, the server script, and the
// cancel/validation guards — three files would triple the wiring
// for one small surface.
//
// What this file does NOT do, and why:
// - It does NOT spawn the worker. Spawning is a host/subagent
//   action (the lead starts the loop process or the subagent);
//   this workflow RECORDS the spawn (register) and drives the
//   record. A workflow that spawned a subagent would be a second
//   spawner that could disagree with the lead about what is
//   running.
// - It does NOT execute jobs. The loop is the thing that runs;
//   this workflow only manages the registry entries around it.
// - It does NOT decide acceptance or close issues: the verdict is
//   evidence (the operation happened), NOT acceptance. (This
//   workflow never closes, merges, or decides acceptance — that
//   rule holds everywhere in the set.)
//
// The workflow's steps (exec traps, direct adapter):
//
// 0. Validate the input (pure): project + run fields present, owner
//    present (never assume launcher == owner — the Director launches
//    with owner set to the lead performing the operation and never
//    owns), operation present and known, per-operation fields
//    present (register: workerId + ownerSession — a worker with no
//    owner is refused here AND by the server; close: workerId;
//    list: nothing required). Any failure refuses the run, writing
//    nothing.
// 1. Cancel check (when runId is present): read the run's status
//    from the queue.json in stateDir in-shell and refuse, writing
//    nothing, when it is cancelled — check-then-act before the
//    lifecycle step. The driver also checks before each drive step;
//    this is the workflow's own gate for the mutation. When runId
//    is absent the check is skipped (cancelChecked false).
// 2. Lifecycle: a bun script (scripts/worker-lifecycle.ts) calls
//    the server endpoint for the operation and writes the full
//    response to a file in workDir — the response never crosses a
//    trap boundary (a worker listing could exceed the ~60KB trap
//    cap). Only a one-line JSON summary returns. Exit 1 = the
//    server refused (unknown worker, bad input — the message names
//    it); exit 2 = unreachable or malformed. Both refuse the run.
// 3. Produce a lifecycle report. For list, the report carries
//    counts by status + the out-file path; the full listing rides
//    in the out file, never in the report.
//
// Design decisions:
//
// 1. The server is the authority on the registry, not this
//    workflow: the workflow carries the request and reports the
//    server's answer. It never edits the worker store itself.
// 2. Close is finish-then-exit, not kill: the server marks the
//    record closed and wakes parked get-job waiters; an in-flight
//    job completes under its existing lease and the worker exits
//    after the completion. Close never touches a job's lease.
// 3. Closed records persist with status "closed" (contract 6's
//    "removes the worker from the registry" is removal from the
//    ACTIVE pool, not deletion — see worker-registry.ts). The list
//    therefore shows closed workers too, with their counts in the
//    report's byStatus.
// 4. Trap-stdout budget: the same ~60KB cap as merge/triage. The
//    lifecycle trap returns one JSON summary line (counts + ids,
//    never a listing); the cancel trap returns one STATUS line.
//    No trap returns a listing, a manifest, or a full response.
//
// Known v0 limits, carried verbatim in every report:
//
// - The owner filter is a VIEW, not a permission: the server does
//   not authenticate leads, so any caller can list any owner's
//   workers. A lead lists its own by convention; the PM lists all.
// - Registration is a record, not a liveness proof: a registered
//   worker that never calls get-job shows as idle (recently seen,
//   only at registration) and then dead after the silence window.
// - Close does not cancel an in-flight job and does not release
//   its lease: the job completes under the lease it already holds.

import { exec } from "../../src/agentts";
import { cancelCheckScript, parseRunStatus, shellQuote } from "./triage";

/** Default bun binary. */
export const WORKER_LIFECYCLE_BUN_PATH = "/opt/hatch-image/bin/bun";

/** Per-project config (mechanics §3 — the same shape for every
 * lead workflow). The workflow never reads agentts.project.json
 * itself; the launcher inlines it here. */
export interface WorkerLifecycleProjectConfig {
  /** Linear project id/key (e.g. "P-BRA-2"). */
  linearProject: string;
  /** Absolute path of the project's repo (the live tree). */
  repo: string;
  /** Absolute path of the project's AgentTS state dir. */
  stateDir: string;
  /** Lead roster: role -> chat/session id. Carried for future
   * per-lead routing; the lifecycle does not dispatch. */
  roster: Record<string, string>;
  /** Numeric thresholds the workflow enforces (unused by the
   * lifecycle v0 — carried for the set). */
  thresholds?: Record<string, number>;
}

/** The lifecycle operation this run performs. */
export type LifecycleOperation = "register" | "list" | "close";

/** Per-run lifecycle input (the workflow's own contract). */
export interface WorkerLifecycleRunInput {
  /** Id for this lifecycle run, e.g. "BRA-213-LIST-2026-11-21". */
  lifecycleId: string;
  /** The operation: register a worker, list workers, close a worker. */
  operation: LifecycleOperation;
  /** The worker to register or close (register + close only). */
  workerId?: string;
  /** The owner session to register the worker under (register only).
   * Required — a worker with no owner is refused at registration. */
  ownerSession?: string;
  /** List only this owner's workers (list only). Absent = all
   * workers (the PM's view). */
  ownerFilter?: string;
  /** Worker-server URL (e.g. http://127.0.0.1:18741). The launcher
   * passes it; the workflow never guesses the production port. */
  serverUrl: string;
  /** Absolute scratch dir (work files). Created by the workflow. */
  workDir: string;
  /** bun binary (default /opt/hatch-image/bin/bun). */
  bunPath?: string;
  /** Plan the operation but call nothing (default false). */
  dryRun?: boolean;
  /** The run's own id — when present, the workflow checks the run's
   * cancelled flag in stateDir/queue.json before acting. */
  runId?: string;
}

/** Input to the lifecycle workflow (two layers, mechanics §3). */
export interface WorkerLifecycleInput {
  project: WorkerLifecycleProjectConfig;
  run: WorkerLifecycleRunInput;
  /** Launching session (provenance). */
  launchedBy?: string;
  /** Owning session — the session that executes and drives this
   * lifecycle run (the lead performing it). Required: never assume
   * launcher == owner. */
  owner: string;
}

/** The lifecycle report — the workflow's output. */
export interface WorkerLifecycleReport {
  lifecycleId: string;
  /** "done" means the server performed the operation. "dry-run"
   * means the plan is clean and nothing was called. "failed" means
   * the operation did not happen. None of these is acceptance. */
  verdict: string;
  dryRun: boolean;
  owner: string;
  launchedBy?: string;
  /** The cancelled flag was checked before the lifecycle step. */
  cancelChecked: boolean;
  /** The run was cancelled when checked. */
  cancelled: boolean;
  operation: LifecycleOperation;
  /** The worker registered or closed (register/close only). */
  workerId: string | null;
  /** The owner the worker was registered under (register only). */
  ownerSession: string | null;
  /** The registry status after registering (register only). */
  status: string | null;
  /** The close found the worker already closed (close only). */
  alreadyClosed: boolean;
  /** The closed worker was running a job when closed (close only). */
  wasRunning: boolean;
  /** That job's id (close only). */
  runningJobId: string | null;
  /** Workers listed (list only). */
  count: number;
  /** Listed workers by status (list only). */
  byStatus: Record<string, number>;
  /** The owner the list was filtered to (list only). */
  ownerFilter: string | null;
  /** Absolute path of the full server response in workDir (the
   * listing rides here for list; the response rides here for
   * register/close). */
  outFile: string;
  /** The known v0 limits, carried verbatim in every report. */
  knownLimit: string;
  /** Every discrepancy, named with its counts. Empty when done. */
  notes: string[];
}

/** The lifecycle script's one-line JSON summary (returned by the
 * lifecycle trap). The full server response rides in the out file
 * in workDir — the summary carries only the counts + ids, far under
 * the ~60KB trap cap. */
export interface LifecycleSummary {
  ok: boolean;
  operation: LifecycleOperation;
  workerId?: string;
  ownerSession?: string | null;
  status?: string;
  alreadyClosed?: boolean;
  wasRunning?: boolean;
  runningJobId?: string | null;
  count?: number;
  byStatus?: Record<string, number>;
  ownerFilter?: string | null;
}

export const WORKER_LIFECYCLE_KNOWN_LIMIT =
  "v0 limit: the owner filter is a view, not a permission - the server does not authenticate leads, so any caller can list any owner's workers; registration is a record, not a liveness proof - a registered worker that never calls get-job shows as idle and then dead after the silence window; close does not cancel an in-flight job and does not release its lease - the job completes under the lease it already holds.";

/** The lifecycle script invocation: run scripts/worker-lifecycle.ts
 * under bun. The script calls the server endpoint for the operation
 * and writes the full response to the out file; only a one-line
 * JSON summary returns. Pure — the script's shape is unit-tested;
 * the §D cases drive it end to end. */
export function lifecycleScript(args: {
  bunPath: string;
  scriptPath: string;
  serverUrl: string;
  operation: LifecycleOperation;
  workerId?: string;
  ownerSession?: string;
  ownerFilter?: string;
  outFile: string;
}): string {
  const parts = [
    shellQuote(args.bunPath),
    shellQuote(args.scriptPath),
    "--server",
    shellQuote(args.serverUrl),
    "--op",
    shellQuote(args.operation),
  ];
  if (args.workerId) parts.push("--worker-id", shellQuote(args.workerId));
  if (args.ownerSession) parts.push("--owner-session", shellQuote(args.ownerSession));
  if (args.ownerFilter) parts.push("--owner-filter", shellQuote(args.ownerFilter));
  parts.push("--out", shellQuote(args.outFile));
  return parts.join(" ");
}

/** Parse the lifecycle script's one-line JSON summary. Pure —
 * unit-tested directly. Throws loudly on any malformation: a
 * lifecycle change reported from a misparsed summary would claim
 * an operation that never happened. */
export function parseLifecycleSummary(text: string): LifecycleSummary {
  const line = text
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.startsWith("{") && l.endsWith("}"));
  if (!line) {
    throw new Error("worker-lifecycle: lifecycle summary has no JSON line");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch (e) {
    throw new Error("worker-lifecycle: lifecycle summary is not valid JSON: " + (e as Error).message);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("worker-lifecycle: lifecycle summary is not a JSON object");
  }
  const o = parsed as Record<string, unknown>;
  if (o.ok !== true) {
    throw new Error("worker-lifecycle: lifecycle summary says ok is not true");
  }
  if (o.operation !== "register" && o.operation !== "list" && o.operation !== "close") {
    throw new Error("worker-lifecycle: lifecycle summary has no known operation");
  }
  const op = o.operation as LifecycleOperation;
  if (op === "register") {
    if (typeof o.workerId !== "string" || o.workerId === "") {
      throw new Error("worker-lifecycle: register summary has no workerId string");
    }
    if (typeof o.status !== "string" || o.status === "") {
      throw new Error("worker-lifecycle: register summary has no status string");
    }
  }
  if (op === "close") {
    if (typeof o.workerId !== "string" || o.workerId === "") {
      throw new Error("worker-lifecycle: close summary has no workerId string");
    }
  }
  if (op === "list") {
    if (typeof o.count !== "number") {
      throw new Error("worker-lifecycle: list summary has no count number");
    }
    if (typeof o.byStatus !== "object" || o.byStatus === null || Array.isArray(o.byStatus)) {
      throw new Error("worker-lifecycle: list summary has no byStatus object");
    }
  }
  return {
    ok: true,
    operation: op,
    workerId: typeof o.workerId === "string" ? o.workerId : undefined,
    ownerSession: typeof o.ownerSession === "string" ? o.ownerSession : null,
    status: typeof o.status === "string" ? o.status : undefined,
    alreadyClosed: typeof o.alreadyClosed === "boolean" ? o.alreadyClosed : undefined,
    wasRunning: typeof o.wasRunning === "boolean" ? o.wasRunning : undefined,
    runningJobId: typeof o.runningJobId === "string" ? o.runningJobId : null,
    count: typeof o.count === "number" ? o.count : undefined,
    byStatus: (o.byStatus as Record<string, number> | undefined) ?? undefined,
    ownerFilter: typeof o.ownerFilter === "string" ? o.ownerFilter : null,
  };
}

/** The server-refusal message from a lifecycle trap's stdout (one
 * line, bounded): the script prints "ERROR <message>" on exit 1/2.
 * Pure — unit-tested directly. */
export function lifecycleErrorMessage(stdout: string | undefined): string {
  const text = (stdout ?? "").trim();
  if (!text) return "(no output)";
  const first = text.split("\n")[0];
  return first.slice(0, 200);
}

/** Assemble the report and its verdict from the step results. Pure —
 * unit-tested directly. The verdict is "done" only when the server
 * answered ok; "dry-run" when the plan is clean and nothing was
 * called; "failed" otherwise. Every failure is named in notes. */
export function buildLifecycleReport(args: {
  lifecycleId: string;
  verdict: "done" | "failed" | "dry-run";
  dryRun: boolean;
  owner: string;
  launchedBy?: string;
  cancelChecked: boolean;
  cancelled: boolean;
  operation: LifecycleOperation;
  workerId?: string | null;
  ownerSession?: string | null;
  status?: string | null;
  alreadyClosed?: boolean;
  wasRunning?: boolean;
  runningJobId?: string | null;
  count?: number;
  byStatus?: Record<string, number>;
  ownerFilter?: string | null;
  outFile: string;
  extraNotes?: string[];
}): WorkerLifecycleReport {
  const notes: string[] = [...(args.extraNotes ?? [])];
  if (args.verdict === "done" && args.operation === "close" && args.alreadyClosed) {
    notes.push(`worker ${args.workerId ?? "?"} was already closed — the close is a no-op`);
  }
  if (args.verdict === "done" && args.operation === "list" && (args.count ?? 0) === 0) {
    notes.push("the list is empty — no workers match");
  }
  return {
    lifecycleId: args.lifecycleId,
    verdict: args.verdict,
    dryRun: args.dryRun,
    owner: args.owner,
    launchedBy: args.launchedBy,
    cancelChecked: args.cancelChecked,
    cancelled: args.cancelled,
    operation: args.operation,
    workerId: args.workerId ?? null,
    ownerSession: args.ownerSession ?? null,
    status: args.status ?? null,
    alreadyClosed: args.alreadyClosed ?? false,
    wasRunning: args.wasRunning ?? false,
    runningJobId: args.runningJobId ?? null,
    count: args.count ?? 0,
    byStatus: args.byStatus ?? {},
    ownerFilter: args.ownerFilter ?? null,
    outFile: args.outFile,
    knownLimit: WORKER_LIFECYCLE_KNOWN_LIMIT,
    notes,
  };
}

export default function manageWorkers(input: WorkerLifecycleInput): WorkerLifecycleReport {
  const bun = input.run.bunPath ?? WORKER_LIFECYCLE_BUN_PATH;
  const dryRun = input.run.dryRun ?? false;
  const outFile = (input.run.workDir ?? "") + "/lifecycle-response.json";

  // 0. Scratch dir for the lifecycle output.
  const mk = exec({ cmd: "mkdir", args: ["-p", input.run.workDir, input.run.workDir + "/tmp"] });
  if (mk.exitCode !== 0) {
    throw new Error("worker-lifecycle: cannot create workDir " + input.run.workDir + " (rc " + mk.exitCode + ")");
  }
  // Whether the cancel check ran (set true by step 1 when a runId is
  // present). Declared here so the `refused` helper reports it live.
  let cancelChecked = false;
  const refused = (extraNotes: string[]): WorkerLifecycleReport =>
    buildLifecycleReport({
      lifecycleId: input.run.lifecycleId,
      verdict: "failed",
      dryRun,
      owner: input.owner,
      launchedBy: input.launchedBy,
      // The cancel flag is read live: a refusal after the cancel
      // check ran (e.g. a server refusal) reports cancelChecked
      // true. Early refusals (validation) run before the check and
      // report false.
      cancelChecked,
      cancelled: false,
      operation: input.run.operation,
      workerId: input.run.workerId ?? null,
      ownerSession: input.run.ownerSession ?? null,
      outFile,
      extraNotes,
    });

  // 0b. Validate the input (pure): every field the workflow needs
  // must be present before any trap runs. The owner is required —
  // never assume launcher == owner.
  if (typeof input.project !== "object" || input.project === null) {
    return refused(["worker-lifecycle: input has no project object"]);
  }
  if (typeof input.run !== "object" || input.run === null) {
    return refused(["worker-lifecycle: input has no run object"]);
  }
  if (typeof input.run.lifecycleId !== "string" || input.run.lifecycleId === "") {
    return refused(["worker-lifecycle: run has no lifecycleId string"]);
  }
  if (input.run.operation !== "register" && input.run.operation !== "list" && input.run.operation !== "close") {
    return refused(["worker-lifecycle: run has no known operation (register | list | close)"]);
  }
  if ((input.run.operation === "register" || input.run.operation === "close") && (typeof input.run.workerId !== "string" || input.run.workerId === "")) {
    return refused([`worker-lifecycle: ${input.run.operation} requires a workerId string`]);
  }
  if (input.run.operation === "register" && (typeof input.run.ownerSession !== "string" || input.run.ownerSession === "")) {
    return refused(["worker-lifecycle: register requires an ownerSession string — a worker with no owner is refused at registration"]);
  }
  if (typeof input.run.serverUrl !== "string" || input.run.serverUrl === "") {
    return refused(["worker-lifecycle: run has no serverUrl string — the launcher passes the worker-server URL, the workflow never guesses the port"]);
  }
  if (typeof input.run.workDir !== "string" || input.run.workDir === "") {
    return refused(["worker-lifecycle: run has no workDir string"]);
  }
  if (typeof input.owner !== "string" || input.owner === "") {
    return refused(["worker-lifecycle: input has no owner string — the owner is the driving session, never assumed from the launcher"]);
  }
  if (typeof input.project.repo !== "string" || input.project.repo === "") {
    return refused(["worker-lifecycle: project has no repo string"]);
  }
  if (typeof input.project.stateDir !== "string" || input.project.stateDir === "") {
    return refused(["worker-lifecycle: project has no stateDir string"]);
  }

  // 1. Cancel check (when runId is present): read the run's status
  // from queue.json in-shell and refuse, writing nothing, when it
  // is cancelled. Check-then-act before the lifecycle step.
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
        "worker-lifecycle: cancel check failed unexpectedly (rc " +
          check.exitCode +
          "): " +
          ((check.stderr ?? "") + (check.stdout ?? "")).slice(0, 200),
      );
    }
    let status: string;
    try {
      status = parseRunStatus(check.stdout);
    } catch (e) {
      throw new Error("worker-lifecycle: cancel status is malformed: " + (e as Error).message);
    }
    cancelChecked = true;
    if (status === "cancelled") {
      const r = buildLifecycleReport({
        lifecycleId: input.run.lifecycleId,
        verdict: "failed",
        dryRun,
        owner: input.owner,
        launchedBy: input.launchedBy,
        cancelChecked: true,
        cancelled: true,
        operation: input.run.operation,
        workerId: input.run.workerId ?? null,
        ownerSession: input.run.ownerSession ?? null,
        outFile,
        extraNotes: ["run cancelled — refusing before the lifecycle step"],
      });
      return r;
    }
  }

  // 1b. Dry-run: the plan is clean and nothing was called.
  if (dryRun) {
    return buildLifecycleReport({
      lifecycleId: input.run.lifecycleId,
      verdict: "dry-run",
      dryRun: true,
      owner: input.owner,
      launchedBy: input.launchedBy,
      cancelChecked,
      cancelled: false,
      operation: input.run.operation,
      workerId: input.run.workerId ?? null,
      ownerSession: input.run.ownerSession ?? null,
      outFile,
      extraNotes: ["dry-run: the plan is clean, nothing was called"],
    });
  }

  // 2. Lifecycle: the bun script calls the server endpoint for the
  // operation and writes the full response to a file — the response
  // never crosses a trap boundary. Only a one-line JSON summary
  // returns. Exit 1 = the server refused (the message names it);
  // exit 2 = unreachable or malformed. Both refuse the run.
  const lifecycle = exec({
    cmd: "/bin/sh",
    args: [
      "-c",
      lifecycleScript({
        bunPath: bun,
        scriptPath: input.project.repo + "/apps/agentts/scripts/worker-lifecycle.ts",
        serverUrl: input.run.serverUrl,
        operation: input.run.operation,
        workerId: input.run.workerId,
        ownerSession: input.run.ownerSession,
        ownerFilter: input.run.ownerFilter,
        outFile,
      }),
    ],
  });
  if (lifecycle.exitCode === 1) {
    return refused(["lifecycle refused: " + lifecycleErrorMessage(lifecycle.stdout)]);
  }
  if (lifecycle.exitCode === 2) {
    return refused(["lifecycle unreachable: " + lifecycleErrorMessage(lifecycle.stdout)]);
  }
  if (lifecycle.exitCode !== 0) {
    return refused(["lifecycle failed: " + lifecycleErrorMessage(lifecycle.stdout) + " " + (lifecycle.stderr ?? "").slice(0, 200)]);
  }
  let summary: LifecycleSummary;
  try {
    summary = parseLifecycleSummary(lifecycle.stdout);
  } catch (e) {
    throw new Error("worker-lifecycle: lifecycle summary is malformed: " + (e as Error).message);
  }
  if (summary.operation !== input.run.operation) {
    return refused([
      "lifecycle summary names operation " + summary.operation + " but the requested operation is " + input.run.operation + " — refusing rather than reporting the wrong operation",
    ]);
  }

  // 3. Report. The verdict is evidence, NOT acceptance.
  return buildLifecycleReport({
    lifecycleId: input.run.lifecycleId,
    verdict: "done",
    dryRun,
    owner: input.owner,
    launchedBy: input.launchedBy,
    cancelChecked,
    cancelled: false,
    operation: summary.operation,
    workerId: summary.workerId ?? input.run.workerId ?? null,
    ownerSession: summary.ownerSession ?? input.run.ownerSession ?? null,
    status: summary.status ?? null,
    alreadyClosed: summary.alreadyClosed ?? false,
    wasRunning: summary.wasRunning ?? false,
    runningJobId: summary.runningJobId ?? null,
    count: summary.count ?? 0,
    byStatus: summary.byStatus ?? {},
    ownerFilter: summary.ownerFilter ?? input.run.ownerFilter ?? null,
    outFile,
  });
}
