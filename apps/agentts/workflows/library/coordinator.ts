// coordinator — the cross-role incident coordinator (role-targeted
// traps; parent BRA-216; filing "Unfiled: role-targeted traps — a
// trap names a role, the runtime resolves it to a session (High)").
//
// The coordinator drives cross-role workflows from the incident
// record (the durable state). It is a looping sub-agent owned by
// the Director — a Director-owned looping session (the BRA-213
// pattern: a registered worker with ownerSession = the Director
// session, long-polling get-job for coordinator jobs) — NOT a
// Director-owned workflow, because the settled owner model says
// the Director session never owns a workflow and never long-polls.
// The coordinator is a job-looping session, so it can own, and the
// Director stays interrupt-driven. This file is the driver's logic
// (one file, one default entry `driveCoordinator`); the session is
// the owner. The incident record is the durable state, so the
// coordinator is replaceable: a new coordinator resumes from the
// record with no step re-run and no step missed.
//
// The mechanism it runs on (the resolution lives in
// src/slot-resolution.ts — the header there settles the files,
// the maps, the watches, and the priority mechanics): a trap
// targets a handler slot by name; the enqueue path resolves it in
// two hops (slot → role → session) and refuses loudly at launch
// on an unbound slot, a missing roster entry, or a dead session.
// Incident traps carry high priority (default 2) and are
// enqueued by the coordinator only (Option A, Director Nov 22).
//
// The workflow's steps (exec traps, direct adapter):
//
// 0. Validate the input (pure): project + run fields present,
//    owner present (never assumed from the launcher), record
//    path + server URL + work dir present, slotBindings when
//    present an object of slot → role strings. Any failure refuses
//    the run, writing nothing.
// 1. Cancel check (when runId is present): read the run's status
//    from the queue.json in stateDir in-shell and refuse, writing
//    nothing, when it is cancelled — check-then-act before any
//    step. A null/absent run is refused, never dereferenced (the
//    lead-loop / dispatch pattern). When runId is absent the check
//    is skipped (cancelChecked false).
// 2. Read the incident record (48KB bound, the land-queue bound):
//    a missing or invalid record refuses the run, writing nothing.
// 3. Liveness: write `<stateDir>/liveness/coordinator.json`
//    (startedAt + lastBeatAt) — the Director's loop reads it for
//    the coordinator-death watch (5-minute bound). Skipped on a
//    dry-run (a dry-run writes nothing).
// 4. Drive the record, one step at a time (maxSteps, default 10):
//    a pending step is enqueued as a slot-targeted trap via the
//    trap script (scripts/coordinator-trap.ts — the server call +
//    the one-line summary; the full response rides in an out file,
//    never across a trap boundary) and the record advances to
//    `trapped` with the jobId — or to `refused` with the refusal
//    named, when the server refuses (the refusal is carried in
//    the record, so the coordinator and the Director can see it);
//    a trapped step is checked via /job-status and advances to
//    `done` when its job completed, or to `refused` when its job
//    failed or was cancelled. Every advance is written to the
//    record atomically (chunked base64 + rename + read-back, the
//    dispatch pattern) before the next step is touched — the
//    record on disk is always the truth, so a killed coordinator
//    loses nothing. A trapId names one trap execution
//    (`coordinator-<incidentId>-<stepId>`) — a re-drive adopts the
//    existing job instead of enqueueing twice.
// 5. Produce a coordinator report: the verdict is `completed`
//    (every step done), `in-progress` (steps remain — still
//    running, or the step cap was hit), `blocked` (no step
//    remains unfinished but at least one was refused — the
//    incident cannot proceed until the refusal is cleared; a
//    refused step is never counted as done), `dry-run` (the plan
//    is clean and nothing was written), or `refused` /
//    `cancelled` (the early returns). Every refusal is named in
//    the report and carried in the record.
//
// What this file does NOT do, and why:
// - It does NOT own the incident: the record owns it. A new
//   coordinator run reads the same record and continues from the
//   first unfinished step — no step re-run, no step missed.
// - It does NOT resolve slots itself: the enqueue path resolves
//   them (slot → role → session). This file names slots only.
// - It does NOT restart itself: the Director's loop starts a
//   replacement when the liveness goes stale (5-minute bound).
//   A replacement run carries `run.restartedBy` naming the watch
//   job — the record proves the Director did not restart it by
//   hand.
// - It does NOT decide acceptance or close issues: the verdict is
//   evidence (the drive happened), NOT acceptance.
//
// Design decisions:
//
// 1. The server is the authority on resolution, not this
//    workflow: the workflow carries the trap request and reports
//    the server's answer. It never edits the roster itself.
// 2. A refused step is terminal for that step in this record —
//    it does not block the other steps, and it is not retried by
//    the next drive (an unbound slot does not become bound by
//    retrying; the refusal is the signal, already visible to the
//    coordinator that owns the run and to the Director via the
//    record).
// 3. Trap-stdout budget: the same ~60KB cap as merge/triage. The
//    trap script returns one JSON summary line; the record write
//    returns one WROTE line; the cancel trap returns one STATUS
//    line. No trap returns a listing, a record, or a full
//    response.
//
// Known v0 limits, carried verbatim in every report:
// - The coordinator drives one incident record per run (one
//   recordPath); a fleet with several open incidents runs one
//   coordinator run per record, or the loop re-invokes per record.
// - The liveness write is a file write, not a heartbeat to the
//   server: a coordinator whose drive run cannot write the state
//   dir is refused loudly rather than reported as driving.
// - The replacement launch itself (the Director's loop starting a
//   new coordinator worker) is loop work, not this workflow: this
//   file proves the replacement resumes from the record; the loop
//   proves it starts one.

