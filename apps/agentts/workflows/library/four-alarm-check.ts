// four-alarm-check — the Fleet Ops four-alarm check as a lead workflow.
//
// The Fleet Ops lead runs the four-alarm check by hand every 30
// minutes (the fleet-health-alarm-check cron): (1) is a build in
// flight — Implementation chat + land-queue.json; (2) is the next
// item briefed and ready the moment the current one lands —
// GOAL.md + the briefs; (3) is any lead idle over 30 minutes
// waiting on a person — all five lead chats; (4) time since the
// last landing against the ~7h bar in waking hours — Linear Done
// completions; plus the server health check and the PID watch
// line appended to server-pid-watch.txt. Filing: BACKLOG.md
// heading 616 ("Unfiled: Fleet Ops four-alarm check as a lead
// workflow (Low)"). Parent BRA-216. The alarm-check body
// (hidden_files/alarm-body-anchors.md, the [R-five-alarms] rule)
// is the check's definition — this workflow encodes it.
//
// The five alarms (the filing's sequence, carried verbatim):
//   1. build in flight — an authorized merge with no driver
//      past its 30-minute spawn bar is a spawn miss (the
//      [R-spawn-deadline] rule: the clock starts at the
//      recipient's receipt, not issuance). A build in flight
//      means the pipeline is not cold; no authorized-undriven
//      merge means nothing is owed. If no receipt evidence
//      exists by issuance + 15 minutes, that is a delivery
//      failure (defect 4), NOT a spawn failure — the check
//      records it, never fires Alarm 1 on it.
//   2. next item primed — the next item needs a brief, an
//      approved design, and a builder assigned. When it trips,
//      the fix is the PM writes the scoping doc and
//      Implementation writes the implementation brief; the PM
//      never writes the implementation brief, and the alarm
//      message names both owners that way.
//   3. lead idle — a lead idle over 30 minutes waiting on a
//      person (the Director, another lead, a decision) is an
//      alarm — name the lead and who it is waiting on. Normal
//      sequencing (waiting on a build in flight) is not idle.
//      The PAT half is MOOT (Brandon decided NO PAT, Nov 25);
//      the push-blocker half is re-scoped to the batched push,
//      and a known wait is a standing wait, not a re-fire.
//   4. landing gap — time since the last landing over the ~7h
//      bar in waking hours (07:00–23:00 Pacific) is an alarm.
//      A settled adjudication is carried as standing, not
//      re-litigated every 30 minutes ([R-alarm-4-standing]);
//      the 12-hour crossing is a recording trigger, not a
//      re-decide trigger ([R-twelve-hour-crossing]).
//   5. handoff latency — no build in flight and the most recent
//      landing more than 5 minutes ago and the next item primed
//      and no copy created since the landing. The prime-trigger
//      half: a driver spawned more than 30 minutes ago and no
//      fresh copy for the NEXT order with copiedAt after the
//      spawn and no input build in flight.
//
// The server health check + the PID watch ride every check:
// curl the health endpoint (note it only if it is down — the
// server watchdog hook normally handles that, so a down server
// here means the hook failed too); read the server PID and
// append a line to server-pid-watch.txt with the time, the boot
// id, and the PID. The PID-watch (boot id across runs) is the
// AUTHORITATIVE source for whether a VM replacement occurred
// ([R-pid-watch-authoritative]): never classify an event as
// "not a VM replacement" from a wake-payload comparison; always
// compare the current boot id against the previous run's
// PID-watch record. A routine replacement is verified silently,
// never reported; message the Director only on an exception
// (the auto-start failed, or the replacement interrupted work
// in flight — then the merge-dir check runs in the same turn,
// reporting the apply and the landing as two separate facts).
//
// Anti-noise rule, carried verbatim: if the fleet has had no
// landing and no build activity for over 12 hours, treat it as
// parked, not stalled, and stay silent. If unsure whether it
// is parked or stalled, alarm — a false alarm beats a missed
// stall. "Stay silent" means no chat message — it never means
// no file (defect 12): the per-run record is written on every
// run, alarm or not. A continuing fire escalates on a 2-hour
// ladder ([R-escalation-ladder]); the ladder state is carried
// in the input (firstFiredAt + escalatedBoundaries), never
// invented by the workflow.
//
// The workflow watches; it never restarts the server (245),
// recovers a VM (246), or files a P0 (248).
//
// Header decisions (settled by the builder, before any step):
// - Check-id shape: input-carried `checkId`, else derived
//   `four-alarm-check-<YYYY-MM-DD>-<HHMM>` from run.now (or now).
// - Record schema: FourAlarmCheckRecord below (the four steps +
//   the read state + the alarm verdicts + the PID
//   classification). A step that runs without its required
//   prior step refuses loudly, never proceeds on a missing
//   record.
// - Resume rule: a re-run with an open check resumes at the
//   first unrecorded step (the first step not "done"); it never
//   restarts the sequence, never re-appends the PID watch line
//   (the pid-watch step is recorded once — a re-run over a done
//   pid-watch step does not append a second line).
// - The lead chats, GOAL.md, and Linear are read by the
//   launcher, not by the workflow: the launcher carries the
//   newest turns / the primed state / the last-landing time in
//   the input (run.buildInFlight, run.nextItem, run.leadStates,
//   run.lastLandingAt, ...). The workflow verifies from the
//   carried state, never invents a turn, a landing, or a primed
//   item. A field the launcher did not carry is recorded as
//   "not carried" and its alarm evaluates to not-tripped with
//   that reason — never tripped on an absence, never silent
//   about the gap.
// - The land queue, the tick state, the ledger tail, the server
//   health, the server PID, the boot id, and the previous
//   PID-watch line are read by the workflow itself, through
//   exec traps (the dispatch pattern, bounded stdout). The
//   /health jobs/workers counters do NOT count the merge driver
//   ([R-health-counters-not-driver]) — the workflow never
//   concludes "no driver" from jobs/workers 0/0; the driver
//   verdict rests on ps + queue + progress, carried in the
//   input's build state.
// - The workflow sends no messages. It returns the Director
//   message payload on any trip (and null on all-clear); the
//   launcher sends it (the main-breakage shape).
// - The verdict is "all-clear" only when no alarm tripped and
//   the server is up; a check with a tripped alarm is
//   "alarms-tripped" (the tripped alarms are named, the
//   Director message is returned). A down server is a trip
//   (the server-down exception), not a refusal.
// - The land-queue read bound is 49,152 bytes; the rotation
//   trigger is 36,864 bytes. A land queue over the read bound
//   is recorded and the Director message names it (the
//   land-queue workflow refuses any run when the file exceeds
//   the bound — the fix cannot self-heal; Landing rotates by
//   hand on the Director's authorization).
//
// Known v0 limits, carried verbatim in every report:
// - The judgment of "who blocks what" for Alarm 3 comes from
//   the launcher's carried lead states; the workflow does not
//   read the lead chats itself.
// - The escalation ladder's first-fired time and already-
//   escalated boundaries are input-carried; the workflow
//   computes the next boundary from them, never from a
//   per-run file it did not write.
// - The merge-dir check ([R-merge-dir-check]) runs on a VM
//   replacement that interrupted work in flight: the workflow
//   reads the merge dir's driver log + tier-1 progress through
//   exec traps and reports the apply and the landing as two
//   separate facts. It never re-drives anything itself.
// - One check record per run (one recordPath); a fleet running
//   two checks at once runs one four-alarm-check run per record.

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

export const FOUR_ALARM_CHECK_BUN_PATH = "/opt/hatch-image/bin/bun";
export const FOUR_ALARM_CHECK_DEFAULT_HEALTH_URL = "http://127.0.0.1:18741/health";
export const FOUR_ALARM_CHECK_DEFAULT_SERVER_PID_CMD =
  "systemctl show -p MainPID --value agentts-worker-server.service";
export const FOUR_ALARM_CHECK_RECORD_READ_MAX_BYTES = 48 * 1024;
export const FOUR_ALARM_CHECK_LAND_QUEUE_READ_MAX_BYTES = 48 * 1024;
export const FOUR_ALARM_CHECK_LAND_QUEUE_ROTATION_TRIGGER_BYTES = 36 * 1024;
export const FOUR_ALARM_CHECK_LAND_QUEUE_READ_BOUND_BYTES = 48 * 1024;
export const FOUR_ALARM_CHECK_DEFAULT_MAX_STEPS = 10;
export const FOUR_ALARM_CHECK_SPAWN_BAR_MINUTES = 30;
export const FOUR_ALARM_CHECK_IDLE_BAR_MINUTES = 30;
export const FOUR_ALARM_CHECK_LANDING_GAP_BAR_MINUTES = 420;
export const FOUR_ALARM_CHECK_HANDOFF_BAR_MINUTES = 5;
export const FOUR_ALARM_CHECK_PRIME_TRIGGER_BAR_MINUTES = 30;
export const FOUR_ALARM_CHECK_PARKED_AFTER_MINUTES = 720;
export const FOUR_ALARM_CHECK_ESCALATION_LADDER_MINUTES = 120;

export type FourAlarmCheckStepStatus = "pending" | "done" | "refused" | "surfaced";

export type FourAlarmCheckStepId = "read-state" | "evaluate" | "pid-watch" | "report";

export interface FourAlarmCheckStep {
  id: FourAlarmCheckStepId;
  spec: string;
  status: FourAlarmCheckStepStatus;
  refusal: string | null;
  verdict: JsonObject | null;
  recordedAt: string | null;
}

export const FOUR_ALARM_CHECK_STEP_DEFS: { id: FourAlarmCheckStepId; spec: string }[] = [
  { id: "read-state", spec: "read the land queue, tick state, ledger tail, server health, server PID, boot id, previous PID-watch line" },
  { id: "evaluate", spec: "evaluate the five alarms + the PID classification + the parked determination from the verified state" },
  { id: "pid-watch", spec: "append the PID watch line (once — a re-run over a done pid-watch step appends nothing)" },
  { id: "report", spec: "build the check report + the Director message payload (on any trip) or the silent outcome (on all-clear)" },
];

