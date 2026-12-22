// main-breakage — the main-breakage incident-response workflow.
//
// A worker discovers main is broken from a prior change that got
// through without passing the tests. This workflow is the answer to
// "how does the machine handle a broken main" — the Director's
// answer is this workflow's name, not a process narrated in prose
// (Brandon, Nov 22, 2026: "The answer is the workflow, not the
// prose"). Filing: BACKLOG.md heading 979 ("Unfiled: main-breakage
// incident-response workflow — a broken main is handled by prose,
// not a workflow (High)"). Parent BRA-216. The incident-response
// milestone's umbrella (batch 1, item 2); it runs on the
// role-targeted-traps mechanism (item 1).
//
// The nine stages (the filing's sequence, carried verbatim):
//   1. freeze     — Landing: freeze the land queue (no further
//                     landings while main is red).
//   2. confirm    — Quality: reproduce the breakage (a worker's
//                     claim is not a fact).
//   3. bisect     — Landing: which landed change broke main, and
//                     which gate let it through.
//   4. fix        — Implementation: revert by default; fix forward
//                     only if the change is load-bearing and small.
//   5. verify     — Quality: independently, on a fresh tier-1.
//   6. land       — Landing: authorize and drive the merge.
//   7. measure    — Fleet Ops: time-to-green, recorded not estimated.
//   8. postmortem — Knowledge, after main is green: which gate
//                     failed; the follow-ups are filed, not noted.
//   9. report     — Director: the Exec hears the same turn the
//                     breakage is confirmed.
//
// The workflow orchestrates the stages by dispatching jobs to the
// responsible leads' workflows and tracking the incident state; it
// does not do the bisect, the fix, or the verification itself. Each
// dispatch stage enqueues a slot-targeted trap to the responsible
// lead's handler slot (the role-targeted-traps mechanism — the trap
// names a slot, the runtime resolves it in two hops, slot → role
// → session). The umbrella is a Director-launched workflow, so it
// enqueues with slotCaller "director-launched" (Option A, Director
// Nov 22 — only the coordinator and Director-launched workflows
// may enqueue slot-targeted traps). The trap script carries a
// --slot-caller flag for this (default "coordinator", preserving
// the coordinator's behavior).
//
// Header decisions (settled by the builder, before any stage):
// - Incident-id shape: input-carried `incidentId`, else derived
//   `main-breakage-<YYYY-MM-DD>-<HHMMSS>` from run.now (or now).
// - Record schema: MainBreakageRecord below (the nine stages +
//   the incident-level fields). A stage that runs without its
//   required prior stage refuses loudly, never proceeds on a
//   missing record.
// - Resume rule: a re-run with an open incident resumes at the
//   first unrecorded stage (the first stage not "done"); it never
//   restarts the sequence, never re-freezes, never re-confirms.
// - Freeze timing: FREEZE FIRST at declaration (the safe default,
//   the filing's sequence). A real breakage must not be compounded
//   while Quality reproduces it. If Quality cannot reproduce the
//   report (a false report), the freeze is LIFTED and the incident
//   is refused with the reason named.
// - Freeze representation: a marker file
//   `<stateDir>/land-queue-frozen.json` ({incidentId, frozenAt,
//   frozenBy}) + `frozen: true` in the incident record. The marker
//   is the visible signal the land-queue drive and the merge guard
//   read; the record is the durable state. Only this workflow
//   writes or removes the marker (on close, or on refusal with
//   the unfreeze).
// - Merge guard: `mergeGuardScript` (refuses naming the open
//   incident), wired into merge.ts Dec 22 slice 1 (freezeStateDir
//   probe; matching-incident fix merge exempt).
// - Drill harness: the test stages a broken main in a scratch
//   copy (a deliberately failing change in a scratch state dir,
//   never live) and drives the workflow end to end against a
//   scratch server. If a real breakage happens before the drill,
//   the drill IS the real incident.
//
// The workflow sends no messages. It returns the delivery
// payloads; the launcher sends them: the Exec-report payload at
// confirmation (stage 2's output — the launcher sends it the same
// turn the breakage is confirmed, not at the end of the run) and
// the landing-report payload at landing (stage 6's output — the
// Director, Quality, the PM, and Landing, in the same turn).
// The verdict is not "recovered" until the post-mortem's
// follow-ups are filed.
//
// Known v0 limits, carried verbatim in every report:
// - The four sub-workflows (declaration/freeze, confirmation,
//   bisect, revert — batch 1, items 3–6) do not exist yet. Until
//   they land, the umbrella dispatches each stage as a trap whose
//   spec names the stage's job for the responsible lead; when a
//   sub-workflow lands, the stage's spec names it. No stage
//   re-implements a bisect, a verify, or a merge.
// - The merge guard is wired into merge.ts (Dec 22 slice 1):
//   inputs carrying freezeStateDir refuse while the marker is
//   open, except the matching incident's fix merge. A submit
//   that omits freezeStateDir is not probed — the builder carries
//   it from config; omitting it in config is the residual hole.
// - One incident record per run (one recordPath); a fleet with
//   several open incidents runs one umbrella run per record.

import { exec } from "../../src/agentts";
import { shellQuote, cancelCheckScript, parseRunStatus } from "./triage";
import {
  readFileScript,
  parseReadOutput,
  chunkWriteScript,
  finalizeWriteScript,
} from "./daily-brief";
import { splitHandoffChunks, parseWriteSummary } from "./dispatch";
import { coordinatorTrapScript, parseTrapSummary } from "./coordinator";
import { SLOT_TRAP_DEFAULT_PRIORITY } from "../../src/slot-resolution";

type JsonObject = Record<string, unknown>;

function isPlainObject(v: unknown): v is JsonObject {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === "string" && v.length > 0;
}

/** The bun binary (tests override with run.bunPath). */
export const MAIN_BREAKAGE_BUN_PATH = "/opt/hatch-image/bin/bun";

/** The incident-record read bound (the land-queue bound). */
export const MAIN_BREAKAGE_RECORD_READ_MAX_BYTES = 48 * 1024;

/** The default stage cap per drive run. */
export const MAIN_BREAKAGE_DEFAULT_MAX_STEPS = 10;

/** The freeze marker filename (in the state dir). */
export const MAIN_BREAKAGE_FREEZE_MARKER = "land-queue-frozen.json";

/** One incident stage's state. `pending` → `trapped` (jobId set)
 * → `done` (verdict recorded); any server refusal, job failure,
 * or guardrail violation moves it to `refused` with the reason
 * named. Pure stages (measure, report) go `pending` → `done`
 * with no trap. */
export type MainBreakageStageStatus = "pending" | "trapped" | "done" | "refused";

export type MainBreakageStageId =
  | "freeze"
  | "confirm"
  | "bisect"
  | "fix"
  | "verify"
  | "land"
  | "measure"
  | "postmortem"
  | "report";

