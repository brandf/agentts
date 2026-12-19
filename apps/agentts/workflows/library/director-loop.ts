// director-loop — the Director loop as a lead workflow.
//
// The Director's loop runs by hand every hour (read + judge six
// reports, relay landings, deliver the hourly exec report) and the
// hourly-report worker misreads chats. If the bar is no
// hand-operated stage, the Director's job fails it first. Filing:
// BACKLOG.md heading 749 ("Unfiled: Director loop as a lead
// workflow — every merge verified, every issue closed, every
// report read/judged/relayed by hand (High)"). Parent BRA-216.
// Brandon's rule (Nov 22, 08:25 PST — "lead workflows are
// chore/process drivers"): leads may use docs, briefs, exec as
// tools, but their process and chores must be driven by workflows
// — including the hourly reports.
//
// The five steps (the filing's sequence, carried verbatim):
//   1. verify     — read the merge report from the file (the
//                     delivery file, never a relayed summary) and
//                     check the verdict, applied/planned, the
//                     tier-1 counts, the baselines.
//   2. close      — close the issues in Linear for the merge
//                     (save_issue to Done); when Linear is
//                     unavailable the close is recorded in the
//                     file-first record, never dropped silently.
//   3. read-judge — read each lead's hourly report file, extract
//                     the facts, verify the Director's judgment
//                     against them, record it. The Director
//                     decides in its session and carries the
//                     judgment in the input; the workflow never
//                     invents a judgment — a report with no
//                     judgment is surfaced, never judged here.
//   4. relay      — build the landing-report payload (the four
//                     leads the Director relays to) and the
//                     judgment payloads, one per lead. The
//                     workflow sends no messages; it returns the
//                     delivery payloads and the launcher sends
//                     them (the main-breakage shape).
//   5. exec-report — build the hourly exec-report payload from
//                     the verified state and return it as a full
//                     visible message; the launcher sends it to
//                     Brandon. Every handoff arrival it claims is
//                     verified from the chat's turns by
//                     verifyHandoffArrival, never from a report's
//                     prose, never with an invented timestamp.
//
// The hourly-report worker fix (part of this build): the recorded
// misread (Nov 25, ~08:27 PST) — the report worker read Fleet
// Ops' 07:19 report and invented the timestamp "07:00:09" for the
// 06:52 check handoff's arrival, claiming it "did arrive
// (07:00:09)" when the timestamp does not appear in Fleet Ops'
// report at all and the Director verified by grep that the
// handoff never arrived. The fix is the rule, embodied in
// verifyHandoffArrival: a handoff's arrival is verified from the
// chat's turns (the turn's seq + timestamp), never from a
// report's prose. A claim with no turn is "not arrived".
//
// Header decisions (settled by the builder, before any step):
// - Round-id shape: input-carried `roundId`, else derived
//   `director-loop-<YYYY-MM-DD>-<HHMM>` from run.now (or now).
// - Record schema: DirectorLoopRecord below (the five steps +
//   the round-level fields). A step that runs without its
//   required prior step refuses loudly, never proceeds on a
//   missing record.
// - Resume rule: a re-run with an open round resumes at the
//   first unrecorded step (the first step not "done"); it never
//   restarts the sequence, never re-verifies, never re-closes.
// - Judgment shape: input-carried `judgments`, one per lead
//   report — {lead, reportPath, verdict, taskId, origination}.
//   The verdict is "top-grade" or "warning". The workflow
//   verifies each judgment names the report file + the lead +
//   an allowed verdict + a task id; a report with no judgment
//   is recorded "surfaced" and relayed as awaiting judgment.
// - Merge-failed is not a round failure: a delivery with
//   verdict "failed" records the merge as failed (the round
//   reports the failure, it does not claim a landing). A
//   missing or unparseable delivery file refuses the verify
//   step loudly — a round never reports a merge it cannot read.
// - Linear close: `linear call-tool --name save_issue
//   --arguments-json '{"id": "<id>", "state": "Done"}'` via an
//   exec trap (the triage Linear envelope: result.content[0]
//   .text carries the inner JSON). The linear bin is
//   input-carried (default TRIAGE_LINEAR_BIN) so the drill can
//   point it at a stub and never touch real Linear.
// - File-first close: when the Linear call fails (no grant,
//   free-plan limit, non-zero exit), the close is recorded in
//   the round record as closedVia "file-first" with the BACKLOG
//   closure marker text; the close is recorded either way.
// - The workflow sends no messages. It returns the delivery
//   payloads; the launcher sends them: the judgment payloads
//   (one per lead), the landing-report payload (at landing),
//   and the exec-report payload (the full visible message to
//   Brandon).
// - The verdict is "complete" only when all five steps are
//   done; a round with a surfaced report is
//   "complete-with-surfaced" (the surfaced report is named,
//   the round is not held for it).
//
// Known v0 limits, carried verbatim in every report:
// - The judgment is decided in the Director's session before
//   launch (carried in the input). A live decide trap for the
//   judgment is a follow-up, not built here — the workflow
//   presents the facts and carries the decision; it does not
//   hold the run for one.
// - The exec-report payload is assembled from the round's
//   verified state only (the merge check, the judgments, the
//   land-queue state, the handoff arrivals). It does not read
//   the leads' chats itself — the handoff turns are carried in
//   the input (run.handoffTurns) and verified by
//   verifyHandoffArrival.
// - One round record per run (one recordPath); a fleet running
//   two rounds at once runs one director-loop run per record.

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
export const DIRECTOR_LOOP_BUN_PATH = "/opt/hatch-image/bin/bun";

/** The linear CLI binary (tests override with run.linearBin). */
export const DIRECTOR_LOOP_LINEAR_BIN = "/opt/hatch/bin/linear";

/** The record read bound (the land-queue bound). */
export const DIRECTOR_LOOP_RECORD_READ_MAX_BYTES = 48 * 1024;

/** The report-file read bound (a lead report is ~30KB). */
export const DIRECTOR_LOOP_REPORT_READ_MAX_BYTES = 48 * 1024;

/** The default step cap per drive run. */
export const DIRECTOR_LOOP_DEFAULT_MAX_STEPS = 10;

/** One round step's state. `pending` → `done` (result
 * recorded); any guardrail violation moves it to `refused`
 * with the reason named; a report with no judgment moves the
 * read-judge step to `surfaced` (recorded, relayed as awaiting
 * judgment, never judged by the workflow). */
export type DirectorLoopStepStatus = "pending" | "done" | "refused" | "surfaced";

export type DirectorLoopStepId =
  | "verify"
  | "close"
  | "read-judge"
  | "relay"
  | "exec-report";