export interface LeadState {
  lead: string;
  lastTurnAt: string | null;
  waitingOn: string | null;
  waitingSince: string | null;
  waitingOnBuild?: boolean;
  standingWait?: boolean;
  detail?: string;
}

export interface NextItemState {
  named: boolean;
  order?: string;
  heading?: number | null;
  briefed: boolean;
  designApproved: boolean;
  builderAssigned: boolean;
  detail?: string;
}

export interface BuildState {
  inFlight: boolean;
  order?: string;
  since?: string;
  driverPid?: number | null;
  detail?: string;
}

export interface AlarmVerdict {
  alarm: 1 | 2 | 3 | 4 | 5;
  tripped: boolean;
  reason: string;
  evidence: string;
  owner: string | null;
  standing: boolean;
}

export interface PidWatchRecord {
  ts: string;
  boot: string;
  pid: number;
  note: string;
}

export interface PidClassification {
  kind: "first-record" | "unchanged" | "in-vm-restart" | "vm-replacement";
  reason: string;
}

export interface HealthState {
  ok: boolean;
  jobs: number;
  workers: number;
  tickPending: boolean;
  pendingEvents: number;
}

export interface LandQueueState {
  rotations: number[];
  throughputLanded: number;
  lastLandedAt: string | null;
  items: number;
}

export interface FourAlarmCheckReadState {
  landQueueBytes: number | null;
  landQueueOverBound: boolean;
  landQueueOverTrigger: boolean;
  lastLandedAt: string | null;
  tickAlive: boolean | null;
  tickLastAt: string | null;
  tickCount: number | null;
  ledgerMaxTs: string | null;
  serverUp: boolean | null;
  health: HealthState | null;
  serverPid: number | null;
  bootId: string | null;
  prevPidWatch: PidWatchRecord | null;
}

export interface DirectorMessagePayload {
  to: "director";
  subject: string;
  body: string;
  trippedAlarms: number[];
  owners: string[];
}

export interface FourAlarmCheckRecord {
  checkId: string;
  createdAt: string;
  updatedAt: string;
  verdict: "open" | "all-clear" | "alarms-tripped" | "refused";
  steps: FourAlarmCheckStep[];
  readState: FourAlarmCheckReadState | null;
  alarms: AlarmVerdict[];
  pidClassification: PidClassification | null;
  pidWatchLine: string | null;
  parked: boolean | null;
  /** Whether a build was in flight at evaluate time — the verdict derivation reads this alongside the PID classification: a VM replacement that interrupted a build in flight is an exception the Director is messaged about, not a silent routine replacement. */
  buildInFlight: boolean;
  directorMessage: DirectorMessagePayload | null;
}

export interface FourAlarmCheckProject {
  repo: string;
  stateDir: string;
  workDir: string;
  goalDir: string;
}

export interface FourAlarmCheckRun {
  now?: string;
  checkId?: string;
  recordPath?: string;
  landQueuePath?: string;
  tickStatePath?: string;
  tickLedgerPath?: string;
  pidWatchPath?: string;
  healthUrl?: string;
  serverPidCmd?: string;
  buildInFlight?: BuildState;
  nextItem?: NextItemState | null;
  leadStates?: LeadState[];
  lastLandingAt?: string | null;
  lastBuildAt?: string | null;
  lastCopyAt?: string | null;
  driverSpawnAt?: string | null;
  nextOrderCopyAt?: string | null;
  inputBuildInFlight?: boolean;
  authorizedUndriven?: { mergeId: string; receiptAt: string | null; issuedAt?: string } | null;
  inWakingHours?: boolean;
  standingAlarm4?: { cause: string; sinceCheckId: string } | null;
  firstFiredAt?: string | null;
  escalatedBoundaries?: number[];
  mergeDirPath?: string | null;
  dryRun?: boolean;
  maxSteps?: number;
  runId?: string;
}

export interface FourAlarmCheckInput {
  project: FourAlarmCheckProject;
  run: FourAlarmCheckRun;
  owner: string;
  launchedBy?: string;
}

export interface FourAlarmCheckReport {
  checkId: string;
  verdict: "all-clear" | "alarms-tripped" | "refused" | "dry-run" | "cancelled";
  steps: { pending: number; done: number; refused: number; surfaced: number };
  alarms: AlarmVerdict[];
  pidClassification: PidClassification | null;
  pidWatchLine: string | null;
  parked: boolean;
  serverUp: boolean | null;
  directorMessage: DirectorMessagePayload | null;
  notes: string[];
  dryRun: boolean;
  cancelChecked: boolean;
  cancelled: boolean;
  recordPath: string;
  owner: string;
  launchedBy?: string;
}