export interface MainBreakageStage {
  id: MainBreakageStageId;
  slot: string;
  spec: string;
  status: MainBreakageStageStatus;
  jobId?: string | null;
  refusal?: string | null;
  verdict?: JsonObject | null;
  recordedAt?: string | null;
  /** Dispatch count for this stage. A trapId names one trap
   * execution, so a second attempt (e.g. the fix after a failed
   * verification) enqueues under a new trapId — reusing the
   * stage's trapId would dedupe onto the terminal first job and
   * the trap script would refuse (the deduped response carries
   * no targetSession). The count survives a reset to pending. */
  attempts?: number;
}

/** The incident record — the durable cross-shift state. A later
 * run seeds from the record and never restarts the sequence. */
export interface MainBreakageRecord {
  incidentId: string;
  declaredBy: string;
  discovery: { foundBy: string; whatFailed: string; evidence: string };
  /** Every declaration recorded against this incident — the first
   * is the declaring one; a second declaration while this incident
   * is open appends here (H2c), it never opens a second incident
   * and never re-freezes. */
  declarations: { declaredBy: string; discovery: { foundBy: string; whatFailed: string; evidence: string }; at: string }[];
  stages: MainBreakageStage[];
  frozen: boolean;
  frozenAt?: string | null;
  frozenQueueState?: JsonObject | null;
  confirmed?: boolean | null;
  confirmedAt?: string | null;
  confirmEvidence?: JsonObject | null;
  bisectedChange?: JsonObject | null;
  fixDecision?: JsonObject | null;
  verifyVerdict?: JsonObject | null;
  landing?: JsonObject | null;
  timeToGreenMs?: number | null;
  postmortem?: JsonObject | null;
  execReportSent?: boolean;
  verdict: "open" | "recovered" | "green-postmortem-pending" | "refused";
  createdAt: string;
  updatedAt: string;
}

export interface MainBreakageProject {
  repo: string;
  stateDir: string;
  workDir: string;
}

export interface MainBreakageRun {
  incidentId?: string;
  recordPath?: string;
  serverUrl: string;
  slotBindings?: Record<string, string>;
  dryRun?: boolean;
  maxSteps?: number;
  runId?: string;
  bunPath?: string;
  now?: string;
  declaredBy: string;
  discovery: { foundBy: string; whatFailed: string; evidence: string };
  restartedBy?: string;
}

export interface MainBreakageInput {
  project: MainBreakageProject;
  run: MainBreakageRun;
  owner: string;
  launchedBy?: string;
}

export interface Discovery {
  foundBy: string;
  whatFailed: string;
  evidence: string;
}
export interface BisectSummary {
  change: string;
  gate: string;
}
export interface LandingSummary {
  mergeId: string;
  landedAt: string;
}
export interface ExecReportPayload {
  to: string;
  incidentId: string;
  breakage: Discovery;
  frozen: boolean;
  frozenAt: string | null;
  bisectedChange: BisectSummary | null;
  timeToGreenMs: number | null;
  landing: LandingSummary | null;
}
export interface LandingReportPayload {
  to: string[];
  incidentId: string;
  landing: LandingSummary;
  timeToGreenMs: number | null;
}
export interface MainBreakageReport {
  incidentId: string;
  verdict: "recovered" | "green-postmortem-pending" | "in-progress" | "refused" | "dry-run" | "cancelled";
  stages: { pending: number; trapped: number; done: number; refused: number };
  enqueued: string[];
  refusals: { stageId: string; reason: string }[];
  notes: string[];
  execReport: ExecReportPayload | null;
  landingReport: LandingReportPayload | null;
  timeToGreenMs: number | null;
  frozen: boolean;
  dryRun: boolean;
  cancelChecked: boolean;
  cancelled: boolean;
  recordPath: string;
  owner: string;
  launchedBy?: string;
}

/** The nine stages in order, with the responsible lead's handler
 * slot and the stage's job spec. Pure stages (measure, report)
 * carry an empty slot — they compute, they never enqueue. */
export const MAIN_BREAKAGE_STAGE_DEFS: { id: MainBreakageStageId; slot: string; spec: string }[] = [
  { id: "freeze", slot: "landing-handler", spec: "main-breakage: freeze the land queue for this incident (no further landings while main is red); ack with the queue state" },
  { id: "confirm", slot: "quality-handler", spec: "main-breakage: reproduce the reported main breakage and verdict it (confirmed with the reproduction evidence, or not-reproduced with the reason)" },
  { id: "bisect", slot: "landing-handler", spec: "main-breakage: bisect to the offending change from the merge reports (the change + the gate that let it through)" },
  { id: "fix", slot: "implementation-handler", spec: "main-breakage: fix — revert by default; fix forward only if the change is load-bearing and the fix is small; record the decision + reason" },
  { id: "verify", slot: "quality-handler", spec: "main-breakage: verify the fix independently on a fresh tier-1, with the regression test in the acceptance leg; verdict PASS or FAIL" },
  { id: "land", slot: "landing-handler", spec: "main-breakage: land the fix through the normal chain (Landing authorizes and drives the merge); requires the Quality PASS in the incident record" },
  { id: "measure", slot: "", spec: "main-breakage: measure time-to-green (confirmed breakage to green landing), recorded not estimated" },
  { id: "postmortem", slot: "knowledge-handler", spec: "main-breakage: post-mortem — which gate failed, and file the follow-ups (to BACKLOG.md while the Linear limit holds); the incident is not recovered until they are filed" },
  { id: "report", slot: "", spec: "main-breakage: return the Exec-report payload (at confirmation) and the landing-report payload (at landing)" },
];

/** Derive the incident id when the input does not carry one.
 * Pure. `main-breakage-<YYYY-MM-DD>-<HHMMSS>` from run.now. */
export function deriveIncidentId(nowIso: string): string {
  const d = new Date(nowIso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    "main-breakage-" +
    d.getUTCFullYear() +
    "-" +
    pad(d.getUTCMonth() + 1) +
    "-" +
    pad(d.getUTCDate()) +
    "-" +
    pad(d.getUTCHours()) +
    pad(d.getUTCMinutes()) +
    pad(d.getUTCSeconds())
  );
}

/** The incident record path for an incident id. Pure. */
export function incidentRecordPath(stateDir: string, incidentId: string): string {
  return stateDir + "/incidents/" + incidentId + ".json";
}

/** The freeze marker path. Pure. */
export function freezeMarkerPath(stateDir: string): string {
  return stateDir + "/" + MAIN_BREAKAGE_FREEZE_MARKER;
}