import { exec } from "../../src/agentts";
import { shellQuote, cancelCheckScript, parseRunStatus } from "./triage";
import {
  readFileScript,
  parseReadOutput,
  chunkWriteScript,
  finalizeWriteScript,
} from "./daily-brief";
import { splitHandoffChunks, parseWriteSummary } from "./dispatch";

type JsonObject = Record<string, unknown>;

function isPlainObject(v: unknown): v is JsonObject {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === "string" && v.length > 0;
}

/** The bun binary (tests override with run.bunPath). */
export const COORDINATOR_BUN_PATH = "/opt/hatch-image/bin/bun";

/** The incident-record read bound (the land-queue bound). */
export const COORDINATOR_RECORD_READ_MAX_BYTES = 48 * 1024;

/** The default step cap per drive run. */
export const COORDINATOR_DEFAULT_MAX_STEPS = 10;

/** One incident step's state. `pending` → `trapped` (jobId set)
 * → `done`; any server refusal or job failure moves it to
 * `refused` with the reason named. */
export type IncidentStepStatus = "pending" | "trapped" | "done" | "refused";

export interface IncidentStep {
  id: string;
  slot: string;
  spec: string;
  input?: JsonObject;
  status: IncidentStepStatus;
  jobId?: string | null;
  refusal?: string | null;
}

/** The incident record — the durable state the coordinator drives
 * from and the replacement coordinator resumes from. */
export interface IncidentRecord {
  incidentId: string;
  steps: IncidentStep[];
  restartedBy?: string | null;
  coordinatorId?: string | null;
}

export interface CoordinatorProject {
  repo: string;
  stateDir: string;
  workDir: string;
}

export interface CoordinatorRun {
  coordinatorId: string;
  recordPath: string;
  serverUrl: string;
  slotBindings?: Record<string, string>;
  dryRun?: boolean;
  maxSteps?: number;
  runId?: string;
  bunPath?: string;
  now?: string;
  restartedBy?: string;
}

export interface CoordinatorInput {
  project: CoordinatorProject;
  run: CoordinatorRun;
  owner: string;
  launchedBy?: string;
}

export interface CoordinatorReport {
  coordinatorId: string;
  incidentId: string;
  verdict: "completed" | "in-progress" | "refused" | "blocked" | "dry-run" | "cancelled";
  steps: { pending: number; trapped: number; done: number; refused: number };
  enqueued: string[];
  refusals: { stepId: string; reason: string }[];
  notes: string[];
  dryRun: boolean;
  cancelChecked: boolean;
  cancelled: boolean;
  recordPath: string;
  restartedBy: string | null;
  owner: string;
  launchedBy?: string;
}