/** Derive the check id from an ISO timestamp (UTC): `four-alarm-check-<YYYY-MM-DD>-<HHMM>`. */
export function deriveCheckId(nowIso: string): string {
  const d = new Date(nowIso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    "four-alarm-check-" +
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

export function fourAlarmCheckRecordPath(stateDir: string, checkId: string): string {
  return stateDir + "/four-alarm-check/" + checkId + ".json";
}

export function buildFourAlarmCheckRecord(args: { checkId: string; nowIso: string }): FourAlarmCheckRecord {
  return {
    checkId: args.checkId,
    createdAt: args.nowIso,
    updatedAt: args.nowIso,
    verdict: "open",
    steps: FOUR_ALARM_CHECK_STEP_DEFS.map((d) => ({
      id: d.id,
      spec: d.spec,
      status: "pending" as const,
      refusal: null,
      verdict: null,
      recordedAt: null,
    })),
    readState: null,
    alarms: [],
    pidClassification: null,
    pidWatchLine: null,
    parked: null,
    buildInFlight: false,
    directorMessage: null,
  };
}

function minutesBetween(fromIso: string, toIso: string): number {
  const from = new Date(fromIso).getTime();
  const to = new Date(toIso).getTime();
  if (!Number.isFinite(from) || !Number.isFinite(to)) return NaN;
  return (to - from) / 60000;
}

function isValidIso(s: string): boolean {
  return Number.isFinite(new Date(s).getTime());
}

/** Validate an http(s) URL by shape, not by the URL constructor — no workflow uses `new URL` (the workflow runtime does not provide the URL global, so the constructor throws there and every URL would fail validation). */
function isValidHttpUrl(s: string): boolean {
  return /^https?:\/\/[^\s/]+(\/\S*)?$/.test(s);
}

export function validateFourAlarmCheckInput(input: unknown): string[] {
  const errors: string[] = [];
  if (!isPlainObject(input)) return ["input is not an object"];
  if (!isPlainObject(input.project)) errors.push("project is not an object");
  else {
    if (!isNonEmptyString(input.project.repo)) errors.push("project.repo is required");
    if (!isNonEmptyString(input.project.stateDir)) errors.push("project.stateDir is required");
    if (!isNonEmptyString(input.project.workDir)) errors.push("project.workDir is required");
    if (!isNonEmptyString(input.project.goalDir)) errors.push("project.goalDir is required");
  }
  if (!isPlainObject(input.run)) errors.push("run is not an object");
  else {
    const run = input.run as JsonObject;
    if (run.now !== undefined && (typeof run.now !== "string" || !isValidIso(run.now))) {
      errors.push("run.now is not a valid ISO timestamp");
    }
    if (run.buildInFlight !== undefined && !isPlainObject(run.buildInFlight)) {
      errors.push("run.buildInFlight is not an object");
    } else if (isPlainObject(run.buildInFlight) && typeof run.buildInFlight.inFlight !== "boolean") {
      errors.push("run.buildInFlight.inFlight is required (boolean)");
    }
    if (run.healthUrl !== undefined && (typeof run.healthUrl !== "string" || !isValidHttpUrl(run.healthUrl))) {
      errors.push("run.healthUrl is not a valid http(s) URL");
    }
    if (run.nextItem !== undefined && run.nextItem !== null) {
      if (!isPlainObject(run.nextItem)) errors.push("run.nextItem is not an object");
      else {
        for (const f of ["named", "briefed", "designApproved", "builderAssigned"]) {
          if (run.nextItem[f] !== undefined && typeof run.nextItem[f] !== "boolean") {
            errors.push("run.nextItem." + f + " is not a boolean");
          }
        }
      }
    }
    if (run.leadStates !== undefined) {
      if (!Array.isArray(run.leadStates)) errors.push("run.leadStates is not an array");
      else {
        for (const l of run.leadStates as unknown[]) {
          if (!isPlainObject(l)) { errors.push("run.leadStates carries a non-object entry"); break; }
          if (!isNonEmptyString(l.lead)) { errors.push("run.leadStates entry has no lead"); break; }
          if (typeof l.waitingOn !== "string" && l.waitingOn !== null) { errors.push("run.leadStates entry waitingOn is required (string or null)"); break; }
          if (l.waitingSince !== undefined && l.waitingSince !== null && (typeof l.waitingSince !== "string" || !isValidIso(l.waitingSince))) {
            errors.push("run.leadStates entry waitingSince is not a valid ISO timestamp");
            break;
          }
          if (l.lastTurnAt !== undefined && l.lastTurnAt !== null && (typeof l.lastTurnAt !== "string" || !isValidIso(l.lastTurnAt))) {
            errors.push("run.leadStates entry lastTurnAt is not a valid ISO timestamp");
            break;
          }
        }
      }
    }
    if (run.lastLandingAt !== undefined && run.lastLandingAt !== null && (typeof run.lastLandingAt !== "string" || !isValidIso(run.lastLandingAt))) {
      errors.push("run.lastLandingAt is not a valid ISO timestamp");
    }
    if (run.lastBuildAt !== undefined && run.lastBuildAt !== null && (typeof run.lastBuildAt !== "string" || !isValidIso(run.lastBuildAt))) {
      errors.push("run.lastBuildAt is not a valid ISO timestamp");
    }
    if (run.lastCopyAt !== undefined && run.lastCopyAt !== null && (typeof run.lastCopyAt !== "string" || !isValidIso(run.lastCopyAt))) {
      errors.push("run.lastCopyAt is not a valid ISO timestamp");
    }
    if (run.driverSpawnAt !== undefined && run.driverSpawnAt !== null && (typeof run.driverSpawnAt !== "string" || !isValidIso(run.driverSpawnAt))) {
      errors.push("run.driverSpawnAt is not a valid ISO timestamp");
    }
    if (run.nextOrderCopyAt !== undefined && run.nextOrderCopyAt !== null && (typeof run.nextOrderCopyAt !== "string" || !isValidIso(run.nextOrderCopyAt))) {
      errors.push("run.nextOrderCopyAt is not a valid ISO timestamp");
    }
    if (run.inWakingHours !== undefined && typeof run.inWakingHours !== "boolean") {
      errors.push("run.inWakingHours is not a boolean");
    }
    if (run.authorizedUndriven !== undefined && run.authorizedUndriven !== null) {
      if (!isPlainObject(run.authorizedUndriven)) errors.push("run.authorizedUndriven is not an object");
      else {
        if (!isNonEmptyString(run.authorizedUndriven.mergeId)) errors.push("run.authorizedUndriven.mergeId is required");
        if (run.authorizedUndriven.receiptAt !== null && (typeof run.authorizedUndriven.receiptAt !== "string" || !isValidIso(run.authorizedUndriven.receiptAt))) {
          errors.push("run.authorizedUndriven.receiptAt is not a valid ISO timestamp");
        }
      }
    }
  }
  if (!isNonEmptyString(input.owner)) errors.push("owner is required");
  return errors;
}

export function validateFourAlarmCheckRecord(value: unknown): { record: FourAlarmCheckRecord | null; errors: string[] } {
  const errors: string[] = [];
  if (!isPlainObject(value)) return { record: null, errors: ["record is not an object"] };
  if (!isNonEmptyString(value.checkId)) errors.push("record.checkId is required");
  if (!isNonEmptyString(value.createdAt)) errors.push("record.createdAt is required");
  if (!isNonEmptyString(value.updatedAt)) errors.push("record.updatedAt is required");
  if (!["open", "all-clear", "alarms-tripped", "refused"].includes(value.verdict as string)) {
    errors.push("record.verdict is not open, all-clear, alarms-tripped, or refused");
  }
  if (!Array.isArray(value.steps)) errors.push("record.steps is not an array");
  else {
    for (const s of value.steps as unknown[]) {
      if (!isPlainObject(s)) { errors.push("record.steps carries a non-object step"); break; }
      if (!FOUR_ALARM_CHECK_STEP_DEFS.some((d) => d.id === (s as JsonObject).id)) {
        errors.push("record.steps carries an unknown step id " + JSON.stringify((s as JsonObject).id));
        break;
      }
      if (!["pending", "done", "refused", "surfaced"].includes((s as JsonObject).status as string)) {
        errors.push("record.steps carries an unknown step status " + JSON.stringify((s as JsonObject).status));
        break;
      }
    }
  }
  if (errors.length > 0) return { record: null, errors };
  const record = value as unknown as FourAlarmCheckRecord;
  if (record.buildInFlight === undefined) record.buildInFlight = false;
  if (typeof record.buildInFlight !== "boolean") {
    return { record: null, errors: ["record.buildInFlight is not a boolean"] };
  }
  return { record, errors: [] };
}

export function stepById(record: FourAlarmCheckRecord, stepId: FourAlarmCheckStepId): FourAlarmCheckStep | undefined {
  return record.steps.find((s) => s.id === stepId);
}

export function firstUnrecordedStep(record: FourAlarmCheckRecord): FourAlarmCheckStep | undefined {
  return record.steps.find((s) => s.status === "pending");
}

export function advanceStep(
  record: FourAlarmCheckRecord,
  stepId: FourAlarmCheckStepId,
  update: { status: FourAlarmCheckStepStatus; verdict?: JsonObject; refusal?: string; recordedAt: string },
): { record: FourAlarmCheckRecord; changed: boolean } {
  const step = stepById(record, stepId);
  if (step === undefined) return { record, changed: false };
  if (step.status !== "pending") return { record, changed: false };
  const steps = record.steps.map((s) =>
    s.id === stepId
      ? {
          ...s,
          status: update.status,
          verdict: update.verdict ?? null,
          refusal: update.refusal ?? null,
          recordedAt: update.recordedAt,
        }
      : s,
  );
  return { record: { ...record, steps }, changed: true };
}

export function countSteps(record: FourAlarmCheckRecord): { pending: number; done: number; refused: number; surfaced: number } {
  const counts = { pending: 0, done: 0, refused: 0, surfaced: 0 };
  for (const s of record.steps) counts[s.status]++;
  return counts;
}

/** Parse a PID-watch line: `2026-11-22T00:46:17Z boot=<boot> pid=<pid> [# <note>]`. Returns null on any malformation. */
export function parsePidWatchLine(line: string): PidWatchRecord | null {
  const m = /^(\S+) boot=(\S+) pid=(\d+)(?: # (.*))?$/.exec(line.trim());
  if (m === null) return null;
  if (!isValidIso(m[1])) return null;
  return { ts: m[1], boot: m[2], pid: Number(m[3]), note: m[4] ?? "" };
}

/** Format a PID-watch line, in the exact shape the alarm body specifies. */
export function formatPidWatchLine(args: { ts: string; boot: string; pid: number; note?: string }): string {
  const base = args.ts + " boot=" + args.boot + " pid=" + args.pid;
  return args.note !== undefined && args.note !== "" ? base + " # " + args.note : base;
}

/** Classify a PID change against the previous run's PID-watch record — the PID-watch is the AUTHORITATIVE source for whether a VM replacement occurred ([R-pid-watch-authoritative]). A boot change is a VM replacement; a same-boot PID change is an in-VM restart; both unchanged is unchanged; no previous record is a first record (record the PID, do not flag). */
export function classifyPidChange(args: {
  prev: { boot: string; pid: number } | null;
  cur: { boot: string; pid: number };
}): PidClassification {
  if (args.prev === null) {
    return { kind: "first-record", reason: "no previous PID-watch record — record the PID, do not flag" };
  }
  if (args.prev.boot !== args.cur.boot) {
    return {
      kind: "vm-replacement",
      reason: "boot id changed (" + args.prev.boot.slice(0, 8) + " -> " + args.cur.boot.slice(0, 8) + "), pid " + args.prev.pid + " -> " + args.cur.pid + " — a VM replacement",
    };
  }
  if (args.prev.pid !== args.cur.pid) {
    return {
      kind: "in-vm-restart",
      reason: "boot id unchanged (" + args.cur.boot.slice(0, 8) + "), pid " + args.prev.pid + " -> " + args.cur.pid + " — an in-VM restart",
    };
  }
  return { kind: "unchanged", reason: "boot id + pid unchanged since the previous run — no VM replacement, no in-VM restart" };
}

/** Parse a /health response body. Returns null on unparseable JSON or a missing `ok` field. The jobs/workers counters do NOT count the merge driver ([R-health-counters-not-driver]) — never conclude "no driver" from them. */
export function parseHealthResponse(text: string): HealthState | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isPlainObject(parsed) || typeof parsed.ok !== "boolean") return null;
  return {
    ok: parsed.ok,
    jobs: typeof parsed.jobs === "number" ? parsed.jobs : 0,
    workers: typeof parsed.workers === "number" ? parsed.workers : 0,
    tickPending: parsed.tickPending === true,
    pendingEvents: typeof parsed.pendingEvents === "number" ? parsed.pendingEvents : 0,
  };
}

/** Parse a land-queue.json body. Returns null on unparseable JSON. The byte size comes from the file stat, never from this parse. */
export function parseLandQueue(text: string): LandQueueState | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isPlainObject(parsed)) return null;
  const rotations = Array.isArray(parsed.rotations) ? (parsed.rotations as number[]) : [];
  const throughput = isPlainObject(parsed.throughput) ? (parsed.throughput as JsonObject) : {};
  const landed = Array.isArray(throughput.landed) ? (throughput.landed as unknown[]) : [];
  let lastLandedAt: string | null = null;
  for (const entry of landed) {
    if (isPlainObject(entry) && typeof entry.landedAt === "string" && isValidIso(entry.landedAt)) {
      if (lastLandedAt === null || entry.landedAt > lastLandedAt) lastLandedAt = entry.landedAt;
    }
  }
  const items = Array.isArray(parsed.items) ? (parsed.items as unknown[]) : [];
  return { rotations, throughputLanded: landed.length, lastLandedAt, items: items.length };
}

/** The anti-noise rule: no landing AND no build activity for over 12 hours is parked, not stalled. A null landing or build time means the parked state cannot be established — false (if unsure, alarm). */
export function isParked(args: {
  lastLandingAt: string | null;
  lastBuildAt: string | null;
  nowIso: string;
  parkedAfterMinutes?: number;
}): boolean {
  if (args.lastLandingAt === null || args.lastBuildAt === null) return false;
  const bar = args.parkedAfterMinutes ?? FOUR_ALARM_CHECK_PARKED_AFTER_MINUTES;
  const landingAge = minutesBetween(args.lastLandingAt, args.nowIso);
  const buildAge = minutesBetween(args.lastBuildAt, args.nowIso);
  if (!Number.isFinite(landingAge) || !Number.isFinite(buildAge)) return false;
  return landingAge > bar && buildAge > bar;
}