/** Build a fresh incident record from a declaration. Pure. */
export function buildMainBreakageRecord(args: {
  incidentId: string;
  declaredBy: string;
  discovery: { foundBy: string; whatFailed: string; evidence: string };
  nowIso: string;
}): MainBreakageRecord {
  return {
    incidentId: args.incidentId,
    declaredBy: args.declaredBy,
    discovery: { ...args.discovery },
    declarations: [{ declaredBy: args.declaredBy, discovery: { ...args.discovery }, at: args.nowIso }],
    stages: MAIN_BREAKAGE_STAGE_DEFS.map((d) => ({
      id: d.id,
      slot: d.slot,
      spec: d.spec,
      status: "pending" as const,
      jobId: null,
      refusal: null,
      verdict: null,
      recordedAt: null,
    })),
    frozen: false,
    frozenAt: null,
    frozenQueueState: null,
    confirmed: null,
    confirmedAt: null,
    confirmEvidence: null,
    bisectedChange: null,
    fixDecision: null,
    verifyVerdict: null,
    landing: null,
    timeToGreenMs: null,
    postmortem: null,
    execReportSent: false,
    verdict: "open",
    createdAt: args.nowIso,
    updatedAt: args.nowIso,
  };
}

/** Validate the umbrella input. Pure — returns the errors
 * (empty when valid). Every error names the field. */
export function validateMainBreakageInput(input: unknown): string[] {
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
    if (!isNonEmptyString(input.run.serverUrl)) errors.push("run.serverUrl is required");
    if (!isNonEmptyString(input.run.declaredBy)) errors.push("run.declaredBy is required");
    if (!isPlainObject(input.run.discovery)) errors.push("run.discovery is not an object");
    else {
      if (!isNonEmptyString(input.run.discovery.foundBy)) errors.push("run.discovery.foundBy is required");
      if (!isNonEmptyString(input.run.discovery.whatFailed)) errors.push("run.discovery.whatFailed is required");
      if (!isNonEmptyString(input.run.discovery.evidence)) errors.push("run.discovery.evidence is required");
    }
    if (input.run.incidentId !== undefined && !isNonEmptyString(input.run.incidentId)) {
      errors.push("run.incidentId must be a non-empty string when present");
    }
    if (input.run.recordPath !== undefined && !isNonEmptyString(input.run.recordPath)) {
      errors.push("run.recordPath must be a non-empty string when present");
    }
    if (input.run.maxSteps !== undefined && (!Number.isInteger(input.run.maxSteps) || (input.run.maxSteps as number) < 1)) {
      errors.push("run.maxSteps must be a positive integer when present");
    }
  }
  if (!isNonEmptyString(input.owner)) errors.push("owner is required");
  return errors;
}

/** Validate an incident record. Pure — returns the record or
 * null + the errors. Every error names the field. */
export function validateMainBreakageRecord(value: unknown): { record: MainBreakageRecord | null; errors: string[] } {
  const errors: string[] = [];
  if (!isPlainObject(value)) return { record: null, errors: ["incident record is not an object"] };
  if (!isNonEmptyString(value.incidentId)) errors.push("incidentId is required");
  if (!isNonEmptyString(value.declaredBy)) errors.push("declaredBy is required");
  if (!isPlainObject(value.discovery)) errors.push("discovery is not an object");
  if (value.declarations !== undefined && !Array.isArray(value.declarations)) errors.push("declarations is not an array");
  if (!Array.isArray(value.stages)) errors.push("stages is not an array");
  else {
    const ids = new Set<string>();
    for (const s of value.stages as unknown[]) {
      if (!isPlainObject(s)) { errors.push("a stage is not an object"); continue; }
      if (!isNonEmptyString(s.id)) { errors.push("a stage has no id"); continue; }
      ids.add(s.id as string);
      if (s.status !== "pending" && s.status !== "trapped" && s.status !== "done" && s.status !== "refused") {
        errors.push("stage " + s.id + " has an unknown status " + JSON.stringify(s.status));
      }
    }
    for (const d of MAIN_BREAKAGE_STAGE_DEFS) {
      if (!ids.has(d.id)) errors.push("stage " + d.id + " is missing from the record");
    }
  }
  if (typeof value.frozen !== "boolean") errors.push("frozen is not a boolean");
  if (!isNonEmptyString(value.createdAt)) errors.push("createdAt is required");
  if (!isNonEmptyString(value.updatedAt)) errors.push("updatedAt is required");
  if (errors.length > 0) return { record: null, errors };
  const rec = value as unknown as MainBreakageRecord;
  // Older records predate `declarations` — default it from the
  // primary declaration so the resume never loses the first one.
  if (!Array.isArray(rec.declarations)) {
    rec.declarations = [{ declaredBy: rec.declaredBy, discovery: { ...rec.discovery }, at: rec.createdAt }];
  }
  return { record: rec, errors: [] };
}

/** Find a stage by id. Pure. */
export function stageById(record: MainBreakageRecord, stageId: MainBreakageStageId): MainBreakageStage | undefined {
  return record.stages.find((s) => s.id === stageId);
}

/** The first stage not "done" (the resume point). Pure. */
export function firstUnrecordedStage(record: MainBreakageRecord): MainBreakageStage | undefined {
  return record.stages.find((s) => s.status !== "done");
}

/** Advance one stage's state (immutable — returns the new record).
 * Pure. Returns changed=false when the stage is absent. */
export function advanceStage(
  record: MainBreakageRecord,
  stageId: MainBreakageStageId,
  patch: Partial<Pick<MainBreakageStage, "status" | "jobId" | "refusal" | "verdict" | "recordedAt" | "attempts">>,
): { record: MainBreakageRecord; changed: boolean } {
  let changed = false;
  const stages = record.stages.map((s) => {
    if (s.id !== stageId) return s;
    changed = true;
    return { ...s, ...patch };
  });
  if (!changed) return { record, changed: false };
  return { record: { ...record, stages }, changed: true };
}

/** Derive the incident verdict from the record. Pure. The verdict
 * is `recovered` only when all nine stages are done AND the
 * postmortem's follow-ups are filed; with every stage done but no
 * follow-ups filed, main is green and the postmortem is pending,
 * so the verdict is `green-postmortem-pending`. */
export function deriveMainBreakageVerdict(
  record: MainBreakageRecord,
  dryRun: boolean,
): MainBreakageReport["verdict"] {
  const counts = countStages(record);
  if (dryRun) return "dry-run";
  if (record.verdict === "refused") return "refused";
  if (counts.done === MAIN_BREAKAGE_STAGE_DEFS.length) {
    const pm = record.postmortem as JsonObject | null;
    const filed =
      pm !== null &&
      Array.isArray(pm.followupsFiled) &&
      (pm.followupsFiled as unknown[]).length > 0;
    return filed ? "recovered" : "green-postmortem-pending";
  }
  return "in-progress";
}

/** Count the stages by status. Pure. */
export function countStages(record: MainBreakageRecord): { pending: number; trapped: number; done: number; refused: number } {
  const counts = { pending: 0, trapped: 0, done: 0, refused: 0 };
  for (const s of record.stages) counts[s.status] += 1;
  return counts;
}

/** Compute time-to-green in ms from the record (confirmedAt →
 * the landing's landedAt). Pure — null when either is absent. */
export function computeTimeToGreen(record: MainBreakageRecord): number | null {
  if (!record.confirmedAt) return null;
  const landing = record.landing as JsonObject | null;
  const landedAt = landing && typeof landing.landedAt === "string" ? (landing.landedAt as string) : null;
  if (!landedAt) return null;
  const ms = Date.parse(landedAt) - Date.parse(record.confirmedAt);
  return Number.isFinite(ms) && ms >= 0 ? ms : null;
}