/** Validate the coordinator input. Pure — returns the errors
// (empty when valid). Every error names the field. */
export function validateCoordinatorInput(input: unknown): string[] {
  if (!isPlainObject(input)) return ["coordinator: input is not an object"];
  const errors: string[] = [];
  if (!isPlainObject(input.project)) errors.push("coordinator: project is not an object");
  if (!isPlainObject(input.run)) errors.push("coordinator: run is not an object");
  if (!isNonEmptyString(input.owner)) errors.push("coordinator: owner is required and must be a non-empty string");
  if (isPlainObject(input.project)) {
    if (!isNonEmptyString(input.project.repo)) errors.push("coordinator: project.repo is required");
    if (!isNonEmptyString(input.project.stateDir)) errors.push("coordinator: project.stateDir is required");
    if (!isNonEmptyString(input.project.workDir)) errors.push("coordinator: project.workDir is required");
  }
  if (isPlainObject(input.run)) {
    const run = input.run;
    if (!isNonEmptyString(run.coordinatorId)) errors.push("coordinator: run.coordinatorId is required");
    if (!isNonEmptyString(run.recordPath)) errors.push("coordinator: run.recordPath is required");
    if (!isNonEmptyString(run.serverUrl)) errors.push("coordinator: run.serverUrl is required");
    if (run.slotBindings !== undefined) {
      if (!isPlainObject(run.slotBindings)) {
        errors.push("coordinator: run.slotBindings must be an object mapping slot names to role names");
      } else {
        for (const [slot, role] of Object.entries(run.slotBindings)) {
          if (!isNonEmptyString(role)) {
            errors.push("coordinator: run.slotBindings " + JSON.stringify(slot) + " must map to a non-empty role name string");
          }
        }
      }
    }
    if (run.maxSteps !== undefined && (!Number.isInteger(run.maxSteps) || (run.maxSteps as number) < 1)) {
      errors.push("coordinator: run.maxSteps must be a positive integer");
    }
    if (run.dryRun !== undefined && typeof run.dryRun !== "boolean") {
      errors.push("coordinator: run.dryRun must be a boolean");
    }
  }
  return errors;
}

/** Validate the incident record's parsed JSON. Pure — returns the
// record plus the errors (empty when valid). A step with an
// unknown status, a missing id/slot/spec, or a duplicate id is an
// error, never silently repaired. */
export function validateIncidentRecord(value: unknown): { record: IncidentRecord | null; errors: string[] } {
  if (!isPlainObject(value)) return { record: null, errors: ["coordinator: incident record is not an object"] };
  const errors: string[] = [];
  if (!isNonEmptyString(value.incidentId)) errors.push("coordinator: incident record has no incidentId string");
  if (!Array.isArray(value.steps)) return { record: null, errors: [...errors, "coordinator: incident record has no steps array"] };
  const seen = new Set<string>();
  const steps: IncidentStep[] = [];
  for (let i = 0; i < value.steps.length; i++) {
    const s = value.steps[i];
    if (!isPlainObject(s)) {
      errors.push("coordinator: incident step " + i + " is not an object");
      continue;
    }
    if (!isNonEmptyString(s.id)) {
      errors.push("coordinator: incident step " + i + " has no id string");
      continue;
    }
    if (seen.has(s.id as string)) {
      errors.push("coordinator: incident step id " + JSON.stringify(s.id) + " appears twice");
      continue;
    }
    seen.add(s.id as string);
    if (!isNonEmptyString(s.slot)) {
      errors.push("coordinator: incident step " + JSON.stringify(s.id) + " has no slot string");
      continue;
    }
    if (!isNonEmptyString(s.spec)) {
      errors.push("coordinator: incident step " + JSON.stringify(s.id) + " has no spec string");
      continue;
    }
    if (s.status !== "pending" && s.status !== "trapped" && s.status !== "done" && s.status !== "refused") {
      errors.push("coordinator: incident step " + JSON.stringify(s.id) + " has unknown status " + JSON.stringify(s.status));
      continue;
    }
    if (s.input !== undefined && !isPlainObject(s.input)) {
      errors.push("coordinator: incident step " + JSON.stringify(s.id) + " input must be an object");
      continue;
    }
    steps.push({
      id: s.id as string,
      slot: s.slot as string,
      spec: s.spec as string,
      ...(isPlainObject(s.input) ? { input: s.input as JsonObject } : {}),
      status: s.status as IncidentStepStatus,
      ...(typeof s.jobId === "string" ? { jobId: s.jobId } : {}),
      ...(typeof s.refusal === "string" ? { refusal: s.refusal } : {}),
    });
  }
  if (errors.length > 0) return { record: null, errors };
  return {
    record: {
      incidentId: value.incidentId as string,
      steps,
      ...(typeof value.restartedBy === "string" ? { restartedBy: value.restartedBy } : {}),
      ...(typeof value.coordinatorId === "string" ? { coordinatorId: value.coordinatorId } : {}),
    },
    errors: [],
  };
}