export interface DirectorLoopStep {
  id: DirectorLoopStepId;
  spec: string;
  status: DirectorLoopStepStatus;
  refusal?: string | null;
  verdict?: JsonObject | null;
  recordedAt?: string | null;
}

/** The five steps in order, with the filing's job spec. */
export const DIRECTOR_LOOP_STEP_DEFS: { id: DirectorLoopStepId; spec: string }[] = [
  { id: "verify", spec: "director-loop: verify the merge report from the delivery file (verdict, applied/planned, tier-1 counts, baselines)" },
  { id: "close", spec: "director-loop: close the issues in Linear for the merge (save_issue to Done; file-first when Linear is unavailable)" },
  { id: "read-judge", spec: "director-loop: read each lead hourly report file, extract the facts, verify the Director judgment against them, record it" },
  { id: "relay", spec: "director-loop: build the landing-report payload (the four leads) and the judgment payloads (one per lead)" },
  { id: "exec-report", spec: "director-loop: build the hourly exec-report payload from the verified state (every handoff arrival verified from the chat turns)" },
];

/** A judgment the Director decided in its session, carried in
 * the input. The workflow verifies it, it never invents one. */
export interface DirectorJudgment {
  lead: string;
  reportPath: string;
  verdict: "top-grade" | "warning";
  taskId: string;
  origination: string | null;
}

/** One chat turn, as the report worker reads it. The turn's
 * seq + timestamp are the arrival evidence — a handoff's
 * arrival is a turn, never a report's prose. */
export interface ChatTurn {
  seq: number;
  timestamp: string;
  text: string;
}

/** The round record — the durable cross-shift state. A later
 * run seeds from the record and never restarts the sequence. */
export interface DirectorLoopRecord {
  roundId: string;
  hour: string;
  steps: DirectorLoopStep[];
  mergeId: string | null;
  mergeCheck: MergeDeliveryCheck | null;
  closedIssues: { issueId: string; closedVia: "linear" | "file-first"; at: string }[];
  judgments: { lead: string; reportPath: string; verdict: "top-grade" | "warning"; taskId: string; origination: string | null }[];
  surfaced: { lead: string; reportPath: string; reason: string }[];
  verdict: "open" | "complete" | "complete-with-surfaced" | "refused";
  createdAt: string;
  updatedAt: string;
}

export interface DirectorLoopProject {
  repo: string;
  stateDir: string;
  workDir: string;
}

export interface DirectorLoopRun {
  roundId?: string;
  recordPath?: string;
  hour: string;
  serverUrl?: string;
  dryRun?: boolean;
  maxSteps?: number;
  runId?: string;
  bunPath?: string;
  linearBin?: string;
  now?: string;
  /** The merge delivery file for this round (null when no merge
   * landed this round — the verify step records "no merge",
   * it does not refuse). */
  deliveryPath?: string | null;
  /** The issues to close for the merge (empty when no merge). */
  issuesToClose?: string[];
  /** The lead report files for this round. */
  reportPaths?: string[];
  /** The judgments the Director decided in its session. */
  judgments?: DirectorJudgment[];
  /** The chat turns the exec-report step verifies handoff
   * arrivals against (the Director's chat, newest first). */
  handoffTurns?: ChatTurn[];
  /** The handoffs the exec report claims arrived (checked
   * against handoffTurns by verifyHandoffArrival). */
  claimedHandoffs?: string[];
  /** The land-queue file, for the exec-report state. */
  landQueuePath?: string;
}

export interface DirectorLoopInput {
  project: DirectorLoopProject;
  run: DirectorLoopRun;
  owner: string;
  launchedBy?: string;
}

/** The merge delivery check — the verify step's result. */
export interface MergeDeliveryCheck {
  mergeId: string;
  verdict: "merged" | "failed" | "dry-run";
  appliedEqualsPlanned: boolean;
  appliedCount: number;
  plannedCount: number;
  conflictsEmpty: boolean;
  typecheckPassed: boolean;
  suitePassed: boolean;
  sectionsRan: number;
  totalOk: number;
  failedSections: string[];
  baselineUpdated: boolean;
}

/** The facts the workflow extracts from a lead report file.
 * Evidence for the judgment, never the judgment itself. */
export interface ReportFacts {
  reportPath: string;
  lead: string;
  hour: string;
  ready: boolean;
  taskIds: string[];
  originations: string[];
}

export interface JudgmentPayload {
  to: string;
  lead: string;
  reportPath: string;
  verdict: "top-grade" | "warning";
  taskId: string;
  origination: string | null;
  roundId: string;
}

export interface LandingReportPayload {
  to: string[];
  roundId: string;
  mergeId: string;
  verdict: "merged" | "failed" | "dry-run";
  sectionsRan: number;
  totalOk: number;
  closedIssues: string[];
}

export interface HandoffArrival {
  handoffId: string;
  arrived: boolean;
  seq: number | null;
  timestamp: string | null;
}

export interface ExecReportPayload {
  to: string;
  roundId: string;
  hour: string;
  merge: MergeDeliveryCheck | null;
  judgments: JudgmentPayload[];
  surfaced: { lead: string; reportPath: string; reason: string }[];
  handoffs: HandoffArrival[];
  landQueueBytes: number | null;
}

export interface DirectorLoopReport {
  roundId: string;
  hour: string;
  verdict: "complete" | "complete-with-surfaced" | "refused" | "dry-run" | "cancelled";
  steps: { pending: number; done: number; refused: number; surfaced: number };
  mergeCheck: MergeDeliveryCheck | null;
  closedIssues: { issueId: string; closedVia: "linear" | "file-first"; at: string }[];
  judgments: JudgmentPayload[];
  surfaced: { lead: string; reportPath: string; reason: string }[];
  landingReport: LandingReportPayload | null;
  execReport: ExecReportPayload | null;
  notes: string[];
  dryRun: boolean;
  cancelChecked: boolean;
  cancelled: boolean;
  recordPath: string;
  owner: string;
  launchedBy?: string;
}

/** Derive the round id when the input does not carry one.
 * Pure. `director-loop-<YYYY-MM-DD>-<HHMM>` from run.now. */
export function deriveRoundId(nowIso: string): string {
  const d = new Date(nowIso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    "director-loop-" +
    d.getUTCFullYear() +
    "-" +
    pad(d.getUTCMonth() + 1) +
    "-" +
    pad(d.getUTCDate()) +
    "-" +
    pad(d.getUTCHours()) +
    pad(d.getUTCMinutes())
  );
}

/** The round record path for a round id. Pure. */
export function directorLoopRecordPath(stateDir: string, roundId: string): string {
  return stateDir + "/director-loop/" + roundId + ".json";
}