/** Build the Exec-report delivery payload. Pure. The payload is
 * returned at confirmation (the launcher sends it the same turn
 * the breakage is confirmed) and updated as the bisect and the
 * landing follow. It carries the breakage, the frozen queue, the
 * bisected change (when known), and the time-to-green (when it
 * lands). */
export function buildExecReport(record: MainBreakageRecord): ExecReportPayload | null {
  if (record.confirmed !== true) return null;
  return {
    to: "exec",
    incidentId: record.incidentId,
    breakage: { ...record.discovery },
    frozen: record.frozen,
    frozenAt: record.frozenAt ?? null,
    bisectedChange: (record.bisectedChange as unknown as BisectSummary | null) ?? null,
    timeToGreenMs: record.timeToGreenMs ?? null,
    landing: (record.landing as unknown as LandingSummary | null) ?? null,
  };
}

/** Build the landing-report delivery payload. Pure. The four
 * recipients (the standing landing-report routing): the Director,
 * Quality, the PM, and Landing, in the same turn. */
export function buildLandingReport(record: MainBreakageRecord): LandingReportPayload | null {
  if (!record.landing) return null;
  return {
    to: ["director", "quality", "program-management", "landing"],
    incidentId: record.incidentId,
    landing: { ...(record.landing as unknown as LandingSummary) },
    timeToGreenMs: record.timeToGreenMs ?? null,
  };
}

/** The merge guard script: refuses loudly naming the open
 * incident when the freeze marker is present, else prints OK.
 * Pure (a shell script string). merge.ts probes the same marker
 * in-workflow (freezeMarkerProbeScript); this script remains the
 * standalone pre-submit check for drivers. */
export function mergeGuardScript(stateDir: string): string {
  const marker = freezeMarkerPath(stateDir);
  return (
    "python3 - " +
    shellQuote(marker) +
    " <<'MAIN_BREAKAGE_GUARD_PY'\n" +
    "import json, sys\n" +
    "try:\n" +
    "    m = json.load(open(sys.argv[1]))\n" +
    "except FileNotFoundError:\n" +
    "    print('OK')\n" +
    "    raise SystemExit(0)\n" +
    "except ValueError as e:\n" +
    "    print('REFUSED corrupt freeze marker ' + sys.argv[1] + ': ' + str(e)[:150])\n" +
    "    raise SystemExit(1)\n" +
    "print('REFUSED main is frozen for open incident ' + str(m.get('incidentId', '?')) + ' (frozenAt ' + str(m.get('frozenAt', '?')) + ')')\n" +
    "raise SystemExit(1)\n" +
    "MAIN_BREAKAGE_GUARD_PY"
  );
}

/** Parse the merge guard's output. Pure. */
export function parseMergeGuardOutput(text: string): { ok: true } | { ok: false; reason: string } {
  const line = (text ?? "").trim().split("\n").filter((l) => l.trim() !== "").pop() ?? "";
  if (line === "OK") return { ok: true };
  if (line.startsWith("REFUSED ")) return { ok: false, reason: line.slice("REFUSED ".length) };
  return { ok: false, reason: "merge guard printed unparseable output: " + JSON.stringify(line.slice(0, 200)) };
}

/** Write one text file through chunked base64 traps + rename +
 * read-back (the dispatch pattern). Throws loudly on any failure
 * — a half-written incident record must not report success. */
function writeTextFile(tmpPath: string, destPath: string, content: string): void {
  const chunks = splitHandoffChunks(content);
  for (let i = 0; i < chunks.length; i++) {
    const r = exec({ cmd: "/bin/sh", args: ["-c", chunkWriteScript(chunks[i], i, tmpPath)] });
    if (r.exitCode !== 0 || (r.stdout ?? "").trim() !== "CHUNK " + i) {
      throw new Error(
        "main-breakage: write chunk " + i + " failed for " + destPath + ": " + JSON.stringify((r.stdout ?? "").slice(0, 200)),
      );
    }
  }
  const fin = exec({ cmd: "/bin/sh", args: ["-c", finalizeWriteScript(tmpPath, destPath, "json")] });
  if (fin.exitCode !== 0) {
    throw new Error("main-breakage: write finalize failed for " + destPath + " (rc " + fin.exitCode + ")");
  }
  const summary = parseWriteSummary(fin.stdout ?? "");
  if (summary.path !== destPath) {
    throw new Error("main-breakage: write summary names the wrong path: " + JSON.stringify(summary.path));
  }
}

/** Remove one file (rm -f). Throws loudly on failure. */
function removeFile(filePath: string): void {
  const r = exec({ cmd: "/bin/sh", args: ["-c", "rm -f " + shellQuote(filePath) + "\n"] });
  if (r.exitCode !== 0) {
    throw new Error("main-breakage: could not remove " + filePath + " (rc " + r.exitCode + ")");
  }
}

/** Read one file through the READ trap (48KB bound). Returns the
 * content, or null when the file is missing. Throws loudly on any
 * other failure. */
function readTextFile(filePath: string, maxBytes: number): string | null {
  const r = exec({ cmd: "/bin/sh", args: ["-c", readFileScript(filePath, maxBytes)] });
  if (r.exitCode === 2) return null;
  if (r.exitCode !== 0) {
    throw new Error("main-breakage: could not read " + filePath + " (exit " + r.exitCode + ": " + (r.stdout ?? "").trim().slice(0, 200) + ")");
  }
  const parsed = parseReadOutput(r.stdout ?? "");
  if (parsed.total > maxBytes) {
    throw new Error("main-breakage: " + filePath + " is " + parsed.total + " bytes, over the " + maxBytes + " read bound");
  }
  return parsed.content;
}

function refusedMainBreakageReport(args: {
  incidentId: string;
  owner: string;
  launchedBy?: string;
  cancelChecked: boolean;
  cancelled: boolean;
  dryRun: boolean;
  recordPath: string;
  reasons: string[];
}): MainBreakageReport {
  return {
    incidentId: args.incidentId,
    verdict: args.cancelled ? "cancelled" : "refused",
    stages: { pending: 0, trapped: 0, done: 0, refused: 0 },
    enqueued: [],
    refusals: [],
    notes: args.reasons,
    execReport: null,
    landingReport: null,
    timeToGreenMs: null,
    frozen: false,
    dryRun: args.dryRun,
    cancelChecked: args.cancelChecked,
    cancelled: args.cancelled,
    recordPath: args.recordPath,
    owner: args.owner,
    ...(args.launchedBy !== undefined ? { launchedBy: args.launchedBy } : {}),
  };
}