/** Advance one step in the record. Pure — returns a new record
// (the input is untouched) plus whether the step was found. The
// trap script's record writes apply this same transition; this
// function is the definition, the script mirrors it. */
export function advanceRecord(
  record: IncidentRecord,
  stepId: string,
  outcome: { status: IncidentStepStatus; jobId?: string | null; refusal?: string | null },
): { record: IncidentRecord; changed: boolean } {
  let changed = false;
  const steps = record.steps.map((s) => {
    if (s.id !== stepId) return s;
    changed = true;
    return {
      ...s,
      status: outcome.status,
      ...(outcome.jobId !== undefined ? { jobId: outcome.jobId } : {}),
      ...(outcome.refusal !== undefined ? { refusal: outcome.refusal } : {}),
    };
  });
  return { record: { ...record, steps }, changed };
}

/** The trap-script invocation for one coordinator operation.
// Pure — the script's shape is unit-tested. */
export function coordinatorTrapScript(args: {
  bunPath: string;
  scriptPath: string;
  serverUrl: string;
  operation: "enqueue" | "job-status";
  slot?: string;
  spec?: string;
  inputJson?: string;
  runId?: string;
  trapId?: string;
  slotBindingsJson?: string;
  priority?: number;
  jobId?: string;
  /** The authority the trap is enqueued under (Option A). The
   * coordinator enqueues as "coordinator"; a Director-launched
   * workflow (e.g. main-breakage) enqueues as
   * "director-launched". Defaults to "coordinator" — the
   * coordinator's behavior is unchanged when it is absent. */
  slotCaller?: "coordinator" | "director-launched";
  outFile: string;
}): string {
  const parts = [
    shellQuote(args.bunPath),
    shellQuote(args.scriptPath),
    "--server",
    shellQuote(args.serverUrl),
    "--op",
    args.operation,
  ];
  if (args.slot !== undefined) parts.push("--slot", shellQuote(args.slot));
  if (args.spec !== undefined) parts.push("--spec", shellQuote(args.spec));
  if (args.inputJson !== undefined) parts.push("--input-json", shellQuote(args.inputJson));
  if (args.runId !== undefined) parts.push("--run-id", shellQuote(args.runId));
  if (args.trapId !== undefined) parts.push("--trap-id", shellQuote(args.trapId));
  if (args.slotBindingsJson !== undefined) parts.push("--slot-bindings-json", shellQuote(args.slotBindingsJson));
  if (args.priority !== undefined) parts.push("--priority", String(args.priority));
  if (args.slotCaller !== undefined) parts.push("--slot-caller", args.slotCaller);
  if (args.jobId !== undefined) parts.push("--job-id", shellQuote(args.jobId));
  parts.push("--out", shellQuote(args.outFile));
  return parts.join(" ");
}

/** Parse the trap script's one-line stdout: a JSON summary
// (`{ok: true, ...}`) or an `ERROR <message>` line. Pure. */
export function parseTrapSummary(
  stdout: string,
): { ok: true; summary: JsonObject } | { ok: false; error: string } {
  const line = (stdout ?? "").trim().split("\n").filter((l) => l.trim() !== "").pop() ?? "";
  if (line.startsWith("ERROR ")) return { ok: false, error: line.slice("ERROR ".length) };
  try {
    const parsed: unknown = JSON.parse(line);
    if (isPlainObject(parsed) && parsed.ok === true) return { ok: true, summary: parsed };
    return { ok: false, error: "coordinator: trap script printed a non-ok summary: " + JSON.stringify(line.slice(0, 200)) };
  } catch {
    return { ok: false, error: "coordinator: trap script printed unparseable output: " + JSON.stringify(line.slice(0, 200)) };
  }
}

/** Build the coordinator liveness record the Director's loop
// reads for the coordinator-death watch. Pure. */
export function buildCoordinatorLiveness(
  coordinatorId: string,
  startedAt: number,
  beatAt: number,
): { coordinatorId: string; startedAt: number; lastBeatAt: number } {
  return { coordinatorId, startedAt, lastBeatAt: beatAt };
}

function countSteps(record: IncidentRecord): { pending: number; trapped: number; done: number; refused: number } {
  const counts = { pending: 0, trapped: 0, done: 0, refused: 0 };
  for (const s of record.steps) counts[s.status] += 1;
  return counts;
}