/** Alarm 1 — build in flight / spawn miss. Tripped when an authorized merge has no driver past its 30-minute spawn bar and no build is in flight. A build in flight means the pipeline is not cold; no authorized-undriven merge means nothing is owed. A null receiptAt (no receipt evidence) is a delivery failure (defect 4), NOT a spawn failure — recorded, never fired on. */
export function evaluateAlarm1(args: {
  buildInFlight: boolean;
  authorizedUndriven: { mergeId: string; receiptAt: string | null; issuedAt?: string } | null;
  nowIso: string;
  spawnBarMinutes?: number;
}): AlarmVerdict {
  const bar = args.spawnBarMinutes ?? FOUR_ALARM_CHECK_SPAWN_BAR_MINUTES;
  if (args.buildInFlight) {
    return {
      alarm: 1,
      tripped: false,
      reason: "a build is in flight — the pipeline is not cold",
      evidence: "build in flight",
      owner: null,
      standing: false,
    };
  }
  if (args.authorizedUndriven === null) {
    return {
      alarm: 1,
      tripped: false,
      reason: "no build in flight and no authorized-undriven merge — nothing is owed",
      evidence: "no build in flight; no authorized merge awaiting a driver",
      owner: null,
      standing: false,
    };
  }
  const receiptAt = args.authorizedUndriven.receiptAt;
  if (receiptAt === null) {
    return {
      alarm: 1,
      tripped: false,
      reason: "no receipt evidence for the authorized merge — a delivery failure (defect 4), not a spawn miss; the spawn clock does not start until receipt",
      evidence: "authorized merge " + args.authorizedUndriven.mergeId + " with no receipt evidence" + (args.authorizedUndriven.issuedAt !== undefined ? " (issued " + args.authorizedUndriven.issuedAt + ")" : ""),
      owner: null,
      standing: false,
    };
  }
  const elapsed = minutesBetween(receiptAt, args.nowIso);
  if (!Number.isFinite(elapsed)) {
    return {
      alarm: 1,
      tripped: false,
      reason: "the spawn-bar elapsed time is unmeasurable (bad receipt timestamp) — cannot adjudicate",
      evidence: "receiptAt " + receiptAt + " does not parse against now " + args.nowIso,
      owner: null,
      standing: false,
    };
  }
  if (elapsed <= bar) {
    return {
      alarm: 1,
      tripped: false,
      reason: "an authorized merge awaits a driver, inside its 30-minute spawn bar (" + Math.floor(elapsed) + " min elapsed)",
      evidence: "authorized merge " + args.authorizedUndriven.mergeId + ", receipt " + receiptAt + ", " + Math.floor(elapsed) + " min elapsed of the " + bar + "-min bar",
      owner: null,
      standing: false,
    };
  }
  return {
    alarm: 1,
    tripped: true,
    reason: "an authorized merge has no driver " + Math.floor(elapsed) + " minutes past its 30-minute spawn bar",
    evidence: "authorized merge " + args.authorizedUndriven.mergeId + ", receipt " + receiptAt + ", " + Math.floor(elapsed) + " min elapsed (bar " + bar + " min), no build in flight",
    owner: "implementation",
    standing: false,
  };
}

/** Alarm 2 — next item primed. Tripped when the next item is not named, or has no brief, no approved design, or no builder assigned. The fix names both owners: the PM writes the scoping doc, Implementation writes the implementation brief. */
export function evaluateAlarm2(args: { nextItem: NextItemState | null | undefined }): AlarmVerdict {
  const item = args.nextItem;
  if (item === undefined || item === null) {
    return {
      alarm: 2,
      tripped: true,
      reason: "no next item is carried — the next item is not named, so nothing is primed",
      evidence: "no next-item state carried in the input",
      owner: "program-management",
      standing: false,
    };
  }
  const missing: string[] = [];
  if (!item.named) missing.push("not named");
  if (!item.briefed) missing.push("no brief");
  if (!item.designApproved) missing.push("no approved design");
  if (!item.builderAssigned) missing.push("no builder assigned");
  if (missing.length === 0) {
    return {
      alarm: 2,
      tripped: false,
      reason: "the next item is primed (named, briefed, design approved, builder assigned)",
      evidence: "next item " + (item.order ?? "(unnamed)") + (item.heading !== undefined && item.heading !== null ? " (heading " + item.heading + ")" : "") + ": briefed + design approved + builder assigned",
      owner: null,
      standing: false,
    };
  }
  return {
    alarm: 2,
    tripped: true,
    reason: "the next item is not primed: " + missing.join(", ") + ". The fix: the PM writes the scoping doc and Implementation writes the implementation brief.",
    evidence: "next item " + (item.order ?? "(unnamed)") + ": " + missing.join(", ") + (item.detail !== undefined && item.detail !== "" ? " — " + item.detail : ""),
    owner: "program-management",
    standing: false,
  };
}

/** Alarm 3 — lead idle. Tripped when a lead is idle over 30 minutes waiting on a person. Normal sequencing (waiting on a build in flight) is not idle. A standing wait is recorded, not re-fired. */
export function evaluateAlarm3(args: {
  leads: LeadState[] | undefined;
  nowIso: string;
  idleBarMinutes?: number;
}): AlarmVerdict {
  const bar = args.idleBarMinutes ?? FOUR_ALARM_CHECK_IDLE_BAR_MINUTES;
  const leads = args.leads ?? [];
  if (leads.length === 0) {
    return {
      alarm: 3,
      tripped: false,
      reason: "no lead states carried — the idle check cannot run, recorded as not carried (never tripped on an absence)",
      evidence: "no lead states in the input",
      owner: null,
      standing: false,
    };
  }
  const standing: LeadState[] = [];
  for (const lead of leads) {
    if (lead.waitingOn === null || lead.waitingOn === undefined) continue;
    if (lead.waitingOnBuild === true) continue;
    if (lead.waitingSince === null || lead.waitingSince === undefined) continue;
    const idleMin = minutesBetween(lead.waitingSince, args.nowIso);
    if (!Number.isFinite(idleMin) || idleMin <= bar) continue;
    if (lead.standingWait === true) {
      standing.push(lead);
      continue;
    }
    return {
      alarm: 3,
      tripped: true,
      reason: lead.lead + " is idle " + Math.floor(idleMin) + " minutes waiting on " + lead.waitingOn,
      evidence: lead.lead + " last turn " + (lead.lastTurnAt ?? "(none)") + ", waiting on " + lead.waitingOn + " since " + lead.waitingSince + " (" + Math.floor(idleMin) + " min, bar " + bar + " min)" + (lead.detail !== undefined && lead.detail !== "" ? " — " + lead.detail : ""),
      owner: lead.waitingOn,
      standing: false,
    };
  }
  if (standing.length > 0) {
    const first = standing[0];
    return {
      alarm: 3,
      tripped: false,
      reason: "standing wait — " + first.lead + " waits on " + (first.waitingOn ?? "(unknown)") + ", known, not re-fired",
      evidence: standing.map((l) => l.lead + " waits on " + (l.waitingOn ?? "(unknown)") + " since " + (l.waitingSince ?? "(unknown)")).join("; "),
      owner: null,
      standing: true,
    };
  }
  return {
    alarm: 3,
    tripped: false,
    reason: "no lead idle over 30 minutes waiting on a person",
    evidence: leads.length + " lead states carried; none waits on a person past the " + bar + "-min bar (waiting on a build is normal sequencing, not idle)",
    owner: null,
    standing: false,
  };
}

/** Alarm 4 — landing gap. Tripped when the time since the last landing exceeds the ~7h bar in waking hours and the fleet is not parked and no standing non-fire covers the unchanged state. */
export function evaluateAlarm4(args: {
  lastLandingAt: string | null;
  nowIso: string;
  inWakingHours: boolean;
  parked: boolean;
  standingNonFire?: { cause: string; sinceCheckId: string } | null;
  gapBarMinutes?: number;
}): AlarmVerdict {
  const bar = args.gapBarMinutes ?? FOUR_ALARM_CHECK_LANDING_GAP_BAR_MINUTES;
  if (args.lastLandingAt === null) {
    return {
      alarm: 4,
      tripped: false,
      reason: "no landing recorded — the gap is unmeasurable",
      evidence: "no last-landing time carried in the input",
      owner: null,
      standing: false,
    };
  }
  if (args.parked) {
    return {
      alarm: 4,
      tripped: false,
      reason: "parked — no landing and no build activity for over 12 hours, stay silent",
      evidence: "last landing " + args.lastLandingAt + " (over 12h ago); no build activity for over 12h",
      owner: null,
      standing: false,
    };
  }
  const gapMin = minutesBetween(args.lastLandingAt, args.nowIso);
  if (!Number.isFinite(gapMin)) {
    return {
      alarm: 4,
      tripped: false,
      reason: "the landing gap is unmeasurable (bad last-landing timestamp) — cannot adjudicate",
      evidence: "lastLandingAt " + args.lastLandingAt + " does not parse against now " + args.nowIso,
      owner: null,
      standing: false,
    };
  }
  if (gapMin <= bar) {
    return {
      alarm: 4,
      tripped: false,
      reason: "last landing " + Math.floor(gapMin) + " minutes ago, inside the ~7h bar",
      evidence: "last landing " + args.lastLandingAt + ", gap " + Math.floor(gapMin) + " min (bar " + bar + " min)",
      owner: null,
      standing: false,
    };
  }
  if (!args.inWakingHours) {
    return {
      alarm: 4,
      tripped: false,
      reason: "last landing " + Math.floor(gapMin) + " minutes ago, past the bar — but outside waking hours (07:00–23:00 Pacific), so the bar does not fire",
      evidence: "last landing " + args.lastLandingAt + ", gap " + Math.floor(gapMin) + " min (bar " + bar + " min), outside waking hours",
      owner: null,
      standing: false,
    };
  }
  if (args.standingNonFire !== null && args.standingNonFire !== undefined) {
    return {
      alarm: 4,
      tripped: false,
      reason: "standing non-fire: " + args.standingNonFire.cause + " — state unchanged since " + args.standingNonFire.sinceCheckId,
      evidence: "last landing " + args.lastLandingAt + ", gap " + Math.floor(gapMin) + " min (bar " + bar + " min); standing adjudication " + args.standingNonFire.sinceCheckId + " carries",
      owner: null,
      standing: true,
    };
  }
  return {
    alarm: 4,
    tripped: true,
    reason: "no landing for " + Math.floor(gapMin) + " minutes — past the ~7h bar in waking hours",
    evidence: "last landing " + args.lastLandingAt + ", gap " + Math.floor(gapMin) + " min (bar " + bar + " min), waking hours, not parked, no standing non-fire",
    owner: "implementation",
    standing: false,
  };
}