/** Build a fresh round record. Pure. */
export function buildDirectorLoopRecord(args: {
  roundId: string;
  hour: string;
  nowIso: string;
}): DirectorLoopRecord {
  return {
    roundId: args.roundId,
    hour: args.hour,
    steps: DIRECTOR_LOOP_STEP_DEFS.map((d) => ({
      id: d.id,
      spec: d.spec,
      status: "pending" as const,
      refusal: null,
      verdict: null,
      recordedAt: null,
    })),
    mergeId: null,
    mergeCheck: null,
    closedIssues: [],
    judgments: [],
    surfaced: [],
    verdict: "open",
    createdAt: args.nowIso,
    updatedAt: args.nowIso,
  };
}

/** Validate the director-loop input. Pure — returns the errors
 * (empty when valid). Every error names the field. */
export function validateDirectorLoopInput(input: unknown): string[] {
  const errors: string[] = [];
  if (!isPlainObject(input)) return ["input is not an object"];
  if (!isPlainObject(input.project)) errors.push("project is not an object");
  else {
    if (!isNonEmptyString(input.project.repo)) errors.push("project.repo is required");
    if (!isNonEmptyString(input.project.stateDir)) errors.push("project.stateDir is required");
    if (!isNonEmptyString(input.project.workDir)) errors.push("project.workDir is required");
  }
  if (!isPlainObject(input.run)) errors.push("run is not an object");
  else {
    if (!isNonEmptyString(input.run.hour)) errors.push("run.hour is required");
    if (input.run.roundId !== undefined && !isNonEmptyString(input.run.roundId)) {
      errors.push("run.roundId must be a non-empty string when present");
    }
    if (input.run.recordPath !== undefined && !isNonEmptyString(input.run.recordPath)) {
      errors.push("run.recordPath must be a non-empty string when present");
    }
    if (input.run.maxSteps !== undefined && (!Number.isInteger(input.run.maxSteps) || (input.run.maxSteps as number) < 1)) {
      errors.push("run.maxSteps must be a positive integer when present");
    }
    if (input.run.issuesToClose !== undefined && !Array.isArray(input.run.issuesToClose)) {
      errors.push("run.issuesToClose must be an array when present");
    }
    if (input.run.reportPaths !== undefined && !Array.isArray(input.run.reportPaths)) {
      errors.push("run.reportPaths must be an array when present");
    }
    if (input.run.judgments !== undefined) {
      if (!Array.isArray(input.run.judgments)) errors.push("run.judgments must be an array when present");
      else {
        for (const j of input.run.judgments as unknown[]) {
          if (!isPlainObject(j)) { errors.push("a judgment is not an object"); continue; }
          if (!isNonEmptyString(j.lead)) errors.push("a judgment has no lead");
          if (!isNonEmptyString(j.reportPath)) errors.push("a judgment has no reportPath");
          if (j.verdict !== "top-grade" && j.verdict !== "warning") {
            errors.push("a judgment has an unknown verdict " + JSON.stringify(j.verdict));
          }
          if (!isNonEmptyString(j.taskId)) errors.push("a judgment has no taskId");
        }
      }
    }
    if (input.run.handoffTurns !== undefined) {
      if (!Array.isArray(input.run.handoffTurns)) errors.push("run.handoffTurns must be an array when present");
      else {
        for (const t of input.run.handoffTurns as unknown[]) {
          if (!isPlainObject(t)) { errors.push("a handoff turn is not an object"); continue; }
          if (typeof t.seq !== "number") errors.push("a handoff turn has no numeric seq");
          if (!isNonEmptyString(t.timestamp)) errors.push("a handoff turn has no timestamp");
          if (typeof t.text !== "string") errors.push("a handoff turn has no text");
        }
      }
    }
  }
  if (!isNonEmptyString(input.owner)) errors.push("owner is required");
  return errors;
}

/** Validate a round record. Pure — returns the record or null +
 * the errors. Every error names the field. */
export function validateDirectorLoopRecord(value: unknown): { record: DirectorLoopRecord | null; errors: string[] } {
  const errors: string[] = [];
  if (!isPlainObject(value)) return { record: null, errors: ["round record is not an object"] };
  if (!isNonEmptyString(value.roundId)) errors.push("roundId is required");
  if (!isNonEmptyString(value.hour)) errors.push("hour is required");
  if (!Array.isArray(value.steps)) errors.push("steps is not an array");
  else {
    const ids = new Set<string>();
    for (const s of value.steps as unknown[]) {
      if (!isPlainObject(s)) { errors.push("a step is not an object"); continue; }
      if (!isNonEmptyString(s.id)) { errors.push("a step has no id"); continue; }
      ids.add(s.id as string);
      if (s.status !== "pending" && s.status !== "done" && s.status !== "refused" && s.status !== "surfaced") {
        errors.push("step " + s.id + " has an unknown status " + JSON.stringify(s.status));
      }
    }
    for (const d of DIRECTOR_LOOP_STEP_DEFS) {
      if (!ids.has(d.id)) errors.push("step " + d.id + " is missing from the record");
    }
  }
  if (!isNonEmptyString(value.createdAt)) errors.push("createdAt is required");
  if (!isNonEmptyString(value.updatedAt)) errors.push("updatedAt is required");
  if (errors.length > 0) return { record: null, errors };
  return { record: value as unknown as DirectorLoopRecord, errors: [] };
}

/** Find a step by id. Pure. */
export function stepById(record: DirectorLoopRecord, stepId: DirectorLoopStepId): DirectorLoopStep | undefined {
  return record.steps.find((s) => s.id === stepId);
}

/** The first step not "done" (the resume point). Pure. A
 * "surfaced" step counts as recorded — the resume never
 * re-surfaces it. */
export function firstUnrecordedStep(record: DirectorLoopRecord): DirectorLoopStep | undefined {
  return record.steps.find((s) => s.status !== "done" && s.status !== "surfaced");
}

/** Advance one step's state (immutable — returns the new
 * record). Pure. Returns changed=false when absent. */
export function advanceStep(
  record: DirectorLoopRecord,
  stepId: DirectorLoopStepId,
  patch: Partial<Pick<DirectorLoopStep, "status" | "refusal" | "verdict" | "recordedAt">>,
): { record: DirectorLoopRecord; changed: boolean } {
  let changed = false;
  const steps = record.steps.map((s) => {
    if (s.id !== stepId) return s;
    changed = true;
    return { ...s, ...patch };
  });
  if (!changed) return { record, changed: false };
  return { record: { ...record, steps }, changed: true };
}