function refusedCoordinatorReport(args: {
  coordinatorId: string;
  incidentId: string;
  owner: string;
  launchedBy?: string;
  cancelChecked: boolean;
  cancelled: boolean;
  dryRun: boolean;
  recordPath: string;
  reasons: string[];
}): CoordinatorReport {
  return {
    coordinatorId: args.coordinatorId,
    incidentId: args.incidentId,
    verdict: args.cancelled ? "cancelled" : "refused",
    steps: { pending: 0, trapped: 0, done: 0, refused: 0 },
    enqueued: [],
    refusals: [],
    notes: args.reasons,
    dryRun: args.dryRun,
    cancelChecked: args.cancelChecked,
    cancelled: args.cancelled,
    recordPath: args.recordPath,
    restartedBy: null,
    owner: args.owner,
    ...(args.launchedBy !== undefined ? { launchedBy: args.launchedBy } : {}),
  };
}

/** Write one text file through chunked base64 traps + rename +
// read-back (the dispatch pattern). Throws loudly on any failure
// — a half-written incident record must not report success. */
function writeTextFile(tmpPath: string, destPath: string, content: string): void {
  const chunks = splitHandoffChunks(content);
  for (let i = 0; i < chunks.length; i++) {
    const r = exec({ cmd: "/bin/sh", args: ["-c", chunkWriteScript(chunks[i], i, tmpPath)] });
    if (r.exitCode !== 0 || (r.stdout ?? "").trim() !== "CHUNK " + i) {
      throw new Error(
        "coordinator: write chunk " + i + " failed for " + destPath + ": " + JSON.stringify((r.stdout ?? "").slice(0, 200)),
      );
    }
  }
  const fin = exec({ cmd: "/bin/sh", args: ["-c", finalizeWriteScript(tmpPath, destPath, "json")] });
  if (fin.exitCode !== 0) {
    throw new Error("coordinator: write finalize failed for " + destPath + " (rc " + fin.exitCode + ")");
  }
  const summary = parseWriteSummary(fin.stdout ?? "");
  if (summary.path !== destPath) {
    throw new Error("coordinator: write summary names the wrong path: " + JSON.stringify(summary.path));
  }
}