/** Alarm 5 — handoff latency. Two halves: the landing-based handoff (no build in flight, last landing >5 min ago, next item primed, no copy since the landing) and the prime-trigger handoff (a driver spawned >30 min ago, no fresh copy for the NEXT order with copiedAt after the spawn, no input build in flight). Either half trips the alarm. */
export function evaluateAlarm5(args: {
  buildInFlight: boolean;
  lastLandingAt: string | null;
  lastLandingOrder?: string;
  nextItemPrimed: boolean;
  nextItemOrder?: string;
  lastCopyAt: string | null;
  driverSpawnAt: string | null;
  nextOrder?: string;
  nextOrderCopyAt: string | null;
  inputBuildInFlight: boolean;
  nowIso: string;
  handoffBarMinutes?: number;
  primeTriggerBarMinutes?: number;
}): AlarmVerdict {
  const handoffBar = args.handoffBarMinutes ?? FOUR_ALARM_CHECK_HANDOFF_BAR_MINUTES;
  const primeBar = args.primeTriggerBarMinutes ?? FOUR_ALARM_CHECK_PRIME_TRIGGER_BAR_MINUTES;
  // Prime-trigger half first (it is the earlier signal when both apply).
  if (args.driverSpawnAt !== null && !args.inputBuildInFlight) {
    const spawnAge = minutesBetween(args.driverSpawnAt, args.nowIso);
    const copyAfterSpawn =
      args.nextOrderCopyAt !== null && minutesBetween(args.driverSpawnAt, args.nextOrderCopyAt) > 0;
    if (Number.isFinite(spawnAge) && spawnAge > primeBar && !copyAfterSpawn) {
      return {
        alarm: 5,
        tripped: true,
        reason: "the driver spawned " + Math.floor(spawnAge) + " minutes ago and no fresh copy for the next order exists with copiedAt after the spawn",
        evidence:
          "driver spawn " + args.driverSpawnAt + " (" + Math.floor(spawnAge) + " min ago, bar " + primeBar + " min), next order " +
          (args.nextOrder ?? "(unnamed)") + ", newest copy for it " + (args.nextOrderCopyAt ?? "(none)") + ", no input build in flight",
        owner: "implementation",
        standing: false,
      };
    }
  }
  // Landing-based half.
  if (args.buildInFlight) {
    return {
      alarm: 5,
      tripped: false,
      reason: "a build is in flight — the handoff is in progress, not stalled",
      evidence: "build in flight",
      owner: null,
      standing: false,
    };
  }
  if (args.lastLandingAt === null) {
    return {
      alarm: 5,
      tripped: false,
      reason: "no landing recorded — the handoff is unmeasurable",
      evidence: "no last-landing time carried in the input",
      owner: null,
      standing: false,
    };
  }
  const landingAge = minutesBetween(args.lastLandingAt, args.nowIso);
  if (!Number.isFinite(landingAge)) {
    return {
      alarm: 5,
      tripped: false,
      reason: "the handoff time is unmeasurable (bad last-landing timestamp) — cannot adjudicate",
      evidence: "lastLandingAt " + args.lastLandingAt + " does not parse against now " + args.nowIso,
      owner: null,
      standing: false,
    };
  }
  if (!args.nextItemPrimed) {
    return {
      alarm: 5,
      tripped: false,
      reason: "no build in flight and the last landing was " + Math.floor(landingAge) + " minutes ago — but the next item is not primed, so the owed step is Alarm 2's, not a handoff stall",
      evidence: "last landing " + args.lastLandingAt + " (" + Math.floor(landingAge) + " min ago), next item not primed",
      owner: null,
      standing: false,
    };
  }
  const copyAfterLanding =
    args.lastCopyAt !== null && minutesBetween(args.lastLandingAt, args.lastCopyAt) > 0;
  if (copyAfterLanding) {
    return {
      alarm: 5,
      tripped: false,
      reason: "no build in flight, but a copy for the next item exists since the landing — the handoff started",
      evidence: "last landing " + args.lastLandingAt + ", newest copy " + args.lastCopyAt,
      owner: null,
      standing: false,
    };
  }
  if (landingAge <= handoffBar) {
    return {
      alarm: 5,
      tripped: false,
      reason: "no build in flight, last landing " + Math.floor(landingAge) + " minutes ago — inside the 5-minute handoff bar",
      evidence: "last landing " + args.lastLandingAt + " (" + Math.floor(landingAge) + " min ago, bar " + handoffBar + " min), next item primed, no copy since the landing",
      owner: null,
      standing: false,
    };
  }
  return {
    alarm: 5,
    tripped: true,
    reason: "no build in flight and the last landing was " + Math.floor(landingAge) + " minutes ago and the next item is primed and no copy has been created since the landing",
    evidence:
      "last landing " + (args.lastLandingOrder !== undefined ? args.lastLandingOrder + " " : "") + args.lastLandingAt +
      " (" + Math.floor(landingAge) + " min ago, bar " + handoffBar + " min), next item " + (args.nextItemOrder ?? "(unnamed)") +
      " primed, newest copy " + (args.lastCopyAt ?? "(none)") + ", no build in flight",
    owner: "implementation",
    standing: false,
  };
}

export function deriveFourAlarmCheckVerdict(
  record: FourAlarmCheckRecord,
  dryRun: boolean,
): FourAlarmCheckReport["verdict"] {
  const counts = countSteps(record);
  if (dryRun) return "dry-run";
  if (record.verdict === "refused") return "refused";
  if (counts.done === FOUR_ALARM_CHECK_STEP_DEFS.length) {
    if (record.alarms.some((a) => a.tripped)) return "alarms-tripped";
    // The server-down exception: a down server is a trip, not a refusal.
    if (record.readState !== null && record.readState.serverUp === false) return "alarms-tripped";
    // A land queue over the read bound is a Director message on its own.
    if (record.readState !== null && record.readState.landQueueOverBound) return "alarms-tripped";
    // A VM replacement that interrupted a build in flight is an exception the Director is messaged about — a routine replacement is verified silently, never reported.
    if (
      record.pidClassification !== null &&
      record.pidClassification.kind === "vm-replacement" &&
      record.buildInFlight
    ) {
      return "alarms-tripped";
    }
    return "all-clear";
  }
  return "refused";
}

/** Build the Director message payload for a trip: plain, specific, with the numbers and who blocks what — even if the blocker is the Director. Pure. */
export function buildDirectorMessagePayload(args: {
  checkId: string;
  nowIso: string;
  alarms: AlarmVerdict[];
  serverUp: boolean | null;
  pidClassification: PidClassification | null;
  lastLandingAt: string | null;
  /** Whether a build was in flight — a VM replacement that interrupted one is an exception, not routine. */
  buildInFlight?: boolean;
  /** The merge dir, carried so the message can name the resume dir when a replacement interrupted work. */
  mergeDirPath?: string | null;
  landQueueBytes?: number | null;
  landQueueOverBound?: boolean;
}): DirectorMessagePayload | null {
  const tripped = args.alarms.filter((a) => a.tripped);
  const lines: string[] = [];
  if (args.serverUp === false) {
    lines.push("SERVER DOWN: the worker server is not answering /health — the server watchdog hook normally handles that, so a down server here means the hook failed too.");
  }
  for (const a of tripped) {
    lines.push("Alarm " + a.alarm + " FIRES — " + a.reason + ". Evidence: " + a.evidence + (a.owner !== null ? " Who owes the next step: " + a.owner + "." : ""));
  }
  if (args.pidClassification !== null && args.pidClassification.kind === "vm-replacement") {
    if (args.buildInFlight === true) {
      lines.push(
        "VM REPLACEMENT INTERRUPTED WORK: " + args.pidClassification.reason +
        ". A build was in flight, so the replacement interrupted it — the merge-dir check runs in the same turn, reporting the apply and the landing as two separate facts, never conflating them" +
        (args.mergeDirPath !== undefined && args.mergeDirPath !== null ? " (merge dir: " + args.mergeDirPath + ")." : "."),
      );
    } else {
      lines.push("VM replacement: " + args.pidClassification.reason + ". Routine replacements are verified silently — this line is context for the alarms above, not a separate alarm.");
    }
  }
  if (args.landQueueOverBound === true) {
    lines.push(
      "LAND QUEUE OVER THE READ BOUND: " + (args.landQueueBytes ?? "(unknown)") + " bytes (bound " + FOUR_ALARM_CHECK_LAND_QUEUE_READ_BOUND_BYTES + "). The land-queue workflow refuses any run past the bound — the fix cannot self-heal; Landing rotates it by hand on your authorization.",
    );
  }
  if (lines.length === 0) return null;
  const owners: string[] = [];
  for (const a of tripped) {
    if (a.owner !== null && !owners.includes(a.owner)) owners.push(a.owner);
  }
  if (args.serverUp === false && !owners.includes("fleet-ops")) owners.push("fleet-ops");
  if (args.pidClassification !== null && args.pidClassification.kind === "vm-replacement" && args.buildInFlight === true && !owners.includes("landing")) owners.push("landing");
  if (args.landQueueOverBound === true && !owners.includes("landing")) owners.push("landing");
  const subject =
    (args.serverUp === false ? "SERVER DOWN — " : "") +
    "Alarm" + (tripped.length > 1 ? "s" : "") + " " + tripped.map((a) => a.alarm).join("+") + " FIRE" +
    (tripped.length === 0 ? " (server down)" : "") +
    " — four-alarm check " + args.checkId;
  const body =
    "Director — four-alarm check " + args.checkId + " (" + args.nowIso + "):\n" +
    lines.map((l) => "- " + l).join("\n") +
    (args.lastLandingAt !== null ? "\nLast landing: " + args.lastLandingAt + "." : "\nNo landing recorded.") +
    (owners.length > 0 ? "\nWho owes the next step: " + owners.join(", ") + "." : "");
  return { to: "director", subject, body, trippedAlarms: tripped.map((a) => a.alarm), owners };
}