export default function mainBreakage(input: MainBreakageInput): MainBreakageReport {
  const nowIso = isPlainObject(input) && isPlainObject(input.run) && isNonEmptyString(input.run.now)
    ? (input.run.now as string)
    : new Date().toISOString();
  const owner = isPlainObject(input) && isNonEmptyString(input.owner) ? (input.owner as string) : "unknown";
  const launchedBy = isPlainObject(input) && isNonEmptyString(input.launchedBy) ? (input.launchedBy as string) : undefined;
  const incidentId =
    isPlainObject(input) && isPlainObject(input.run) && isNonEmptyString(input.run.incidentId)
      ? (input.run.incidentId as string)
      : deriveIncidentId(nowIso);
  const recordPath =
    isPlainObject(input) && isPlainObject(input.run) && isNonEmptyString(input.run.recordPath)
      ? (input.run.recordPath as string)
      : "";

  if (!isPlainObject(input)) throw new Error("main-breakage: input is not an object");
  if (!isPlainObject(input.run)) {
    return refusedMainBreakageReport({
      incidentId,
      owner,
      launchedBy,
      cancelChecked: false,
      cancelled: false,
      dryRun: false,
      recordPath,
      reasons: ["run is not an object"],
    });
  }
  const errors = validateMainBreakageInput(input);
  if (errors.length > 0) {
    return refusedMainBreakageReport({
      incidentId,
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
  const maxSteps = run.maxSteps ?? MAIN_BREAKAGE_DEFAULT_MAX_STEPS;
  const bun = run.bunPath ?? MAIN_BREAKAGE_BUN_PATH;
  const notes: string[] = [];
  const enqueued: string[] = [];
  const refusals: { stageId: string; reason: string }[] = [];
  const resolvedRecordPath = recordPath !== "" ? recordPath : incidentRecordPath(project.stateDir, incidentId);

  // mkdir the work dirs first (the daily-brief pattern).
  const mkdir = exec({
    cmd: "/bin/sh",
    args: ["-c", "mkdir -p " + shellQuote(project.workDir) + " " + shellQuote(project.workDir + "/tmp") + " " + shellQuote(project.stateDir + "/incidents") + "\n"],
  });
  if (mkdir.exitCode !== 0) {
    return refusedMainBreakageReport({
      incidentId,
      owner,
      launchedBy,
      cancelChecked: false,
      cancelled: false,
      dryRun,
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
      return refusedMainBreakageReport({
        incidentId,
        owner,
        launchedBy,
        cancelChecked: true,
        cancelled: false,
        dryRun,
        recordPath: resolvedRecordPath,
        reasons: ["cancel check failed for " + run.runId + " (exit " + cancel.exitCode + ")"],
      });
    }
    const runStatus = parseRunStatus(cancel.stdout);
    if (runStatus === "missing") {
      return refusedMainBreakageReport({
        incidentId,
        owner,
        launchedBy,
        cancelChecked: true,
        cancelled: false,
        dryRun,
        recordPath: resolvedRecordPath,
        reasons: ["run " + run.runId + " not found in " + project.stateDir + "/queue.json"],
      });
    }
    cancelChecked = true;
    if (runStatus === "cancelled") {
      return refusedMainBreakageReport({
        incidentId,
        owner,
        launchedBy,
        cancelChecked: true,
        cancelled: true,
        dryRun,
        recordPath: resolvedRecordPath,
        reasons: ["run " + run.runId + " is cancelled"],
      });
    }
    if (runStatus !== "running") {
      return refusedMainBreakageReport({
        incidentId,
        owner,
        launchedBy,
        cancelChecked: true,
        cancelled: false,
        dryRun,
        recordPath: resolvedRecordPath,
        reasons: ["run " + run.runId + " has unexpected status " + JSON.stringify(runStatus)],
      });
    }
  }

  // --- Read the incident record (48KB bound), or create it from
  // the declaration when it does not exist yet. ---
  let record: MainBreakageRecord;
  const recordText = readTextFile(resolvedRecordPath, MAIN_BREAKAGE_RECORD_READ_MAX_BYTES);
  if (recordText === null) {
    // H2c: a second declaration while an incident is open is
    // recorded against the open incident — not a second freeze
    // and not a second incident. The freeze marker names the
    // open incident; append this declaration to its record.
    if (!dryRun) {
      try {
        const markerText = readTextFile(freezeMarkerPath(project.stateDir), MAIN_BREAKAGE_RECORD_READ_MAX_BYTES);
        if (markerText !== null) {
          const marker = JSON.parse(markerText) as JsonObject;
          const openId = typeof marker.incidentId === "string" ? (marker.incidentId as string) : "";
          if (openId !== "" && openId !== incidentId) {
            const openPath = incidentRecordPath(project.stateDir, openId);
            const openText = readTextFile(openPath, MAIN_BREAKAGE_RECORD_READ_MAX_BYTES);
            if (openText !== null) {
              const openValidated = validateMainBreakageRecord(JSON.parse(openText));
              if (openValidated.record !== null && openValidated.record.verdict === "open") {
                const openRecord = openValidated.record;
                openRecord.declarations.push({ declaredBy: run.declaredBy, discovery: { ...run.discovery }, at: nowIso });
                openRecord.updatedAt = nowIso;
                writeTextFile(
                  project.workDir + "/tmp/record.json",
                  openPath,
                  JSON.stringify(openRecord, null, 2) + "\n",
                );
                return {
                  incidentId: openId,
                  verdict: "in-progress",
                  stages: countStages(openRecord),
                  enqueued,
                  refusals,
                  notes: [
                    ...notes,
                    "declaration recorded against open incident " + openId + " (declared by " + run.declaredBy + "); no second incident, no second freeze — the queue stays frozen once",
                  ],
                  execReport: buildExecReport(openRecord),
                  landingReport: buildLandingReport(openRecord),
                  timeToGreenMs: openRecord.timeToGreenMs ?? null,
                  frozen: openRecord.frozen,
                  dryRun,
                  cancelChecked,
                  cancelled: false,
                  recordPath: openPath,
                  owner,
                  ...(launchedBy !== undefined ? { launchedBy } : {}),
                };
              }
            }
            notes.push("freeze marker names open incident " + openId + " but its record could not be resumed; proceeding with a new incident " + incidentId);
          }
        }
      } catch (e) {
        notes.push("open-incident check failed (" + (e instanceof Error ? e.message : String(e)) + "); proceeding with a new incident " + incidentId);
      }
    }
    record = buildMainBreakageRecord({
      incidentId,
      declaredBy: run.declaredBy,
      discovery: { ...run.discovery },
      nowIso,
    });
    if (!dryRun) {
      try {
        writeTextFile(
          project.workDir + "/tmp/record.json",
          resolvedRecordPath,
          JSON.stringify(record, null, 2) + "\n",
        );
      } catch (e) {
        return refusedMainBreakageReport({
          incidentId,
          owner,
          launchedBy,
          cancelChecked,
          cancelled: false,
          dryRun,
          recordPath: resolvedRecordPath,
          reasons: ["could not create incident record " + resolvedRecordPath + ": " + (e instanceof Error ? e.message : String(e))],
        });
      }
    } else {
      notes.push("dry-run: incident record " + resolvedRecordPath + " would be created, not written");
    }
  } else {
    let recordJson: unknown;
    try {
      recordJson = JSON.parse(recordText);
    } catch {
      return refusedMainBreakageReport({
        incidentId,
        owner,
        launchedBy,
        cancelChecked,
        cancelled: false,
        dryRun,
        recordPath: resolvedRecordPath,
        reasons: ["incident record " + resolvedRecordPath + " is not valid JSON"],
      });
    }
    const validated = validateMainBreakageRecord(recordJson);
    if (validated.record === null) {
      return refusedMainBreakageReport({
        incidentId,
        owner,
        launchedBy,
        cancelChecked,
        cancelled: false,
        dryRun,
        recordPath: resolvedRecordPath,
        reasons: validated.errors,
      });
    }
    record = validated.record;
    if (record.incidentId !== incidentId) {
      return refusedMainBreakageReport({
        incidentId,
        owner,
        launchedBy,
        cancelChecked,
        cancelled: false,
        dryRun,
        recordPath: resolvedRecordPath,
        reasons: ["incident record " + resolvedRecordPath + " names incident " + record.incidentId + ", not " + incidentId],
      });
    }
  }

  // A refused incident is terminal — no stage runs on it.
  if (record.verdict === "refused") {
    return {
      incidentId: record.incidentId,
      verdict: "refused",
      stages: countStages(record),
      enqueued,
      refusals,
      notes: [...notes, "incident " + record.incidentId + " is refused; no stage runs on a refused incident"],
      execReport: buildExecReport(record),
      landingReport: buildLandingReport(record),
      timeToGreenMs: record.timeToGreenMs ?? null,
      frozen: record.frozen,
      dryRun,
      cancelChecked,
      cancelled: false,
      recordPath: resolvedRecordPath,
      owner,
      ...(launchedBy !== undefined ? { launchedBy } : {}),
    };
  }

  const persistRecord = (): void => {
    record = { ...record, updatedAt: nowIso };
    writeTextFile(
      project.workDir + "/tmp/record.json",
      resolvedRecordPath,
      JSON.stringify(record, null, 2) + "\n",
    );
  };

  const writeFreezeMarker = (): void => {
    writeTextFile(
      project.workDir + "/tmp/frozen.json",
      freezeMarkerPath(project.stateDir),
      JSON.stringify({ incidentId: record.incidentId, frozenAt: record.frozenAt ?? nowIso, frozenBy: "main-breakage" }, null, 2) + "\n",
    );
  };

  const liftFreeze = (): void => {
    removeFile(freezeMarkerPath(project.stateDir));
    record = { ...record, frozen: false };
  };

  // --- Drive the record, one stage at a time, in order. A stage
  // runs only when every prior stage is done; a prior refusal
  // stops the drive (the refusal is carried, not skipped past). ---
  let actions = 0;
  const trapBase = {
    bunPath: bun,
    scriptPath: project.repo + "/apps/agentts/scripts/coordinator-trap.ts",
    serverUrl: run.serverUrl,
  };
  for (const def of MAIN_BREAKAGE_STAGE_DEFS) {
    if (actions >= maxSteps) {
      notes.push("stage cap " + maxSteps + " reached; remaining stages stay for the next drive");
      break;
    }
    const stage = stageById(record, def.id);
    if (!stage) continue;
    if (stage.status === "done") continue;
    // The stage guard: every prior stage must be done.
    const idx = MAIN_BREAKAGE_STAGE_DEFS.findIndex((d) => d.id === def.id);
    const priorRefused = MAIN_BREAKAGE_STAGE_DEFS.slice(0, idx).find((d) => {
      const p = stageById(record, d.id);
      return p !== undefined && p.status === "refused";
    });
    if (priorRefused) {
      const reason = "stage " + def.id + " refused: prior stage " + priorRefused.id + " is refused";
      const advanced = advanceStage(record, def.id, { status: "refused", refusal: reason, recordedAt: nowIso });
      record = advanced.record;
      if (!dryRun) {
        try {
          persistRecord();
        } catch (e) {
          return refusedMainBreakageReport({
            incidentId,
            owner,
            launchedBy,
            cancelChecked,
            cancelled: false,
            dryRun,
            recordPath: resolvedRecordPath,
            reasons: ["could not persist incident record after refusing stage " + def.id + ": " + (e instanceof Error ? e.message : String(e))],
          });
        }
      }
      refusals.push({ stageId: def.id, reason });
      notes.push(reason);
      break;
    }
    const priorOpen = MAIN_BREAKAGE_STAGE_DEFS.slice(0, idx).find((d) => {
      const p = stageById(record, d.id);
      return p !== undefined && p.status !== "done";
    });
    if (priorOpen) {
      notes.push("stage " + def.id + " waits for prior stage " + priorOpen.id + " (" + (stageById(record, priorOpen.id)?.status ?? "?") + "); remaining stages stay for the next drive");
      break;
    }

    if (stage.status === "pending") {
      // The land guardrail: no fix lands without a Quality PASS.
      if (def.id === "land") {
        const verify = record.verifyVerdict as JsonObject | null;
        if (!verify || verify.pass !== true) {
          const reason = "stage land refused: no Quality PASS in the incident record (verify verdict missing or not a pass)";
          const advanced = advanceStage(record, def.id, { status: "refused", refusal: reason, recordedAt: nowIso });
          record = advanced.record;
          if (!dryRun) {
            try {
              persistRecord();
            } catch (e) {
              return refusedMainBreakageReport({
                incidentId,
                owner,
                launchedBy,
                cancelChecked,
                cancelled: false,
                dryRun,
                recordPath: resolvedRecordPath,
                reasons: ["could not persist incident record after refusing stage land: " + (e instanceof Error ? e.message : String(e))],
              });
            }
          }
          refusals.push({ stageId: def.id, reason });
          notes.push(reason);
          break;
        }
      }
      // Pure stages compute, they never enqueue.
      if (def.slot === "") {
        if (dryRun) {
          notes.push("dry-run: would compute stage " + def.id);
          continue;
        }
        if (def.id === "measure") {
          const ms = computeTimeToGreen(record);
          if (ms === null) {
            const reason = "stage measure refused: cannot compute time-to-green (confirmedAt or the landing's landedAt is missing)";
            const advanced = advanceStage(record, def.id, { status: "refused", refusal: reason, recordedAt: nowIso });
            record = advanced.record;
            refusals.push({ stageId: def.id, reason });
            notes.push(reason);
            break;
          }
          const advanced = advanceStage(record, def.id, { status: "done", verdict: { timeToGreenMs: ms }, recordedAt: nowIso });
          record = advanced.record;
          record = { ...record, timeToGreenMs: ms };
          try {
            persistRecord();
          } catch (e) {
            return refusedMainBreakageReport({
              incidentId,
              owner,
              launchedBy,
              cancelChecked,
              cancelled: false,
              dryRun,
              recordPath: resolvedRecordPath,
              reasons: ["could not persist incident record after stage measure: " + (e instanceof Error ? e.message : String(e))],
            });
          }
          actions += 1;
          notes.push("stage measure done (time-to-green " + ms + " ms)");
          continue;
        }
        if (def.id === "report") {
          const payload = buildExecReport(record);
          if (payload === null) {
            const reason = "stage report refused: no Exec-report payload (the breakage is not confirmed)";
            const advanced = advanceStage(record, def.id, { status: "refused", refusal: reason, recordedAt: nowIso });
            record = advanced.record;
            refusals.push({ stageId: def.id, reason });
            notes.push(reason);
            break;
          }
          const advanced = advanceStage(record, def.id, { status: "done", verdict: { payloadReturned: true }, recordedAt: nowIso });
          record = advanced.record;
          record = { ...record, execReportSent: true };
          try {
            persistRecord();
          } catch (e) {
            return refusedMainBreakageReport({
              incidentId,
              owner,
              launchedBy,
              cancelChecked,
              cancelled: false,
              dryRun,
              recordPath: resolvedRecordPath,
              reasons: ["could not persist incident record after stage report: " + (e instanceof Error ? e.message : String(e))],
            });
          }
          actions += 1;
          notes.push("stage report done (Exec-report payload returned)");
          continue;
        }
        continue;
      }
      // Dispatch stage: enqueue a slot-targeted trap as a
      // Director-launched workflow (Option A).
      if (dryRun) {
        notes.push("dry-run: would enqueue trap for stage " + def.id + " to slot " + def.slot + " (spec " + def.spec + ")");
        continue;
      }
      const attempt = (stage.attempts ?? 0) + 1;
      const trapId = "main-breakage-" + record.incidentId + "-" + def.id + "-" + attempt;
      const outFile = project.workDir + "/tmp/enqueue-" + def.id + ".json";
      const r = exec({
        cmd: "/bin/sh",
        args: [
          "-c",
          coordinatorTrapScript({
            ...trapBase,
            operation: "enqueue",
            slot: def.slot,
            spec: def.spec,
            inputJson: JSON.stringify({ incidentId: record.incidentId, stageId: def.id }),
            runId: run.runId,
            trapId,
            ...(run.slotBindings !== undefined ? { slotBindingsJson: JSON.stringify(run.slotBindings) } : {}),
            priority: SLOT_TRAP_DEFAULT_PRIORITY,
            slotCaller: "director-launched",
            outFile,
          }),
        ],
      });
      actions += 1;
      const parsed = parseTrapSummary(r.stdout ?? "");
      if (r.exitCode === 0 && parsed.ok) {
        const jobId = parsed.summary.jobId as string;
        const advanced = advanceStage(record, def.id, { status: "trapped", jobId, recordedAt: nowIso, attempts: attempt });
        if (!advanced.changed) {
          notes.push("stage " + def.id + " vanished from the record between read and advance; enqueue " + jobId + " stands");
          continue;
        }
        record = advanced.record;
        try {
          persistRecord();
        } catch (e) {
          return refusedMainBreakageReport({
            incidentId,
            owner,
            launchedBy,
            cancelChecked,
            cancelled: false,
            dryRun,
            recordPath: resolvedRecordPath,
            reasons: ["could not persist incident record after enqueueing stage " + def.id + ": " + (e instanceof Error ? e.message : String(e))],
          });
        }
        enqueued.push(jobId);
        notes.push("stage " + def.id + " trapped as " + jobId + " (slot " + def.slot + ")");
      } else {
        const reason = parsed.ok === false ? parsed.error : "trap script exited " + r.exitCode + " with no summary";
        const advanced = advanceStage(record, def.id, { status: "refused", refusal: reason, recordedAt: nowIso });
        record = advanced.record;
        try {
          persistRecord();
        } catch (e) {
          return refusedMainBreakageReport({
            incidentId,
            owner,
            launchedBy,
            cancelChecked,
            cancelled: false,
            dryRun,
            recordPath: resolvedRecordPath,
            reasons: ["could not persist incident record after refusing stage " + def.id + ": " + (e instanceof Error ? e.message : String(e))],
          });
        }
        refusals.push({ stageId: def.id, reason });
        notes.push("stage " + def.id + " refused: " + reason);
        break;
      }
      continue;
    }
    // trapped: check the job's status, advance on completion. The
    // full job record (with the stage's verdict in `result`) is in
    // the job-status out file — the one-line summary carries only
    // the status, so the verdict is read from the file.
    if (stage.status === "trapped") {
      if (dryRun) {
        notes.push("dry-run: would check job-status for stage " + def.id + " (" + (stage.jobId ?? "no jobId") + ")");
        continue;
      }
      if (!stage.jobId) {
        const reason = "stage " + def.id + " is trapped with no jobId";
        const advanced = advanceStage(record, def.id, { status: "refused", refusal: reason, recordedAt: nowIso });
        record = advanced.record;
        try {
          persistRecord();
        } catch (e) {
          return refusedMainBreakageReport({
            incidentId,
            owner,
            launchedBy,
            cancelChecked,
            cancelled: false,
            dryRun,
            recordPath: resolvedRecordPath,
            reasons: ["could not persist incident record after refusing stage " + def.id + ": " + (e instanceof Error ? e.message : String(e))],
          });
        }
        refusals.push({ stageId: def.id, reason });
        notes.push("stage " + def.id + " refused: " + reason);
        break;
      }
      const outFile = project.workDir + "/tmp/status-" + def.id + ".json";
      const r = exec({
        cmd: "/bin/sh",
        args: [
          "-c",
          coordinatorTrapScript({
            ...trapBase,
            operation: "job-status",
            jobId: stage.jobId,
            outFile,
          }),
        ],
      });
      actions += 1;
      const parsed = parseTrapSummary(r.stdout ?? "");
      if (r.exitCode === 0 && parsed.ok) {
        const jobStatus = parsed.summary.status as string;
        if (jobStatus === "completed") {
          // Read the full job record for the stage's verdict.
          let jobResult: JsonObject | null = null;
          try {
            const statusText = readTextFile(outFile, MAIN_BREAKAGE_RECORD_READ_MAX_BYTES);
            if (statusText !== null) {
              const jobJson = JSON.parse(statusText) as JsonObject;
              if (isPlainObject(jobJson.result)) jobResult = jobJson.result as JsonObject;
            }
          } catch (e) {
            notes.push("stage " + def.id + " job-status out file unreadable (" + (e instanceof Error ? e.message : String(e)) + "); verdict treated as empty");
          }
          // Stage-specific completion.
          if (def.id === "confirm" && jobResult !== null && jobResult.confirmed === false) {
            // A false report: lift the freeze, refuse the incident.
            const reason = "breakage not reproduced: " + (typeof jobResult.reason === "string" ? jobResult.reason : "Quality could not reproduce the report");
            try {
              if (record.frozen) liftFreeze();
            } catch (e) {
              notes.push("freeze lift failed on refusal: " + (e instanceof Error ? e.message : String(e)));
            }
            const advanced = advanceStage(record, def.id, { status: "refused", refusal: reason, verdict: jobResult, recordedAt: nowIso });
            record = advanced.record;
            record = { ...record, confirmed: false, confirmEvidence: jobResult, verdict: "refused" };
            try {
              persistRecord();
            } catch (e) {
              return refusedMainBreakageReport({
                incidentId,
                owner,
                launchedBy,
                cancelChecked,
                cancelled: false,
                dryRun,
                recordPath: resolvedRecordPath,
                reasons: ["could not persist incident record after refusing the incident: " + (e instanceof Error ? e.message : String(e))],
              });
            }
            refusals.push({ stageId: def.id, reason });
            notes.push("incident refused: " + reason + " (freeze lifted)");
            break;
          }
          if (def.id === "verify" && jobResult !== null && jobResult.pass === false) {
            // A fix that fails Quality: not landed, the incident
            // stays open, and a second fix attempt resumes from
            // the record (the fix stage goes back to pending).
            const reason = "fix failed Quality verification: " + (typeof jobResult.reason === "string" ? jobResult.reason : "the fresh tier-1 did not pass");
            const advancedVerify = advanceStage(record, def.id, { status: "refused", refusal: reason, verdict: jobResult, recordedAt: nowIso });
            record = advancedVerify.record;
            const advancedFix = advanceStage(record, "fix", { status: "pending", jobId: null, verdict: null, refusal: null, recordedAt: null });
            record = advancedFix.record;
            record = { ...record, verifyVerdict: jobResult };
            try {
              persistRecord();
            } catch (e) {
              return refusedMainBreakageReport({
                incidentId,
                owner,
                launchedBy,
                cancelChecked,
                cancelled: false,
                dryRun,
                recordPath: resolvedRecordPath,
                reasons: ["could not persist incident record after the failed verification: " + (e instanceof Error ? e.message : String(e))],
              });
            }
            refusals.push({ stageId: def.id, reason });
            notes.push("stage verify refused: " + reason + " (fix stage reset to pending for a second attempt)");
            break;
          }
          const advanced = advanceStage(record, def.id, { status: "done", verdict: jobResult, recordedAt: nowIso });
          record = advanced.record;
          if (def.id === "freeze") {
            const frozenAt = jobResult !== null && typeof jobResult.frozenAt === "string" ? (jobResult.frozenAt as string) : nowIso;
            record = { ...record, frozen: true, frozenAt, frozenQueueState: jobResult };
            try {
              writeFreezeMarker();
            } catch (e) {
              return refusedMainBreakageReport({
                incidentId,
                owner,
                launchedBy,
                cancelChecked,
                cancelled: false,
                dryRun,
                recordPath: resolvedRecordPath,
                reasons: ["could not write the freeze marker after stage freeze: " + (e instanceof Error ? e.message : String(e))],
              });
            }
          }
          if (def.id === "confirm") record = { ...record, confirmed: true, confirmedAt: nowIso, confirmEvidence: jobResult };
          if (def.id === "bisect") record = { ...record, bisectedChange: jobResult };
          if (def.id === "fix") {
            record = { ...record, fixDecision: jobResult };
            // A new fix needs a new verification: if the verify
            // stage was refused (the previous fix failed Quality),
            // reset it to pending for re-dispatch. The attempt
            // count survives the reset, so the re-dispatch
            // enqueues under a new trapId (see the attempts note
            // on MainBreakageStage).
            const verifyStage = stageById(record, "verify");
            if (verifyStage && verifyStage.status === "refused") {
              const resetVerify = advanceStage(record, "verify", { status: "pending", jobId: null, verdict: null, refusal: null, recordedAt: null });
              record = resetVerify.record;
            }
          }
          if (def.id === "verify") record = { ...record, verifyVerdict: jobResult };
          if (def.id === "land") {
            record = { ...record, landing: jobResult };
            // Main is green again once the fix lands — lift the
            // freeze so the land queue accepts landings. The
            // post-mortem (stage 8) runs after main is green and
            // does not need the freeze.
            try {
              if (record.frozen) liftFreeze();
            } catch (e) {
              notes.push("freeze lift after landing failed: " + (e instanceof Error ? e.message : String(e)));
            }
          }
          if (def.id === "postmortem") record = { ...record, postmortem: jobResult };
          try {
            persistRecord();
          } catch (e) {
            return refusedMainBreakageReport({
              incidentId,
              owner,
              launchedBy,
              cancelChecked,
              cancelled: false,
              dryRun,
              recordPath: resolvedRecordPath,
              reasons: ["could not persist incident record after completing stage " + def.id + ": " + (e instanceof Error ? e.message : String(e))],
            });
          }
          notes.push("stage " + def.id + " done (job " + stage.jobId + " completed)");
        } else if (jobStatus === "failed" || jobStatus === "cancelled") {
          const reason = "stage " + def.id + " job " + stage.jobId + " ended " + jobStatus;
          const advanced = advanceStage(record, def.id, { status: "refused", refusal: reason, recordedAt: nowIso });
          record = advanced.record;
          try {
            persistRecord();
          } catch (e) {
            return refusedMainBreakageReport({
              incidentId,
              owner,
              launchedBy,
              cancelChecked,
              cancelled: false,
              dryRun,
              recordPath: resolvedRecordPath,
              reasons: ["could not persist incident record after refusing stage " + def.id + ": " + (e instanceof Error ? e.message : String(e))],
            });
          }
          refusals.push({ stageId: def.id, reason });
          notes.push("stage " + def.id + " refused: " + reason);
          break;
        } else {
          notes.push("stage " + def.id + " still trapped (job " + stage.jobId + " is " + jobStatus + ")");
        }
      } else {
        const reason = parsed.ok === false ? parsed.error : "trap script exited " + r.exitCode + " with no summary";
        notes.push("stage " + def.id + " job-status check failed (" + reason + "); stage stays trapped");
      }
    }
  }

  // --- Derive the verdict. ---
  const counts = countStages(record);
  const verdict = deriveMainBreakageVerdict(record, dryRun);
  if (verdict === "recovered" || verdict === "green-postmortem-pending") {
    record = { ...record, verdict };
  }
  // record.verdict is already set on every path that changes it
  // (refused in the confirm-false stage logic; recovered /
  // green-postmortem-pending in the all-done branch above; "open"
  // otherwise — an in-progress incident stays open).
  if (!dryRun) {
    try {
      persistRecord();
    } catch (e) {
      notes.push("final record persist failed: " + (e instanceof Error ? e.message : String(e)));
    }
  }
  return {
    incidentId: record.incidentId,
    verdict,
    stages: counts,
    enqueued,
    refusals,
    notes,
    execReport: buildExecReport(record),
    landingReport: buildLandingReport(record),
    timeToGreenMs: record.timeToGreenMs ?? computeTimeToGreen(record),
    frozen: record.frozen,
    dryRun,
    cancelChecked,
    cancelled: false,
    recordPath: resolvedRecordPath,
    owner,
    ...(launchedBy !== undefined ? { launchedBy } : {}),
  };
}