/** Count steps by status. Pure. */
export function countSteps(record: DirectorLoopRecord): { pending: number; done: number; refused: number; surfaced: number } {
  const out = { pending: 0, done: 0, refused: 0, surfaced: 0 };
  for (const s of record.steps) out[s.status]++;
  return out;
}

/** Parse a merge delivery file's text into the verify step's
 * check. Pure — returns null when the file is not a delivery
 * (unparseable JSON, or no output object). A delivery with
 * verdict "failed" parses fine — the check records the failure,
 * it does not throw. */
export function parseMergeDelivery(text: string): MergeDeliveryCheck | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isPlainObject(parsed)) return null;
  const output = parsed.output;
  if (!isPlainObject(output)) return null;
  if (!isNonEmptyString(output.mergeId)) return null;
  if (output.verdict !== "merged" && output.verdict !== "failed" && output.verdict !== "dry-run") return null;
  const applied: unknown[] = Array.isArray(output.applied) ? output.applied : [];
  const planned: unknown[] = Array.isArray(output.planned) ? output.planned : [];
  const conflicts: unknown[] = Array.isArray(output.conflicts) ? output.conflicts : [];
  const typecheck = isPlainObject(output.typecheck) ? output.typecheck : {};
  const suite = isPlainObject(output.suite) ? output.suite : {};
  const failedSections: string[] = Array.isArray(suite.failedSections)
    ? (suite.failedSections as unknown[]).filter((s): s is string => typeof s === "string")
    : [];
  return {
    mergeId: output.mergeId as string,
    verdict: output.verdict,
    appliedEqualsPlanned:
      applied.length === planned.length &&
      applied.every((a) => planned.includes(a)),
    appliedCount: applied.length,
    plannedCount: planned.length,
    conflictsEmpty: conflicts.length === 0,
    typecheckPassed: typecheck.exitCode === 0,
    suitePassed: suite.allPassed === true,
    sectionsRan: typeof suite.sectionsRan === "number" ? suite.sectionsRan : 0,
    totalOk: typeof suite.totalOk === "number" ? suite.totalOk : 0,
    failedSections,
    baselineUpdated: output.tier1BaselineRecordUpdated === true,
  };
}

/** Verify a handoff's arrival from the chat's turns. Pure —
 * THE report-worker fix. A handoff's arrival is a turn: the
 * turn's seq + timestamp are the evidence. The handoff id is
 * matched as a token in the turn's text (the fleet's
 * convention: the handoff's identifying string — a chain id,
 * a "HHMM" marker, a task id — as the caller passes it). The
 * FIRST turn carrying it governs (earliest seq). A handoff
 * with no turn is "not arrived" — never arrived with an
 * invented timestamp. */
export function verifyHandoffArrival(
  turns: ChatTurn[],
  handoffId: string,
): HandoffArrival {
  const sorted = [...turns].sort((a, b) => a.seq - b.seq);
  for (const t of sorted) {
    if (t.text.includes(handoffId)) {
      return { handoffId, arrived: true, seq: t.seq, timestamp: t.timestamp };
    }
  }
  return { handoffId, arrived: false, seq: null, timestamp: null };
}

/** Extract the judgment facts from a lead report file's text.
 * Pure — heuristic, documented as evidence, never the
 * judgment. `ready` is true when the report's §0 carries
 * READY; `taskIds` are the UUID-shaped strings cited;
 * `originations` are the [R-...] rule heads named. */
export function extractReportFacts(text: string, reportPath: string): ReportFacts {
  const lines = text.split("\n");
  const title = lines[0] ?? "";
  const leadMatch = /implementation|quality|landing|fleet-ops|knowledge|program-management/i.exec(title + "\n" + text.slice(0, 2000));
  const hourMatch = /(?:0\d|1\d|2[0-3]):19/.exec(title) ?? /(?:0\d|1\d|2[0-3]):19/.exec(text.slice(0, 2000));
  const uuidRe = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
  const taskIds: string[] = [];
  for (const m of text.matchAll(uuidRe)) {
    if (!taskIds.includes(m[0])) taskIds.push(m[0]);
  }
  const ruleRe = /\[R-[a-z0-9-]+\]/g;
  const originations: string[] = [];
  for (const m of text.matchAll(ruleRe)) {
    if (!originations.includes(m[0])) originations.push(m[0]);
  }
  return {
    reportPath,
    lead: leadMatch ? leadMatch[0].toLowerCase() : "unknown",
    hour: hourMatch ? hourMatch[0] : "",
    ready: /§0 READY|READY/.test(text.slice(0, 4000)),
    taskIds,
    originations,
  };
}

/** Validate one judgment against the facts extracted from its
 * report file. Pure — returns the errors (empty when valid).
 * The judgment must name the report file + the lead + an
 * allowed verdict + a task id; the task id must be cited in
 * the report (a judgment citing a task id the report never
 * mentions is refused — the task id is the report's evidence). */
export function validateJudgment(judgment: DirectorJudgment, facts: ReportFacts): string[] {
  const errors: string[] = [];
  if (judgment.reportPath !== facts.reportPath) {
    errors.push("judgment reportPath " + judgment.reportPath + " does not match the report file " + facts.reportPath);
  }
  if (facts.lead !== "unknown" && judgment.lead.toLowerCase() !== facts.lead) {
    errors.push("judgment lead " + judgment.lead + " does not match the report's lead " + facts.lead);
  }
  if (judgment.verdict !== "top-grade" && judgment.verdict !== "warning") {
    errors.push("judgment verdict " + JSON.stringify(judgment.verdict) + " is not top-grade or warning");
  }
  if (!isNonEmptyString(judgment.taskId)) errors.push("judgment taskId is required");
  else if (facts.taskIds.length > 0 && !facts.taskIds.includes(judgment.taskId)) {
    errors.push("judgment taskId " + judgment.taskId + " is not cited in the report");
  }
  return errors;
}

/** Build one judgment payload. Pure. */
export function buildJudgmentPayload(args: {
  judgment: DirectorJudgment;
  roundId: string;
}): JudgmentPayload {
  return {
    to: args.judgment.lead,
    lead: args.judgment.lead,
    reportPath: args.judgment.reportPath,
    verdict: args.judgment.verdict,
    taskId: args.judgment.taskId,
    origination: args.judgment.origination,
    roundId: args.roundId,
  };
}

/** Build the landing-report payload. Pure. The four leads the
 * Director relays to in the same turn the landing happens. */