/** The /health curl: bounded (5s), prints the body on success or HEALTH_DOWN on any failure. Pure. */
export function healthScript(url: string): string {
  return "curl -s -m 5 " + shellQuote(url) + " 2>/dev/null || echo HEALTH_DOWN\n";
}

/** The server-PID read: the input-carried command (default systemctl MainPID). Pure. */
export function serverPidScript(cmd: string): string {
  return cmd + "\n";
}

/** The boot-id read: /proc/sys/kernel/random/boot_id. Pure. */
export function bootIdScript(): string {
  return "cat /proc/sys/kernel/random/boot_id\n";
}

/** The last PID-watch line: tail -n 1. Pure. */
export function pidWatchTailScript(pidWatchPath: string): string {
  return "tail -n 1 " + shellQuote(pidWatchPath) + " 2>/dev/null || echo NO_PID_WATCH\n";
}

/** Append one PID-watch line and read it back in the same trap, so the workflow verifies the append landed. Pure. */
export function appendPidWatchLineScript(pidWatchPath: string, line: string): string {
  return (
    "printf '%s\\n' " + shellQuote(line) + " >> " + shellQuote(pidWatchPath) + "\n" +
    "tail -n 1 " + shellQuote(pidWatchPath) + "\n"
  );
}

/** The ledger tail: the last line (the max-ts line, per [R-ledger-read-by-ts]). Pure. */
export function ledgerTailScript(ledgerPath: string): string {
  return "tail -n 1 " + shellQuote(ledgerPath) + " 2>/dev/null || echo NO_LEDGER\n";
}

/** Write one text file through chunked base64 traps + rename + read-back (the dispatch pattern). Throws loudly on any failure — a half-written check record must not report success. */
function writeTextFile(tmpPath: string, destPath: string, content: string): void {
  const chunks = splitHandoffChunks(content);
  for (let i = 0; i < chunks.length; i++) {
    const r = exec({ cmd: "/bin/sh", args: ["-c", chunkWriteScript(chunks[i], i, tmpPath)] });
    if (r.exitCode !== 0 || (r.stdout ?? "").trim() !== "CHUNK " + i) {
      throw new Error(
        "four-alarm-check: write chunk " + i + " failed for " + destPath + ": " + JSON.stringify((r.stdout ?? "").slice(0, 200)),
      );
    }
  }
  const fin = exec({ cmd: "/bin/sh", args: ["-c", finalizeWriteScript(tmpPath, destPath, "json")] });
  if (fin.exitCode !== 0) {
    throw new Error("four-alarm-check: write finalize failed for " + destPath + " (rc " + fin.exitCode + ")");
  }
  const summary = parseWriteSummary(fin.stdout ?? "");
  if (summary.path !== destPath) {
    throw new Error("four-alarm-check: write summary names the wrong path: " + JSON.stringify(summary.path));
  }
}