export default function driveCoordinator(input: CoordinatorInput): CoordinatorReport {
  const coordinatorId =
    isPlainObject(input) && isPlainObject(input.run) && isNonEmptyString(input.run["coordinatorId"])
      ? (input.run["coordinatorId"] as string)
      : "coordinator-" + new Date().toISOString();
  const owner = isPlainObject(input) && isNonEmptyString(input.owner) ? input.owner : "unknown";
  const launchedBy = isPlainObject(input) && isNonEmptyString(input.launchedBy) ? input.launchedBy : undefined;
  const recordPath =
    isPlainObject(input) && isPlainObject(input.run) && isNonEmptyString(input.run["recordPath"])
      ? (input.run["recordPath"] as string)
      : "";

  if (!isPlainObject(input)) throw new Error("coordinator: input is not an object");
  if (!isPlainObject(input.run)) {
    return refusedCoordinatorReport({
      coordinatorId,
      incidentId: "",
      owner,
      launchedBy,
      cancelChecked: false,
      cancelled: false,
      dryRun: false,
      recordPath,
      reasons: ["run is not an object"],
    });
  }
  const errors = validateCoordinatorInput(input);
  if (errors.length > 0) {
    return refusedCoordinatorReport({
      coordinatorId,
      incidentId: "",
      owner,
      launchedBy,
      cancelChecked: false,
      cancelled: false,
      dryRun: input.run.dryRun === true,
      recordPath,
      reasons: errors,
    });
  }

  const run = input.run;
  const project = input.project;
  const dryRun = run.dryRun === true;
  const maxSteps = run.maxSteps ?? COORDINATOR_DEFAULT_MAX_STEPS;
  const bun = run.bunPath ?? COORDINATOR_BUN_PATH;
  const nowMs = Date.parse(run.now ?? new Date().toISOString());
  const notes: string[] = [];
  const enqueued: string[] = [];
  const refusals: { stepId: string; reason: string }[] = [];

  // mkdir the work dirs first (the daily-brief pattern).
  const mkdir = exec({
    cmd: "/bin/sh",
    args: ["-c", "mkdir -p " + shellQuote(project.workDir) + " " + shellQuote(project.workDir + "/tmp") + "\n"],
  });
  if (mkdir.exitCode !== 0) {
    return refusedCoordinatorReport({
      coordinatorId,
      incidentId: "",
      owner,
      launchedBy,
      cancelChecked: false,
      cancelled: false,
      dryRun,
      recordPath,
      reasons: ["could not create workDir " + project.workDir + " (exit " + mkdir.exitCode + ")"],
    });
  }

  // Cancel check-then-act (the triage pattern). A null/absent run
  // is refused, never dereferenced.
  let cancelChecked = false;
  if (run.runId) {
    const cancel = exec({ cmd: "/bin/sh", args: ["-c", cancelCheckScript(project.stateDir, run.runId)] });
    if (cancel.exitCode !== 0) {
      return refusedCoordinatorReport({
        coordinatorId,
        incidentId: "",
        owner,
        launchedBy,
        cancelChecked: true,
        cancelled: false,
        dryRun,
        recordPath,
        reasons: ["cancel check failed for " + run.runId + " (exit " + cancel.exitCode + ")"],
      });
    }
    const runStatus = parseRunStatus(cancel.stdout);
    if (runStatus === "missing") {
      return refusedCoordinatorReport({
        coordinatorId,
        incidentId: "",
        owner,
        launchedBy,
        cancelChecked: true,
        cancelled: false,
        dryRun,
        recordPath,
        reasons: ["run " + run.runId + " not found in " + project.stateDir + "/queue.json"],
      });
    }
    cancelChecked = true;
    if (runStatus === "cancelled") {
      return refusedCoordinatorReport({
        coordinatorId,
        incidentId: "",
        owner,
        launchedBy,
        cancelChecked: true,
        cancelled: true,
        dryRun,
        recordPath,
        reasons: ["run " + run.runId + " is cancelled"],
      });
    }
    // The queue entry's live statuses are "queued" | "running" |
    // "held" | "done" | "failed" | "cancelled" (host.ts) — there is
    // no "active" status, and a workflow executes while its own
    // entry is "running". Anything else (held, done, failed) is a
    // run that must not drive.
    if (runStatus !== "running") {
      return refusedCoordinatorReport({
        coordinatorId,
        incidentId: "",
        owner,
        launchedBy,
        cancelChecked: true,
        cancelled: false,
        dryRun,
        recordPath,
        reasons: ["run " + run.runId + " has unexpected status " + JSON.stringify(runStatus)],
      });
    }
  }

  // --- Read the incident record (48KB bound). ---
  const read = exec({
    cmd: "/bin/sh",
    args: ["-c", readFileScript(recordPath, COORDINATOR_RECORD_READ_MAX_BYTES)],
  });
  if (read.exitCode !== 0) {
    return refusedCoordinatorReport({
      coordinatorId,
      incidentId: "",
      owner,
      launchedBy,
      cancelChecked,
      cancelled: false,
      dryRun,
      recordPath,
      reasons: ["could not read incident record " + recordPath + " (exit " + read.exitCode + ": " + (read.stdout ?? "").trim().slice(0, 200) + ")"],
    });
  }
  let recordText: string;
  try {
    const parsed = parseReadOutput(read.stdout ?? "");
    if (parsed.total > COORDINATOR_RECORD_READ_MAX_BYTES) {
      return refusedCoordinatorReport({
        coordinatorId,
        incidentId: "",
        owner,
        launchedBy,
        cancelChecked,
        cancelled: false,
        dryRun,
        recordPath,
        reasons: ["incident record " + recordPath + " is " + parsed.total + " bytes, over the " + COORDINATOR_RECORD_READ_MAX_BYTES + " read bound"],
      });
    }
    recordText = parsed.content;
  } catch (e) {
    return refusedCoordinatorReport({
      coordinatorId,
      incidentId: "",
      owner,
      launchedBy,
      cancelChecked,
      cancelled: false,
      dryRun,
      recordPath,
      reasons: ["could not parse incident record read: " + (e instanceof Error ? e.message : String(e))],
    });
  }
  let recordJson: unknown;
  try {
    recordJson = JSON.parse(recordText);
  } catch {
    return refusedCoordinatorReport({
      coordinatorId,
      incidentId: "",
      owner,
      launchedBy,
      cancelChecked,
      cancelled: false,
      dryRun,
      recordPath,
      reasons: ["incident record " + recordPath + " is not valid JSON"],
    });
  }
  const validated = validateIncidentRecord(recordJson);
  if (validated.record === null) {
    return refusedCoordinatorReport({
      coordinatorId,
      incidentId: "",
      owner,
      launchedBy,
      cancelChecked,
      cancelled: false,
      dryRun,
      recordPath,
      reasons: validated.errors,
    });
  }
  let record = validated.record;
  const incidentId = record.incidentId;
  // The record names the coordinator driving it now; a replacement
  // run carries `run.restartedBy` naming the watch job that
  // started it — the record proves the Director did not restart it
  // by hand.
  const restartedBy = run.restartedBy ?? record.restartedBy ?? null;
  record = { ...record, coordinatorId, ...(restartedBy !== null ? { restartedBy } : {}) };

  const livenessPath = project.stateDir + "/liveness/coordinator.json";
  const beatLiveness = (): void => {
    const liveness = buildCoordinatorLiveness(coordinatorId, nowMs, Date.now());
    writeTextFile(
      project.workDir + "/tmp/liveness.json",
      livenessPath,
      JSON.stringify(liveness, null, 2) + "\n",
    );
  };
  if (!dryRun) {
    try {
      beatLiveness();
    } catch (e) {
      return refusedCoordinatorReport({
        coordinatorId,
        incidentId,
        owner,
        launchedBy,
        cancelChecked,
        cancelled: false,
        dryRun,
        recordPath,
        reasons: ["could not write coordinator liveness " + livenessPath + ": " + (e instanceof Error ? e.message : String(e))],
      });
    }
  } else {
    notes.push("dry-run: liveness write to " + livenessPath + " planned, not written");
  }

  const persistRecord = (): void => {
    writeTextFile(
      project.workDir + "/tmp/record.json",
      recordPath,
      JSON.stringify(record, null, 2) + "\n",
    );
  };

  // --- Drive the record, one step at a time. ---
  let actions = 0;
  const trapBase = {
    bunPath: bun,
    scriptPath: project.repo + "/apps/agentts/scripts/coordinator-trap.ts",
    serverUrl: run.serverUrl,
  };
  for (const step of [...record.steps]) {
    if (actions >= maxSteps) {
      notes.push("step cap " + maxSteps + " reached; remaining steps stay for the next drive");
      break;
    }
    if (step.status === "done" || step.status === "refused") continue;
    if (step.status === "pending") {
      if (dryRun) {
        notes.push("dry-run: would enqueue trap for step " + step.id + " to slot " + step.slot + " (spec " + step.spec + ")");
        continue;
      }
      const trapId = "coordinator-" + incidentId + "-" + step.id;
      const outFile = project.workDir + "/tmp/enqueue-" + step.id + ".json";
      const r = exec({
        cmd: "/bin/sh",
        args: [
          "-c",
          coordinatorTrapScript({
            ...trapBase,
            operation: "enqueue",
            slot: step.slot,
            spec: step.spec,
            inputJson: JSON.stringify(step.input ?? {}),
            runId: run.runId,
            trapId,
            ...(run.slotBindings !== undefined ? { slotBindingsJson: JSON.stringify(run.slotBindings) } : {}),
            outFile,
          }),
        ],
      });
      actions += 1;
      const parsed = parseTrapSummary(r.stdout ?? "");
      if (r.exitCode === 0 && parsed.ok) {
        const jobId = parsed.summary.jobId as string;
        const advanced = advanceRecord(record, step.id, { status: "trapped", jobId });
        if (!advanced.changed) {
          notes.push("step " + step.id + " vanished from the record between read and advance; enqueue " + jobId + " stands");
          continue;
        }
        record = advanced.record;
        try {
          persistRecord();
        } catch (e) {
          return refusedCoordinatorReport({
            coordinatorId,
            incidentId,
            owner,
            launchedBy,
            cancelChecked,
            cancelled: false,
            dryRun,
            recordPath,
            reasons: ["could not persist incident record after enqueueing step " + step.id + ": " + (e instanceof Error ? e.message : String(e))],
          });
        }
        enqueued.push(jobId);
        notes.push("step " + step.id + " trapped as " + jobId + " (slot " + step.slot + ")");
      } else {
        const reason =
          parsed.ok === false
            ? parsed.error
            : "trap script exited " + r.exitCode + " with no summary";
        const advanced = advanceRecord(record, step.id, { status: "refused", refusal: reason });
        record = advanced.record;
        try {
          persistRecord();
        } catch (e) {
          return refusedCoordinatorReport({
            coordinatorId,
            incidentId,
            owner,
            launchedBy,
            cancelChecked,
            cancelled: false,
            dryRun,
            recordPath,
            reasons: ["could not persist incident record after refusing step " + step.id + ": " + (e instanceof Error ? e.message : String(e))],
          });
        }
        refusals.push({ stepId: step.id, reason });
        notes.push("step " + step.id + " refused: " + reason);
      }
      continue;
    }
    // trapped: check the job's status, advance on completion.
    if (step.status === "trapped") {
      if (dryRun) {
        notes.push("dry-run: would check job-status for step " + step.id + " (" + (step.jobId ?? "no jobId") + ")");
        continue;
      }
      if (!step.jobId) {
        const reason = "step " + step.id + " is trapped with no jobId";
        const advanced = advanceRecord(record, step.id, { status: "refused", refusal: reason });
        record = advanced.record;
        try {
          persistRecord();
        } catch (e) {
          return refusedCoordinatorReport({
            coordinatorId,
            incidentId,
            owner,
            launchedBy,
            cancelChecked,
            cancelled: false,
            dryRun,
            recordPath,
            reasons: ["could not persist incident record after refusing step " + step.id + ": " + (e instanceof Error ? e.message : String(e))],
          });
        }
        refusals.push({ stepId: step.id, reason });
        notes.push("step " + step.id + " refused: " + reason);
        continue;
      }
      const outFile = project.workDir + "/tmp/status-" + step.id + ".json";
      const r = exec({
        cmd: "/bin/sh",
        args: [
          "-c",
          coordinatorTrapScript({
            ...trapBase,
            operation: "job-status",
            jobId: step.jobId,
            outFile,
          }),
        ],
      });
      actions += 1;
      const parsed = parseTrapSummary(r.stdout ?? "");
      if (r.exitCode === 0 && parsed.ok) {
        const jobStatus = parsed.summary.status as string;
        if (jobStatus === "completed") {
          const advanced = advanceRecord(record, step.id, { status: "done" });
          record = advanced.record;
          try {
            persistRecord();
          } catch (e) {
            return refusedCoordinatorReport({
              coordinatorId,
              incidentId,
              owner,
              launchedBy,
              cancelChecked,
              cancelled: false,
              dryRun,
              recordPath,
              reasons: ["could not persist incident record after completing step " + step.id + ": " + (e instanceof Error ? e.message : String(e))],
            });
          }
          notes.push("step " + step.id + " done (job " + step.jobId + " completed)");
        } else if (jobStatus === "failed" || jobStatus === "cancelled") {
          const reason = "step " + step.id + " job " + step.jobId + " ended " + jobStatus;
          const advanced = advanceRecord(record, step.id, { status: "refused", refusal: reason });
          record = advanced.record;
          try {
            persistRecord();
          } catch (e) {
            return refusedCoordinatorReport({
              coordinatorId,
              incidentId,
              owner,
              launchedBy,
              cancelChecked,
              cancelled: false,
              dryRun,
              recordPath,
              reasons: ["could not persist incident record after refusing step " + step.id + ": " + (e instanceof Error ? e.message : String(e))],
            });
          }
          refusals.push({ stepId: step.id, reason });
          notes.push("step " + step.id + " refused: " + reason);
        } else {
          notes.push("step " + step.id + " still trapped (job " + step.jobId + " is " + jobStatus + ")");
        }
      } else {
        const reason =
          parsed.ok === false ? parsed.error : "trap script exited " + r.exitCode + " with no summary";
        notes.push("step " + step.id + " job-status check failed (" + reason + "); step stays trapped");
      }
    }
  }

  if (!dryRun) {
    try {
      beatLiveness();
    } catch (e) {
      notes.push("liveness beat after the drive failed: " + (e instanceof Error ? e.message : String(e)));
    }
  }

  const counts = countSteps(record);
  const verdict =
    dryRun
      ? "dry-run"
      : counts.pending + counts.trapped > 0
        ? "in-progress"
        : counts.refused > 0
          ? "blocked"
          : "completed";
  return {
    coordinatorId,
    incidentId,
    verdict,
    steps: counts,
    enqueued,
    refusals,
    notes,
    dryRun,
    cancelChecked,
    cancelled: false,
    recordPath,
    restartedBy,
    owner,
    ...(launchedBy !== undefined ? { launchedBy } : {}),
  };
}