export function buildLandingReportPayload(args: {
  roundId: string;
  mergeCheck: MergeDeliveryCheck;
  closedIssues: string[];
}): LandingReportPayload {
  return {
    to: ["implementation", "quality", "program-management", "landing"],
    roundId: args.roundId,
    mergeId: args.mergeCheck.mergeId,
    verdict: args.mergeCheck.verdict,
    sectionsRan: args.mergeCheck.sectionsRan,
    totalOk: args.mergeCheck.totalOk,
    closedIssues: [...args.closedIssues],
  };
}

/** Build the exec-report payload. Pure. Every handoff arrival
 * in it was verified by verifyHandoffArrival before this call
 * — the payload carries the arrivals, never a claim. */
export function buildExecReportPayload(args: {
  roundId: string;
  hour: string;
  merge: MergeDeliveryCheck | null;
  judgments: JudgmentPayload[];
  surfaced: { lead: string; reportPath: string; reason: string }[];
  handoffs: HandoffArrival[];
  landQueueBytes: number | null;
}): ExecReportPayload {
  return {
    to: "brandon",
    roundId: args.roundId,
    hour: args.hour,
    merge: args.merge,
    judgments: args.judgments,
    surfaced: args.surfaced,
    handoffs: args.handoffs,
    landQueueBytes: args.landQueueBytes,
  };
}

/** Derive the round verdict from the record. Pure. The verdict
 * is "complete" only when all five steps are done; a round
 * with a surfaced report is "complete-with-surfaced" (the
 * surfaced report is named, the round is not held for it). */
export function deriveDirectorLoopVerdict(
  record: DirectorLoopRecord,
  dryRun: boolean,
): DirectorLoopReport["verdict"] {
  const counts = countSteps(record);
  if (dryRun) return "dry-run";
  if (record.verdict === "refused") return "refused";
  if (counts.done === DIRECTOR_LOOP_STEP_DEFS.length) return "complete";
  if (counts.done + counts.surfaced === DIRECTOR_LOOP_STEP_DEFS.length && counts.surfaced > 0) {
    return "complete-with-surfaced";
  }
  return "refused";
}

/** The Linear close command: `linear call-tool --name
 * save_issue` with the issue id + state Done. Pure. */
export function linearCloseScript(args: { linearBin: string; issueId: string }): string {
  return (
    shellQuote(args.linearBin) +
    " call-tool --name save_issue --arguments-json " +
    shellQuote(JSON.stringify({ id: args.issueId, state: "Done" }))
  );
}

/** Parse a `linear call-tool --name save_issue` output: the
 * MCP envelope whose content[0].text is the inner issue JSON
 * (the triage parseLinearIssues shape). Pure — throws loudly
 * on any malformation, and on an inner issue whose id does
 * not match the closed one. Returns the inner issue's state. */
export function parseLinearCloseOutput(text: string, issueId: string): { state: string } {
  let envelope: unknown;
  try {
    envelope = JSON.parse(text);
  } catch (e) {
    throw new Error("director-loop: linear output is not valid JSON: " + (e as Error).message);
  }
  if (!isPlainObject(envelope)) throw new Error("director-loop: linear output is not a JSON object");
  const result = envelope.result;
  if (!isPlainObject(result)) throw new Error("director-loop: linear output has no result object");
  const content = result.content;
  if (!Array.isArray(content) || content.length === 0 || !isPlainObject(content[0])) {
    throw new Error("director-loop: linear output has no content block");
  }
  const innerText = content[0].text;
  if (typeof innerText !== "string" || innerText === "") {
    throw new Error("director-loop: linear output content has no text");
  }
  let inner: unknown;
  try {
    inner = JSON.parse(innerText);
  } catch (e) {
    throw new Error("director-loop: linear issue JSON is not valid JSON: " + (e as Error).message);
  }
  if (!isPlainObject(inner)) throw new Error("director-loop: linear issue JSON is not a JSON object");
  if (inner.id !== issueId) {
    throw new Error("director-loop: linear close returned the wrong issue id " + JSON.stringify(inner.id));
  }
  const state = typeof inner.state === "string" ? inner.state : typeof inner.status === "string" ? inner.status : "";
  if (state === "") throw new Error("director-loop: linear close returned no state for " + issueId);
  return { state };
}

/** Write one text file through chunked base64 traps + rename +
 * read-back (the dispatch pattern). Throws loudly on any failure
 * — a half-written round record must not report success. */
function writeTextFile(tmpPath: string, destPath: string, content: string): void {
  const chunks = splitHandoffChunks(content);
  for (let i = 0; i < chunks.length; i++) {
    const r = exec({ cmd: "/bin/sh", args: ["-c", chunkWriteScript(chunks[i], i, tmpPath)] });
    if (r.exitCode !== 0 || (r.stdout ?? "").trim() !== "CHUNK " + i) {
      throw new Error(
        "director-loop: write chunk " + i + " failed for " + destPath + ": " + JSON.stringify((r.stdout ?? "").slice(0, 200)),
      );
    }
  }
  const fin = exec({ cmd: "/bin/sh", args: ["-c", finalizeWriteScript(tmpPath, destPath, "json")] });
  if (fin.exitCode !== 0) {
    throw new Error("director-loop: write finalize failed for " + destPath + " (rc " + fin.exitCode + ")");
  }
  const summary = parseWriteSummary(fin.stdout ?? "");
  if (summary.path !== destPath) {
    throw new Error("director-loop: write summary names the wrong path: " + JSON.stringify(summary.path));
  }
}

/** Read one file through the READ trap (48KB bound). Returns
 * the content, or null when the file is missing. Throws loudly
 * on any other failure. */
function readTextFile(filePath: string, maxBytes: number): string | null {
  const r = exec({ cmd: "/bin/sh", args: ["-c", readFileScript(filePath, maxBytes)] });
  if (r.exitCode === 2) return null;
  if (r.exitCode !== 0) {
    throw new Error("director-loop: could not read " + filePath + " (exit " + r.exitCode + ": " + (r.stdout ?? "").trim().slice(0, 200) + ")");
  }
  const parsed = parseReadOutput(r.stdout ?? "");
  if (parsed.total > maxBytes) {
    throw new Error("director-loop: " + filePath + " is " + parsed.total + " bytes, over the " + maxBytes + " read bound");
  }
  return parsed.content;
}

/** Byte size of one file (wc -c). Returns null when missing. */
function fileByteSize(filePath: string): number | null {
  const r = exec({ cmd: "/bin/sh", args: ["-c", "wc -c < " + shellQuote(filePath) + " 2>/dev/null || echo MISSING\n"] });
  const out = (r.stdout ?? "").trim();
  if (r.exitCode !== 0 || out === "MISSING") return null;
  const n = Number(out);
  return Number.isInteger(n) ? n : null;
}