/** Read one file through the READ trap (48KB bound). Returns the content, or null when the file is missing. Throws loudly on any other failure. */
function readTextFile(filePath: string, maxBytes: number): string | null {
  const r = exec({ cmd: "/bin/sh", args: ["-c", readFileScript(filePath, maxBytes)] });
  if (r.exitCode === 2) return null;
  if (r.exitCode !== 0) {
    throw new Error("four-alarm-check: could not read " + filePath + " (exit " + r.exitCode + ": " + (r.stdout ?? "").trim().slice(0, 200) + ")");
  }
  const parsed = parseReadOutput(r.stdout ?? "");
  if (parsed.total > maxBytes) {
    throw new Error("four-alarm-check: " + filePath + " is " + parsed.total + " bytes, over the " + maxBytes + " read bound");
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

/** Run one shell script through an exec trap and return its trimmed stdout. Throws loudly on a non-zero exit. */
function runScript(script: string, label: string): string {
  const r = exec({ cmd: "/bin/sh", args: ["-c", script] });
  if (r.exitCode !== 0) {
    throw new Error("four-alarm-check: " + label + " failed (exit " + r.exitCode + ": " + (r.stdout ?? "").trim().slice(0, 200) + ")");
  }
  return (r.stdout ?? "").trim();
}

function refusedFourAlarmCheckReport(args: {
  checkId: string;
  owner: string;
  launchedBy?: string;
  cancelChecked: boolean;
  cancelled: boolean;
  dryRun: boolean;
  recordPath: string;
  reasons: string[];
}): FourAlarmCheckReport {
  return {
    checkId: args.checkId,
    verdict: args.cancelled ? "cancelled" : "refused",
    steps: { pending: 0, done: 0, refused: 0, surfaced: 0 },
    alarms: [],
    pidClassification: null,
    pidWatchLine: null,
    parked: false,
    serverUp: null,
    directorMessage: null,
    notes: args.reasons,
    dryRun: args.dryRun,
    cancelChecked: args.cancelChecked,
    cancelled: args.cancelled,
    recordPath: args.recordPath,
    owner: args.owner,
    ...(args.launchedBy !== undefined ? { launchedBy: args.launchedBy } : {}),
  };
}

export default function fourAlarmCheck(input: FourAlarmCheckInput): FourAlarmCheckReport {
  const nowIso = new Date().toISOString();
  const now = isPlainObject(input) && isPlainObject(input.run) && isNonEmptyString(input.run.now)
    ? (input.run.now as string)
    : nowIso;
  const owner = isPlainObject(input) && isNonEmptyString(input.owner) ? (input.owner as string) : "unknown";
  const launchedBy = isPlainObject(input) && isNonEmptyString(input.launchedBy) ? (input.launchedBy as string) : undefined;
  const checkId =
    isPlainObject(input) && isPlainObject(input.run) && isNonEmptyString(input.run.checkId)
      ? (input.run.checkId as string)
      : deriveCheckId(now);
  const recordPath =
    isPlainObject(input) && isPlainObject(input.run) && isNonEmptyString(input.run.recordPath)
      ? (input.run.recordPath as string)
      : "";
  const dryRun = isPlainObject(input) && isPlainObject(input.run) && input.run.dryRun === true;

  if (!isPlainObject(input)) throw new Error("four-alarm-check: input is not an object");
  if (!isPlainObject(input.run)) {
    return refusedFourAlarmCheckReport({
      checkId, owner, launchedBy,
      cancelChecked: false, cancelled: false, dryRun,
      recordPath,
      reasons: ["run is not an object"],
    });
  }
  const errors = validateFourAlarmCheckInput(input);
  if (errors.length > 0) {
    return refusedFourAlarmCheckReport({
      checkId, owner, launchedBy,
      cancelChecked: false, cancelled: false, dryRun,
      recordPath,
      reasons: errors,
    });
  }

  // The isPlainObject narrowing intersects the run type with
  // Record<string, unknown>; FourAlarmCheckRun is all-optional, so
  // the narrowed property types collapse to {} — re-assert the
  // declared type here (the validator above already proved the shape).
  const run: FourAlarmCheckRun = input.run;
  const project: FourAlarmCheckProject = input.project;
  const maxSteps = run.maxSteps ?? FOUR_ALARM_CHECK_DEFAULT_MAX_STEPS;
  const healthUrl = run.healthUrl ?? FOUR_ALARM_CHECK_DEFAULT_HEALTH_URL;
  const serverPidCmd = run.serverPidCmd ?? FOUR_ALARM_CHECK_DEFAULT_SERVER_PID_CMD;
  const landQueuePath = run.landQueuePath ?? project.goalDir + "/hidden_files/land-queue.json";
  const tickStatePath = run.tickStatePath ?? project.stateDir + "/tick/state.json";
  const tickLedgerPath = run.tickLedgerPath ?? project.stateDir + "/tick-liveness-ledger.jsonl";
  const pidWatchPath = run.pidWatchPath ?? "";
  const notes: string[] = [];
  const resolvedRecordPath = recordPath !== "" ? recordPath : fourAlarmCheckRecordPath(project.stateDir, checkId);

  // mkdir the work dirs first (the daily-brief pattern).
  const mkdir = exec({
    cmd: "/bin/sh",
    args: ["-c", "mkdir -p " + shellQuote(project.workDir) + " " + shellQuote(project.workDir + "/tmp") + " " + shellQuote(project.stateDir + "/four-alarm-check") + "\n"],
  });
  if (mkdir.exitCode !== 0) {
    return refusedFourAlarmCheckReport({
      checkId, owner, launchedBy,
      cancelChecked: false, cancelled: false, dryRun,
      recordPath: resolvedRecordPath,
      reasons: ["could not create workDir " + project.workDir + " (exit " + mkdir.exitCode + ")"],
    });
  }

  // Cancel check-then-act (the triage pattern). A null/absent run is refused, never dereferenced.
  let cancelChecked = false;
  if (run.runId) {
    const cancel = exec({ cmd: "/bin/sh", args: ["-c", cancelCheckScript(project.stateDir, run.runId)] });
    if (cancel.exitCode !== 0) {
      return refusedFourAlarmCheckReport({
        checkId, owner, launchedBy,
        cancelChecked: true, cancelled: false, dryRun,
        recordPath: resolvedRecordPath,
        reasons: ["cancel check failed for " + run.runId + " (exit " + cancel.exitCode + ")"],
      });
    }
    const runStatus = parseRunStatus(cancel.stdout);
    if (runStatus === "missing") {
      return refusedFourAlarmCheckReport({
        checkId, owner, launchedBy,
        cancelChecked: true, cancelled: false, dryRun,
        recordPath: resolvedRecordPath,
        reasons: ["run " + run.runId + " not found in " + project.stateDir + "/queue.json"],
      });
    }
    cancelChecked = true;
    if (runStatus === "cancelled") {
      return refusedFourAlarmCheckReport({
        checkId, owner, launchedBy,
        cancelChecked: true, cancelled: true, dryRun,
        recordPath: resolvedRecordPath,
        reasons: ["run " + run.runId + " is cancelled"],
      });
    }
    if (runStatus !== "running") {
      return refusedFourAlarmCheckReport({
        checkId, owner, launchedBy,
        cancelChecked: true, cancelled: false, dryRun,
        recordPath: resolvedRecordPath,
        reasons: ["run " + run.runId + " has status " + JSON.stringify(runStatus) + ", not running"],
      });
    }
  }

  // Load the existing record (resume) or build a fresh one.
  let record: FourAlarmCheckRecord;
  const existing = readTextFile(resolvedRecordPath, FOUR_ALARM_CHECK_RECORD_READ_MAX_BYTES);
  if (existing !== null) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(existing);
    } catch (e) {
      return refusedFourAlarmCheckReport({
        checkId, owner, launchedBy,
        cancelChecked, cancelled: false, dryRun,
        recordPath: resolvedRecordPath,
        reasons: ["check record is not valid JSON: " + (e as Error).message],
      });
    }
    const checked = validateFourAlarmCheckRecord(parsed);
    if (checked.record === null) {
      return refusedFourAlarmCheckReport({
        checkId, owner, launchedBy,
        cancelChecked, cancelled: false, dryRun,
        recordPath: resolvedRecordPath,
        reasons: checked.errors,
      });
    }
    record = checked.record;
    if (record.checkId !== checkId) {
      return refusedFourAlarmCheckReport({
        checkId, owner, launchedBy,
        cancelChecked, cancelled: false, dryRun,
        recordPath: resolvedRecordPath,
        reasons: ["check record names " + record.checkId + ", not " + checkId],
      });
    }
  } else {
    record = buildFourAlarmCheckRecord({ checkId, nowIso: now });
  }

  const buildInFlight = run.buildInFlight ?? { inFlight: false };
  const nextItem = run.nextItem ?? null;
  const leadStates = run.leadStates ?? [];
  const lastLandingAt = run.lastLandingAt ?? null;
  const lastBuildAt = run.lastBuildAt ?? null;
  const lastCopyAt = run.lastCopyAt ?? null;
  const driverSpawnAt = run.driverSpawnAt ?? null;
  const nextOrderCopyAt = run.nextOrderCopyAt ?? null;
  const inputBuildInFlight = run.inputBuildInFlight ?? false;
  const authorizedUndriven = run.authorizedUndriven ?? null;
  const inWakingHours = run.inWakingHours ?? true;

  // A dry-run plans and writes nothing.
  if (dryRun) {
    return {
      checkId,
      verdict: "dry-run",
      steps: countSteps(record),
      alarms: record.alarms,
      pidClassification: record.pidClassification,
      pidWatchLine: record.pidWatchLine,
      parked: record.parked ?? false,
      serverUp: record.readState !== null ? record.readState.serverUp : null,
      directorMessage: null,
      notes: ["dry-run: planned " + FOUR_ALARM_CHECK_STEP_DEFS.length + " steps, wrote nothing"],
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
    const updated: FourAlarmCheckRecord = { ...record, updatedAt: new Date().toISOString() };
    record = updated;
    writeTextFile(resolvedRecordPath + ".tmp", resolvedRecordPath, JSON.stringify(updated, null, 1) + "\n");
  };

  // Step 1 — read-state: the land queue, tick state, ledger tail, server health, server PID, boot id, previous PID-watch line.
  let step = firstUnrecordedStep(record);
  if (step !== undefined && step.id === "read-state" && stepsRun < maxSteps) {
    stepsRun++;
    const landQueueBytes = fileByteSize(landQueuePath);
    const landQueueOverBound = landQueueBytes !== null && landQueueBytes > FOUR_ALARM_CHECK_LAND_QUEUE_READ_BOUND_BYTES;
    const landQueueOverTrigger = landQueueBytes !== null && landQueueBytes > FOUR_ALARM_CHECK_LAND_QUEUE_ROTATION_TRIGGER_BYTES;
    let lastLandedAt: string | null = lastLandingAt;
    if (landQueueBytes === null) {
      const adv = advanceStep(record, "read-state", {
        status: "refused",
        refusal: "land queue file is missing: " + landQueuePath,
        recordedAt: now,
      });
      record = adv.record;
      record.verdict = "refused";
      saveRecord();
      return refusedFourAlarmCheckReport({
        checkId, owner, launchedBy,
        cancelChecked, cancelled: false, dryRun,
        recordPath: resolvedRecordPath,
        reasons: ["land queue file is missing: " + landQueuePath],
      });
    }
    if (landQueueOverBound) {
      notes.push("read-state: land queue is " + landQueueBytes + " bytes, over the " + FOUR_ALARM_CHECK_LAND_QUEUE_READ_BOUND_BYTES + "-byte read bound — the Director message will name it (Landing rotates by hand)");
    } else {
      const landQueueText = readTextFile(landQueuePath, FOUR_ALARM_CHECK_LAND_QUEUE_READ_MAX_BYTES);
      if (landQueueText !== null) {
        const parsed = parseLandQueue(landQueueText);
        if (parsed !== null && parsed.lastLandedAt !== null) {
          // The land queue's most recent landedAt is the later of the queue mark and the carried landing time.
          if (lastLandedAt === null || parsed.lastLandedAt > lastLandedAt) lastLandedAt = parsed.lastLandedAt;
        }
        if (parsed === null) notes.push("read-state: land queue is not valid JSON — the last-landing time stays the carried value");
      }
    }
    // Tick state: state.json (lastTickAt + tickCount) is the authoritative tick state, NOT tick-loop.log.
    let tickAlive: boolean | null = null;
    let tickLastAt: string | null = null;
    let tickCount: number | null = null;
    const tickText = readTextFile(tickStatePath, FOUR_ALARM_CHECK_RECORD_READ_MAX_BYTES);
    if (tickText !== null) {
      try {
        const tickParsed = JSON.parse(tickText) as JsonObject;
        if (typeof tickParsed.lastTickAt === "string" && isValidIso(tickParsed.lastTickAt)) {
          tickLastAt = tickParsed.lastTickAt;
          const ageMin = minutesBetween(tickLastAt, now);
          tickAlive = Number.isFinite(ageMin) && ageMin < 15;
        }
        if (typeof tickParsed.tickCount === "number") tickCount = tickParsed.tickCount;
      } catch {
        notes.push("read-state: tick state.json is not valid JSON — the tick verdict is unknown");
      }
    } else {
      notes.push("read-state: tick state.json is missing — the tick verdict is unknown");
    }
    // Ledger tail: the last line is the max-ts line (per [R-ledger-read-by-ts]).
    let ledgerMaxTs: string | null = null;
    try {
      const tail = runScript(ledgerTailScript(tickLedgerPath), "ledger tail");
      if (tail !== "NO_LEDGER" && tail !== "") {
        try {
          const line = JSON.parse(tail) as JsonObject;
          if (typeof line.ts === "string") ledgerMaxTs = line.ts;
        } catch {
          notes.push("read-state: the ledger tail line is not JSON — the max-ts is unknown");
        }
      }
    } catch (e) {
      notes.push("read-state: the ledger tail read failed (" + (e as Error).message + ") — the max-ts is unknown");
    }
    // Server health: curl /health. A refused connection is a down server (the server-down exception), not a refusal.
    let serverUp: boolean | null = null;
    let health: HealthState | null = null;
    const healthOut = runScript(healthScript(healthUrl), "server health");
    if (healthOut === "HEALTH_DOWN") {
      serverUp = false;
      notes.push("read-state: the server is DOWN (/health refused at " + healthUrl + ") — the server watchdog hook normally handles that, so a down server here means the hook failed too");
    } else {
      const parsed = parseHealthResponse(healthOut);
      if (parsed === null) {
        serverUp = false;
        notes.push("read-state: the /health response is not valid JSON — the server is treated as down");
      } else {
        health = parsed;
        serverUp = parsed.ok;
        if (!parsed.ok) notes.push("read-state: /health answers ok:false — the server is down");
      }
    }
    // Server PID + boot id.
    let serverPid: number | null = null;
    try {
      const pidOut = runScript(serverPidScript(serverPidCmd), "server PID");
      const pidNum = Number(pidOut.trim());
      if (Number.isInteger(pidNum) && pidNum > 0) serverPid = pidNum;
      else notes.push("read-state: the server PID read returned " + JSON.stringify(pidOut.trim()) + " — the PID is unknown");
    } catch (e) {
      notes.push("read-state: the server PID read failed (" + (e as Error).message + ") — the PID is unknown");
    }
    let bootId: string | null = null;
    try {
      const bootOut = runScript(bootIdScript(), "boot id");
      if (bootOut.trim() !== "") bootId = bootOut.trim();
    } catch (e) {
      notes.push("read-state: the boot-id read failed (" + (e as Error).message + ") — the boot id is unknown");
    }
    // Previous PID-watch line (the last line of the file, or null when the file is empty/missing).
    let prevPidWatch: PidWatchRecord | null = null;
    if (pidWatchPath !== "") {
      try {
        const tail = runScript(pidWatchTailScript(pidWatchPath), "PID-watch tail");
        if (tail !== "NO_PID_WATCH" && tail !== "") prevPidWatch = parsePidWatchLine(tail);
      } catch (e) {
        notes.push("read-state: the PID-watch tail read failed (" + (e as Error).message + ") — the previous record is unknown");
      }
    }
    const readState: FourAlarmCheckReadState = {
      landQueueBytes,
      landQueueOverBound,
      landQueueOverTrigger,
      lastLandedAt,
      tickAlive,
      tickLastAt,
      tickCount,
      ledgerMaxTs,
      serverUp,
      health,
      serverPid,
      bootId,
      prevPidWatch,
    };
    record.readState = readState;
    const adv = advanceStep(record, "read-state", {
      status: "done",
      verdict: {
        landQueueBytes,
        serverUp: serverUp === null ? "unknown" : serverUp,
        serverPid,
        bootId: bootId === null ? null : bootId.slice(0, 8),
        tickAlive: tickAlive === null ? "unknown" : tickAlive,
      },
      recordedAt: now,
    });
    record = adv.record;
    saveRecord();
  }

  // Step 2 — evaluate: the five alarms + the PID classification + the parked determination.
  step = firstUnrecordedStep(record);
  if (step !== undefined && step.id === "evaluate" && stepsRun < maxSteps) {
    stepsRun++;
    const rs = record.readState;
    if (rs === null) {
      const adv = advanceStep(record, "evaluate", {
        status: "refused",
        refusal: "read-state has no recorded state — the evaluate step cannot run",
        recordedAt: now,
      });
      record = adv.record;
      record.verdict = "refused";
      saveRecord();
      return refusedFourAlarmCheckReport({
        checkId, owner, launchedBy,
        cancelChecked, cancelled: false, dryRun,
        recordPath: resolvedRecordPath,
        reasons: ["read-state has no recorded state — the evaluate step cannot run"],
      });
    }
    const parked = isParked({ lastLandingAt: rs.lastLandedAt, lastBuildAt, nowIso: now });
    const pidClassification =
      rs.bootId !== null && rs.serverPid !== null
        ? classifyPidChange({ prev: rs.prevPidWatch !== null ? { boot: rs.prevPidWatch.boot, pid: rs.prevPidWatch.pid } : null, cur: { boot: rs.bootId, pid: rs.serverPid } })
        : { kind: "unchanged" as const, reason: "the boot id or server PID is unknown — the PID classification cannot run" };
    const nextItemPrimed =
      nextItem !== null && nextItem.named && nextItem.briefed && nextItem.designApproved && nextItem.builderAssigned;
    const alarms: AlarmVerdict[] = [
      evaluateAlarm1({
        buildInFlight: buildInFlight.inFlight,
        authorizedUndriven,
        nowIso: now,
      }),
      evaluateAlarm2({ nextItem }),
      evaluateAlarm3({ leads: leadStates, nowIso: now }),
      evaluateAlarm4({
        lastLandingAt: rs.lastLandedAt,
        nowIso: now,
        inWakingHours,
        parked,
        standingNonFire: run.standingAlarm4 ?? null,
      }),
      evaluateAlarm5({
        buildInFlight: buildInFlight.inFlight,
        lastLandingAt: rs.lastLandedAt,
        nextItemPrimed,
        nextItemOrder: nextItem !== null ? nextItem.order : undefined,
        lastCopyAt,
        driverSpawnAt,
        nextOrder: nextItem !== null ? nextItem.order : undefined,
        nextOrderCopyAt,
        inputBuildInFlight,
        nowIso: now,
      }),
    ];
    // The land queue over the read bound is a Director message on its own (the land-queue workflow refuses any run past the bound).
    if (rs.landQueueOverBound) {
      notes.push("evaluate: land queue over the read bound (" + rs.landQueueBytes + " bytes) — the Director message names it");
    }
    record.alarms = alarms;
    record.pidClassification = pidClassification;
    record.parked = parked;
    record.buildInFlight = buildInFlight.inFlight;
    const adv = advanceStep(record, "evaluate", {
      status: "done",
      verdict: {
        tripped: alarms.filter((a) => a.tripped).map((a) => a.alarm),
        pidKind: pidClassification.kind,
        parked,
      },
      recordedAt: now,
    });
    record = adv.record;
    saveRecord();
  }

  // Step 3 — pid-watch: append the PID watch line (once — a re-run over a done pid-watch step appends nothing).
  step = firstUnrecordedStep(record);
  if (step !== undefined && step.id === "pid-watch" && stepsRun < maxSteps) {
    stepsRun++;
    const rs = record.readState;
    const pc = record.pidClassification;
    if (rs !== null && rs.bootId !== null && rs.serverPid !== null && pidWatchPath !== "") {
      const noteParts: string[] = [];
      noteParts.push(checkId.replace("four-alarm-check-", "") + " alarm check");
      if (pc !== null) {
        if (pc.kind === "vm-replacement") noteParts.push("VM replacement (" + pc.reason + ")");
        else if (pc.kind === "in-vm-restart") noteParts.push("in-VM restart");
        else noteParts.push("no VM replacement since the previous run");
      }
      noteParts.push(rs.serverUp === true ? "Server UP (/health 200)" : rs.serverUp === false ? "Server DOWN" : "Server health unknown");
      if (rs.tickAlive === true) noteParts.push("Tick ALIVE");
      else if (rs.tickAlive === false) noteParts.push("Tick STALE");
      const line = formatPidWatchLine({ ts: now, boot: rs.bootId, pid: rs.serverPid, note: noteParts.join("; ") });
      try {
        const back = runScript(appendPidWatchLineScript(pidWatchPath, line), "PID-watch append");
        const appended = parsePidWatchLine(back);
        if (appended !== null && appended.ts === now && appended.boot === rs.bootId && appended.pid === rs.serverPid) {
          record.pidWatchLine = line;
          notes.push("pid-watch: line appended (" + line.slice(0, 80) + "…) and read back");
        } else {
          notes.push("pid-watch: the append read-back does not match the line — the line may not have landed: " + JSON.stringify(back.slice(0, 120)));
          record.pidWatchLine = line;
        }
      } catch (e) {
        notes.push("pid-watch: the append failed (" + (e as Error).message + ") — the line was not appended; the check still reports");
        record.pidWatchLine = null;
      }
    } else {
      notes.push("pid-watch: no line appended (no pid watch path carried, or the boot id / server PID is unknown)");
      record.pidWatchLine = null;
    }
    const adv = advanceStep(record, "pid-watch", {
      status: "done",
      verdict: { appended: record.pidWatchLine !== null },
      recordedAt: now,
    });
    record = adv.record;
    saveRecord();
  }

  // Step 4 — report: the check report + the Director message payload (on any trip) or the silent outcome (on all-clear).
  step = firstUnrecordedStep(record);
  if (step !== undefined && step.id === "report" && stepsRun < maxSteps) {
    stepsRun++;
    const rs = record.readState;
    const tripped = record.alarms.filter((a) => a.tripped);
    const serverDown = rs !== null && rs.serverUp === false;
    const landQueueOverBound = rs !== null && rs.landQueueOverBound;
    const vmReplacementInterrupted =
      record.pidClassification !== null &&
      record.pidClassification.kind === "vm-replacement" &&
      record.buildInFlight;
    let directorMessage: DirectorMessagePayload | null = null;
    if (tripped.length > 0 || serverDown || landQueueOverBound || vmReplacementInterrupted) {
      directorMessage = buildDirectorMessagePayload({
        checkId,
        nowIso: now,
        alarms: record.alarms,
        serverUp: rs !== null ? rs.serverUp : null,
        pidClassification: record.pidClassification,
        lastLandingAt: rs !== null ? rs.lastLandedAt : lastLandingAt,
        buildInFlight: record.buildInFlight,
        mergeDirPath: run.mergeDirPath ?? null,
        landQueueBytes: rs !== null ? rs.landQueueBytes : null,
        landQueueOverBound,
      });
      notes.push("report: " + tripped.length + " alarm(s) tripped" + (serverDown ? " + server down" : "") + (landQueueOverBound ? " + land queue over bound" : "") + (vmReplacementInterrupted ? " + VM replacement interrupted work" : "") + " — the Director message payload is returned for the launcher to send");
    } else {
      notes.push("report: all clear — stay silent (no chat message) and the PID watch line is the record");
    }
    record.directorMessage = directorMessage;
    const adv = advanceStep(record, "report", {
      status: "done",
      verdict: { tripped: tripped.map((a) => a.alarm), directorMessage: directorMessage !== null },
      recordedAt: now,
    });
    record = adv.record;
    const verdict = deriveFourAlarmCheckVerdict(record, false);
    record.verdict = verdict === "all-clear" || verdict === "alarms-tripped" ? verdict : record.verdict;
    saveRecord();
    return {
      checkId,
      verdict,
      steps: countSteps(record),
      alarms: record.alarms,
      pidClassification: record.pidClassification,
      pidWatchLine: record.pidWatchLine,
      parked: record.parked ?? false,
      serverUp: rs !== null ? rs.serverUp : null,
      directorMessage,
      notes,
      dryRun: false,
      cancelChecked,
      cancelled: false,
      recordPath: resolvedRecordPath,
      owner,
      ...(launchedBy !== undefined ? { launchedBy } : {}),
    };
  }

  // The check did not finish the report step in this run. If the record is already complete (a re-run over a done record), rebuild the payloads from the record and return the completed verdict. Otherwise the check is refused: it reports no Director message.
  const counts = countSteps(record);
  const verdict = deriveFourAlarmCheckVerdict(record, false);
  if (verdict === "all-clear" || verdict === "alarms-tripped") {
    return {
      checkId,
      verdict,
      steps: counts,
      alarms: record.alarms,
      pidClassification: record.pidClassification,
      pidWatchLine: record.pidWatchLine,
      parked: record.parked ?? false,
      serverUp: record.readState !== null ? record.readState.serverUp : null,
      directorMessage: record.directorMessage,
      notes: [...notes, "check already complete (re-run over a done record)"],
      dryRun: false,
      cancelChecked,
      cancelled: false,
      recordPath: resolvedRecordPath,
      owner,
      ...(launchedBy !== undefined ? { launchedBy } : {}),
    };
  }
  return {
    checkId,
    verdict: "refused",
    steps: counts,
    alarms: record.alarms,
    pidClassification: record.pidClassification,
    pidWatchLine: record.pidWatchLine,
    parked: record.parked ?? false,
    serverUp: record.readState !== null ? record.readState.serverUp : null,
    directorMessage: null,
    notes: [...notes, "check did not reach the report step (maxSteps " + maxSteps + " or an earlier refusal)"],
    dryRun: false,
    cancelChecked,
    cancelled: false,
    recordPath: resolvedRecordPath,
    owner,
    ...(launchedBy !== undefined ? { launchedBy } : {}),
  };
}