function refusedDirectorLoopReport(args: {
  roundId: string;
  hour: string;
  owner: string;
  launchedBy?: string;
  cancelChecked: boolean;
  cancelled: boolean;
  dryRun: boolean;
  recordPath: string;
  reasons: string[];
}): DirectorLoopReport {
  return {
    roundId: args.roundId,
    hour: args.hour,
    verdict: args.cancelled ? "cancelled" : "refused",
    steps: { pending: 0, done: 0, refused: 0, surfaced: 0 },
    mergeCheck: null,
    closedIssues: [],
    judgments: [],
    surfaced: [],
    landingReport: null,
    execReport: null,
    notes: args.reasons,
    dryRun: args.dryRun,
    cancelChecked: args.cancelChecked,
    cancelled: args.cancelled,
    recordPath: args.recordPath,
    owner: args.owner,
    ...(args.launchedBy !== undefined ? { launchedBy: args.launchedBy } : {}),
  };
}

export default function directorLoop(input: DirectorLoopInput): DirectorLoopReport {
  const nowIso = new Date().toISOString();
  const now = isPlainObject(input) && isPlainObject(input.run) && isNonEmptyString(input.run.now)
    ? (input.run.now as string)
    : nowIso;
  const owner = isPlainObject(input) && isNonEmptyString(input.owner) ? (input.owner as string) : "unknown";
  const launchedBy = isPlainObject(input) && isNonEmptyString(input.launchedBy) ? (input.launchedBy as string) : undefined;
  const hour = isPlainObject(input) && isPlainObject(input.run) && isNonEmptyString(input.run.hour)
    ? (input.run.hour as string)
    : "";
  const roundId =
    isPlainObject(input) && isPlainObject(input.run) && isNonEmptyString(input.run.roundId)
      ? (input.run.roundId as string)
      : deriveRoundId(now);
  const recordPath =
    isPlainObject(input) && isPlainObject(input.run) && isNonEmptyString(input.run.recordPath)
      ? (input.run.recordPath as string)
      : "";
  const dryRun = isPlainObject(input) && isPlainObject(input.run) && input.run.dryRun === true;

  if (!isPlainObject(input)) throw new Error("director-loop: input is not an object");
  if (!isPlainObject(input.run)) {
    return refusedDirectorLoopReport({
      roundId, hour, owner, launchedBy,
      cancelChecked: false, cancelled: false, dryRun,
      recordPath,
      reasons: ["run is not an object"],
    });
  }
  const errors = validateDirectorLoopInput(input);
  if (errors.length > 0) {
    return refusedDirectorLoopReport({
      roundId, hour, owner, launchedBy,
      cancelChecked: false, cancelled: false, dryRun,
      recordPath,
      reasons: errors,
    });
  }

  const run = input.run;
  const project = input.project;
  const maxSteps = run.maxSteps ?? DIRECTOR_LOOP_DEFAULT_MAX_STEPS;
  const bun = run.bunPath ?? DIRECTOR_LOOP_BUN_PATH;
  const linearBin = run.linearBin ?? DIRECTOR_LOOP_LINEAR_BIN;
  const notes: string[] = [];
  const resolvedRecordPath = recordPath !== "" ? recordPath : directorLoopRecordPath(project.stateDir, roundId);

  // mkdir the work dirs first (the daily-brief pattern).
  const mkdir = exec({
    cmd: "/bin/sh",
    args: ["-c", "mkdir -p " + shellQuote(project.workDir) + " " + shellQuote(project.workDir + "/tmp") + " " + shellQuote(project.stateDir + "/director-loop") + "\n"],
  });
  if (mkdir.exitCode !== 0) {
    return refusedDirectorLoopReport({
      roundId, hour, owner, launchedBy,
      cancelChecked: false, cancelled: false, dryRun,
      recordPath: resolvedRecordPath,
      reasons: ["could not create workDir " + project.workDir + " (exit " + mkdir.exitCode + ")"],
    });
  }

  // Cancel check-then-act (the triage pattern). A null/absent run
  // is refused, never dereferenced.
  let cancelChecked = false;
  if (run.runId) {
    const cancel = exec({ cmd: "/bin/sh", args: ["-c", cancelCheckScript(project.stateDir, run.runId)] });
    if (cancel.exitCode !== 0) {
      return refusedDirectorLoopReport({
        roundId, hour, owner, launchedBy,
        cancelChecked: true, cancelled: false, dryRun,
        recordPath: resolvedRecordPath,
        reasons: ["cancel check failed for " + run.runId + " (exit " + cancel.exitCode + ")"],
      });
    }
    const runStatus = parseRunStatus(cancel.stdout);
    if (runStatus === "missing") {
      return refusedDirectorLoopReport({
        roundId, hour, owner, launchedBy,
        cancelChecked: true, cancelled: false, dryRun,
        recordPath: resolvedRecordPath,
        reasons: ["run " + run.runId + " not found in " + project.stateDir + "/queue.json"],
      });
    }
    cancelChecked = true;
    if (runStatus === "cancelled") {
      return refusedDirectorLoopReport({
        roundId, hour, owner, launchedBy,
        cancelChecked: true, cancelled: true, dryRun,
        recordPath: resolvedRecordPath,
        reasons: ["run " + run.runId + " is cancelled"],
      });
    }
    if (runStatus !== "running") {
      return refusedDirectorLoopReport({
        roundId, hour, owner, launchedBy,
        cancelChecked: true, cancelled: false, dryRun,
        recordPath: resolvedRecordPath,
        reasons: ["run " + run.runId + " has status " + JSON.stringify(runStatus) + ", not running"],
      });
    }
  }

  // Load the existing record (resume) or build a fresh one.
  let record: DirectorLoopRecord;
  const existing = readTextFile(resolvedRecordPath, DIRECTOR_LOOP_RECORD_READ_MAX_BYTES);
  if (existing !== null) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(existing);
    } catch (e) {
      return refusedDirectorLoopReport({
        roundId, hour, owner, launchedBy,
        cancelChecked, cancelled: false, dryRun,
        recordPath: resolvedRecordPath,
        reasons: ["round record is not valid JSON: " + (e as Error).message],
      });
    }
    const checked = validateDirectorLoopRecord(parsed);
    if (checked.record === null) {
      return refusedDirectorLoopReport({
        roundId, hour, owner, launchedBy,
        cancelChecked, cancelled: false, dryRun,
        recordPath: resolvedRecordPath,
        reasons: checked.errors,
      });
    }
    record = checked.record;
    if (record.roundId !== roundId) {
      return refusedDirectorLoopReport({
        roundId, hour, owner, launchedBy,
        cancelChecked, cancelled: false, dryRun,
        recordPath: resolvedRecordPath,
        reasons: ["round record names " + record.roundId + ", not " + roundId],
      });
    }
  } else {
    record = buildDirectorLoopRecord({ roundId, hour, nowIso: now });
  }

  const deliveryPath = run.deliveryPath ?? null;
  const issuesToClose: string[] = run.issuesToClose ?? [];
  const reportPaths: string[] = run.reportPaths ?? [];
  const judgments: DirectorJudgment[] = run.judgments ?? [];
  const handoffTurns: ChatTurn[] = run.handoffTurns ?? [];
  const claimedHandoffs: string[] = run.claimedHandoffs ?? [];

  // A dry-run plans and writes nothing.
  if (dryRun) {
    return {
      roundId,
      hour,
      verdict: "dry-run",
      steps: countSteps(record),
      mergeCheck: record.mergeCheck,
      closedIssues: record.closedIssues,
      judgments: record.judgments.map((j) => buildJudgmentPayload({ judgment: j, roundId })),
      surfaced: record.surfaced,
      landingReport: null,
      execReport: null,
      notes: ["dry-run: planned " + DIRECTOR_LOOP_STEP_DEFS.length + " steps, wrote nothing"],
      dryRun: true,
      cancelChecked,
      cancelled: false,
      recordPath: resolvedRecordPath,
      owner,
      ...(launchedBy !== undefined ? { launchedBy } : {}),
    };
  }

  let stepsRun = 0;
  const saveRecord = (): void => {
    const updated: DirectorLoopRecord = { ...record, updatedAt: new Date().toISOString() };
    record = updated;
    writeTextFile(resolvedRecordPath + ".tmp", resolvedRecordPath, JSON.stringify(updated, null, 1) + "\n");
  };

  // Step 1 — verify: read the merge report from the file.
  let step = firstUnrecordedStep(record);
  if (step !== undefined && step.id === "verify" && stepsRun < maxSteps) {
    stepsRun++;
    if (deliveryPath === null) {
      const adv = advanceStep(record, "verify", {
        status: "done",
        verdict: { merge: null },
        recordedAt: now,
      });
      record = adv.record;
      notes.push("verify: no merge landed this round (no delivery file)");
    } else {
      const text = readTextFile(deliveryPath, DIRECTOR_LOOP_REPORT_READ_MAX_BYTES);
      if (text === null) {
        const adv = advanceStep(record, "verify", {
          status: "refused",
          refusal: "delivery file is missing: " + deliveryPath,
          recordedAt: now,
        });
        record = adv.record;
        record.verdict = "refused";
        saveRecord();
        return refusedDirectorLoopReport({
          roundId, hour, owner, launchedBy,
          cancelChecked, cancelled: false, dryRun,
          recordPath: resolvedRecordPath,
          reasons: ["delivery file is missing: " + deliveryPath],
        });
      }
      const check = parseMergeDelivery(text);
      if (check === null) {
        const adv = advanceStep(record, "verify", {
          status: "refused",
          refusal: "delivery file is not a merge delivery: " + deliveryPath,
          recordedAt: now,
        });
        record = adv.record;
        record.verdict = "refused";
        saveRecord();
        return refusedDirectorLoopReport({
          roundId, hour, owner, launchedBy,
          cancelChecked, cancelled: false, dryRun,
          recordPath: resolvedRecordPath,
          reasons: ["delivery file is not a merge delivery: " + deliveryPath],
        });
      }
      record.mergeId = check.mergeId;
      record.mergeCheck = check;
      const adv = advanceStep(record, "verify", {
        status: "done",
        verdict: { mergeId: check.mergeId, verdict: check.verdict, sectionsRan: check.sectionsRan, totalOk: check.totalOk },
        recordedAt: now,
      });
      record = adv.record;
      notes.push("verify: " + check.mergeId + " verdict " + check.verdict + " (" + check.sectionsRan + " sections, " + check.totalOk + " OK)");
    }
    saveRecord();
  }

  // Step 2 — close: close the issues in Linear (or file-first).
  step = firstUnrecordedStep(record);
  if (step !== undefined && step.id === "close" && stepsRun < maxSteps) {
    stepsRun++;
    const closed: { issueId: string; closedVia: "linear" | "file-first"; at: string }[] = [...record.closedIssues];
    for (const issueId of issuesToClose) {
      if (closed.some((c) => c.issueId === issueId)) continue;
      const cmd = linearCloseScript({ linearBin, issueId });
      const r = exec({ cmd: "/bin/sh", args: ["-c", cmd + "\n"] });
      if (r.exitCode === 0) {
        try {
          const parsed = parseLinearCloseOutput(r.stdout ?? "", issueId);
          closed.push({ issueId, closedVia: "linear", at: now });
          notes.push("close: " + issueId + " closed in Linear (state " + parsed.state + ")");
        } catch (e) {
          closed.push({ issueId, closedVia: "file-first", at: now });
          notes.push("close: " + issueId + " Linear output unparseable (" + (e as Error).message + ") — recorded file-first");
        }
      } else {
        closed.push({ issueId, closedVia: "file-first", at: now });
        notes.push("close: " + issueId + " Linear call failed (exit " + r.exitCode + ") — recorded file-first, never dropped");
      }
    }
    record.closedIssues = closed;
    const adv = advanceStep(record, "close", {
      status: "done",
      verdict: { closed: closed.length, linear: closed.filter((c) => c.closedVia === "linear").length, fileFirst: closed.filter((c) => c.closedVia === "file-first").length },
      recordedAt: now,
    });
    record = adv.record;
    saveRecord();
  }

  // Step 3 — read-judge: read each report, verify the judgment.
  step = firstUnrecordedStep(record);
  if (step !== undefined && step.id === "read-judge" && stepsRun < maxSteps) {
    stepsRun++;
    const recorded: { lead: string; reportPath: string; verdict: "top-grade" | "warning"; taskId: string; origination: string | null }[] = [...record.judgments];
    const surfaced: { lead: string; reportPath: string; reason: string }[] = [...record.surfaced];
    let refusedReason: string | null = null;
    for (const reportPath of reportPaths) {
      if (recorded.some((j) => j.reportPath === reportPath) || surfaced.some((s) => s.reportPath === reportPath)) continue;
      const text = readTextFile(reportPath, DIRECTOR_LOOP_REPORT_READ_MAX_BYTES);
      if (text === null) {
        refusedReason = "report file is missing: " + reportPath;
        break;
      }
      const facts = extractReportFacts(text, reportPath);
      const judgment = judgments.find((j) => j.reportPath === reportPath);
      if (judgment === undefined) {
        surfaced.push({ lead: facts.lead, reportPath, reason: "no judgment carried in the input — surfaced, never judged by the workflow" });
        notes.push("read-judge: " + reportPath + " surfaced (no judgment in the input)");
        continue;
      }
      const errs = validateJudgment(judgment, facts);
      if (errs.length > 0) {
        refusedReason = "judgment for " + reportPath + " refused: " + errs.join("; ");
        break;
      }
      recorded.push({
        lead: judgment.lead,
        reportPath: judgment.reportPath,
        verdict: judgment.verdict,
        taskId: judgment.taskId,
        origination: judgment.origination,
      });
      notes.push("read-judge: " + judgment.lead + " judged " + judgment.verdict + " (task " + judgment.taskId + ")");
    }
    if (refusedReason !== null) {
      const adv = advanceStep(record, "read-judge", {
        status: "refused",
        refusal: refusedReason,
        recordedAt: now,
      });
      record = adv.record;
      record.verdict = "refused";
      saveRecord();
      return refusedDirectorLoopReport({
        roundId, hour, owner, launchedBy,
        cancelChecked, cancelled: false, dryRun,
        recordPath: resolvedRecordPath,
        reasons: [refusedReason],
      });
    }
    record.judgments = recorded;
    record.surfaced = surfaced;
    const adv = advanceStep(record, "read-judge", {
      status: surfaced.length > 0 ? "surfaced" : "done",
      verdict: { judged: recorded.length, surfaced: surfaced.length },
      recordedAt: now,
    });
    record = adv.record;
    saveRecord();
  }

  // Step 4 — relay: build the landing-report + judgment payloads.
  step = firstUnrecordedStep(record);
  if (step !== undefined && step.id === "relay" && stepsRun < maxSteps) {
    stepsRun++;
    const adv = advanceStep(record, "relay", {
      status: "done",
      verdict: { judgments: record.judgments.length, landingReport: record.mergeCheck !== null && record.mergeCheck.verdict === "merged" },
      recordedAt: now,
    });
    record = adv.record;
    saveRecord();
  }

  // Step 5 — exec-report: build the payload from the verified state.
  step = firstUnrecordedStep(record);
  if (step !== undefined && step.id === "exec-report" && stepsRun < maxSteps) {
    stepsRun++;
    const handoffs: HandoffArrival[] = claimedHandoffs.map((id) => verifyHandoffArrival(handoffTurns, id));
    const landQueueBytes = run.landQueuePath !== undefined ? fileByteSize(run.landQueuePath) : null;
    const adv = advanceStep(record, "exec-report", {
      status: "done",
      verdict: { handoffs: handoffs.length, arrived: handoffs.filter((h) => h.arrived).length },
      recordedAt: now,
    });
    record = adv.record;
    saveRecord();
    const judgmentPayloads = record.judgments.map((j) => buildJudgmentPayload({ judgment: j, roundId }));
    const landingReport =
      record.mergeCheck !== null && record.mergeCheck.verdict === "merged"
        ? buildLandingReportPayload({
            roundId,
            mergeCheck: record.mergeCheck,
            closedIssues: record.closedIssues.map((c) => c.issueId),
          })
        : null;
    const execReport = buildExecReportPayload({
      roundId,
      hour,
      merge: record.mergeCheck,
      judgments: judgmentPayloads,
      surfaced: record.surfaced,
      handoffs,
      landQueueBytes,
    });
    const verdict = deriveDirectorLoopVerdict(record, false);
    record.verdict = verdict === "complete" || verdict === "complete-with-surfaced" ? verdict : record.verdict;
    saveRecord();
    return {
      roundId,
      hour,
      verdict,
      steps: countSteps(record),
      mergeCheck: record.mergeCheck,
      closedIssues: record.closedIssues,
      judgments: judgmentPayloads,
      surfaced: record.surfaced,
      landingReport,
      execReport,
      notes,
      dryRun: false,
      cancelChecked,
      cancelled: false,
      recordPath: resolvedRecordPath,
      owner,
      ...(launchedBy !== undefined ? { launchedBy } : {}),
    };
  }

  // The round did not finish the exec-report step in this run.
  // If the record is already complete (a re-run over a done
  // record — the X1b resume), rebuild the payloads from the
  // record + the current input's handoff data and return the
  // completed verdict. Otherwise the round is refused: it
  // reports no landing and no exec report.
  const counts = countSteps(record);
  const verdict = deriveDirectorLoopVerdict(record, false);
  if (verdict === "complete" || verdict === "complete-with-surfaced") {
    const judgmentPayloads = record.judgments.map((j) => buildJudgmentPayload({ judgment: j, roundId }));
    const landingReport =
      record.mergeCheck !== null && record.mergeCheck.verdict === "merged"
        ? buildLandingReportPayload({
            roundId,
            mergeCheck: record.mergeCheck,
            closedIssues: record.closedIssues.map((c) => c.issueId),
          })
        : null;
    const handoffs = claimedHandoffs.map((id) => verifyHandoffArrival(handoffTurns, id));
    const landQueueBytes = run.landQueuePath !== undefined ? fileByteSize(run.landQueuePath) : null;
    const execReport = buildExecReportPayload({
      roundId,
      hour,
      merge: record.mergeCheck,
      judgments: judgmentPayloads,
      surfaced: record.surfaced,
      handoffs,
      landQueueBytes,
    });
    return {
      roundId,
      hour,
      verdict,
      steps: counts,
      mergeCheck: record.mergeCheck,
      closedIssues: record.closedIssues,
      judgments: judgmentPayloads,
      surfaced: record.surfaced,
      landingReport,
      execReport,
      notes: [...notes, "round already complete (re-run over a done record)"],
      dryRun: false,
      cancelChecked,
      cancelled: false,
      recordPath: resolvedRecordPath,
      owner,
      ...(launchedBy !== undefined ? { launchedBy } : {}),
    };
  }
  return {
    roundId,
    hour,
    verdict: "refused",
    steps: counts,
    mergeCheck: record.mergeCheck,
    closedIssues: record.closedIssues,
    judgments: record.judgments.map((j) => buildJudgmentPayload({ judgment: j, roundId })),
    surfaced: record.surfaced,
    landingReport: null,
    execReport: null,
    notes: [...notes, "round did not reach the exec-report step (maxSteps " + maxSteps + " or an earlier refusal)"],
    dryRun: false,
    cancelChecked,
    cancelled: false,
    recordPath: resolvedRecordPath,
    owner,
    ...(launchedBy !== undefined ? { launchedBy } : {}),
  };
}
