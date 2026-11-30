// throughput-report — Fleet Ops throughput + latency reporting (BRA-247).
//
// The alarms' first half: measure the numbers the daily exec brief
// carries — pickup-to-landed per item, verify/close time per item,
// cost-of-a-kill — counted the way the Director counts (completed
// verified work; landings listed separately; nothing double-counted).
// 247 reports the numbers; it never computes a baseline, never sets
// the ratchet, never loosens one, never restarts the server. The
// audit (BRA-166) owns baselines and the ratchet; 247 reads the
// audit's FILES (baselines JSON + ratchet log live under the state
// dir), never invokes it as a workflow.
//
// Sources (brief ~/workspace/bra247-248-impl-brief.md, decision 2):
//   - The run ledger (BRA-165): <stateDir>/ledger/run-ledger.jsonl,
//     read as a tail (last N lines, default 20, byte-capped at 16KB
//     — the file grows without bound and a full read would blow the
//     trap cap). A corrupt line is skipped on load (the ledger's own
//     rule) and the skip count is reported. A `collected` record is
//     never a run.
//   - The audit baselines file: <stateDir>/ledger/workflow-baselines.json,
//     read whole at the 16KB bound. Missing is NO-BASELINE (reported,
//     skipped, never a failure); corrupt is reported corrupt, never
//     parsed past (the audit fails loudly on one).
//   - The land queue file (run.queuePath): read whole at the 48KB
//     generic bound (the live file is 21,282 bytes at build time —
//     past 16KB; the 261 build reads it at 48KB, and the rotation
//     follow-up, BACKLOG.md line 463, covers the file approaching
//     that bound). Read with land-queue's validateQueueFileForRead
//     (the lenient read, fix round Nov 22, extended for defect 10,
//     Nov 26): an entry whose ONLY defect is an out-of-vocabulary
//     status or a missing title is skipped-with-reason
//     (named in the report's missing sources + notes, not counted);
//     every structural error still refuses the run. A "pending_qa"
//     entry (Landing ruling, Nov 22 ~03:38 PST — verification done,
//     Quality's verdict outstanding) is handled explicitly, never
//     skipped: it is counted as pending, shown in the report as
//     awaiting Quality (the file's `pendingQa` list + a notes line) —
//     NOT landed, NOT stalled (the stalled rule covers
//     ready/blocked/paused only).
//   - The merge reports (run.mergeReportPaths): one file per landed
//     item, read whole at the 48KB bound (real reports are 7–12KB).
//     The verify time comes from the report's suite.elapsedMs (the
//     tier-1 wall time on the merged tree); the typecheck field
//     carries no duration (ran/passed only), so it is reported as a
//     pass/fail fact, not a time.
//
// The settled joins (brief decision 3 — the worker settles the exact
// join; these are it, recorded here with the field names):
//   - Pickup-to-landed: pickup = the COPY CREATION TIME — the
//     copy's manifest `copiedAt` (`.agentts-copy-manifest.json`,
//     top-level `copiedAt`, ISO UTC), falling back to the copy
//     dir's mtime when the copy has no usable manifest (Director
//     ruling, Nov 22 ~01:46 PST — supersedes the brief's original
//     earliest-ledger-startedAt anchor, which drops the setup lag
//     Fleet Ops' standing latency keeps — copy creation mtime,
//     accepted Nov 21 13:45 — and would break the series: 247's
//     cycle would read shorter than the loop's 4h35m and 274's
//     ~1h54m, the bar would re-tune down, and alarm 4 would fire
//     more often on a measurement artifact). The anchor is recorded
//     per item (`pickupSource`: "manifest" | "mtime") and the
//     fallback is named in the report's notes. Landed = the queue
//     entry's `landed_at`. A run names an item when the runId's
//     middle key equals the item's issue key after normalization
//     (lowercase, non-alphanumerics stripped): "run-bra274-accept-real"
//     names BRA-274; "run-bra261-262-263-accept-real" names
//     BRA-261/262/263 (the middle key spans the issue-key-shaped
//     segments); "run-bra210c-accept-real" names BRA-210c and
//     NOT BRA-210 (the middle key is one token, never a prefix).
//     The middle key is the runId's issue-key-shaped segments: after
//     a leading "run", segments matching `bra<digits>[letter]` then
//     any number of pure-digit segments — the first segment that
//     does not match ends the key, so any suffix ("accept", "real",
//     "build", ...) is ignored without an enumerated list. The
//     run→item join now attributes BUILD time and window membership
//     only — NOT pickup. Runs that name no item are not attributed
//     to any item. An item with several copies takes the EARLIEST
//     copy creation time (the work started when the first copy was
//     made). A copy path starting with `~` is expanded to the home
//     dir. The manifest is ~167KB for a 1,297-file copy — far over
//     the 48KB trap bound — so the copy-created trap extracts only
//     `copiedAt` in-shell and prints one line, never the manifest.
//   - Verify time: the merge report matched to the item — a report
//     belongs to an item when the report's mergeId, normalized the
//     same way, CONTAINS the item's normalized issue key
//     ("BRA-274-ACCEPT" contains "bra274"). When several reports
//     match one item, the last one in run.mergeReportPaths order
//     wins (the caller supplies them in time order). Verify time =
//     suite.elapsedMs; typecheck.passed is carried alongside.
//   - Close time: the queue entry's notes, when they record it —
//     recognized only as `closed <ISO timestamp>` (or `close <ISO
//     timestamp>`) in the notes text. The live file's notes say
//     "closed in Linear 05:28 PST" (no ISO timestamp), so every
//     live close time is unknown with the reason named — the notes
//     are free text and the workflow never guesses a time from them.
//   - Cost of a kill: the total ACTIVE wall time of failed runs in
//     the window (wallMs minus gateHoldMs when both are known),
//     each named by runId + workflow + wallMs; tokens summed over
//     failed runs that reported them (null stays null — no failed
//     run reporting tokens means the token total is null, not zero;
//     zero failed runs means the wall total is 0 and the token
//     total is null).
//   - Build time per item: the sum of active wall time over the
//     item's DONE runs in the window (only done runs feed a time
//     measure — a failed run's wall time is failure behavior, not
//     efficiency, per the audit's rule).
//   - Counting (brief decision 4): an item counts as completed
//     verified work when it has a done ledger run naming it in the
//     window AND a matched merge report with verdict "merged".
//     Landings are listed separately (queue entries with landed_at
//     in the window). A collected record is never a run; a failed
//     run is reported in the cost-of-a-kill, never counted as
//     completed work.
//   - Stalled (brief decision 5): an item in status ready, blocked,
//     or paused whose last movement (ready_at, else the queue
//     file's updated timestamp) is older than run.stalledAfterMs
//     (default 2 hours) before run.now is stalled, reported with
//     the age in ms. A paused item is listed with its status —
//     paused is a deliberate hold, not a surprise, and the report
//     says so by naming the status.
//   - Machine-down (brief decision 8): no new ledger runs in the
//     window AND the production server is down (/health, the
//     lead-loop's parked-iteration check shape). The report says
//     throughput zero with the server down named — never an empty
//     report. When no serverUrl is supplied the check is skipped
//     and logged (server state unknown). 247 reports the server
//     down; it never restarts it (that is BRA-245/246's job).
//   - The ledger tail (brief decision 2): run.ledgerTailLines,
//     default 20, byte-capped at 16KB in-shell — the script reports
//     how many lines it printed and how many the file holds, so the
//     report names the tail's incompleteness when the file is
//     longer than the tail ("runs older than the tail are not
//     counted") instead of silently undercounting.
//
// Output: a dated throughput report JSON (throughput-YYYY-MM-DD.json)
// written to run.reportPath (an absolute path the launcher chooses —
// the daily-reports dir), plus the numbers in the workflow report.
// The daily-brief aggregate reads the file (brief decision 6) — see
// validateThroughputReportFile.
//
// Design decisions (brief ~/workspace/bra247-248-impl-brief.md):
//
// 1. Two workflows, one copy, one worker (this file + bottleneck-detect.ts).
// 2. Sources as above; reads via exec traps in the dispatch pattern
//    (base64 chunks + temp + rename + read-back), never trap stdout,
//    never Buffer. Per-file read bounds — 48KB generic, 16KB for the
//    ledger tail and the baselines file, 48KB for the queue file and
//    the merge reports. An over-bound file is recorded
//    missing-with-reason, never truncated into a wrong parse.
// 3. The three quantities are defined above (the settled joins).
// 4. Counting follows the Director's rule (above).
// 5. A stalled step is a number, never silence (above).
// 6. 247 feeds the daily brief (decision 6): the aggregate reads
//    throughput-YYYY-MM-DD.json — one new validated input +
//    one new HTML section in daily-brief.ts; present renders the
//    section, absent renders without it, malformed records
//    missing-with-reason and still renders; the aggregate never
//    blocks the brief on a missing or malformed throughput report.
// 7. 248 files only P0s, with numbers, and only when the machine is
//    the bottleneck and the bar is met (bottleneck-detect.ts).
// 8. Machine-down and missing-source are numbers, never silence.
// 9. Cancel is check-then-act; a null run is refused, never
//    dereferenced. Dry-run writes nothing.
// 10. The workflows never do implementation work, never close,
//     never merge, never decide acceptance.
// 11. Predictor-record scoring is out of this build.
// 12. BRA-245/246 (server restart, VM-replacement recovery) are out
//     of scope — 247 reports the server down, it never restarts it.
//
// Known v0 limits, carried verbatim in every report:
//
// - A run killed before reaching terminal writes no ledger entry,
//   so a never-completed kill is invisible to the cost-of-a-kill
//   measure — the report names this limit rather than pretending
//   the measure is complete. 247 reports the numbers; it never
//   computes a baseline, never sets the ratchet, never restarts the
//   server. Tokens are explicit unknown (null), never zero. The
//   ledger tail covers the last N lines only — runs older than the
//   tail are not counted, and the report says so when the tail is
//   incomplete.

import { exec } from "../../src/agentts";
import { shellQuote, cancelCheckScript, parseRunStatus } from "./triage";
import { splitHandoffChunks, parseWriteSummary } from "./dispatch";
import { readFileScript, parseReadOutput, chunkWriteScript, finalizeWriteScript, isValidDateString } from "./daily-brief";
import { validateQueueFileForRead, LAND_QUEUE_READ_MAX_BYTES, nowScript, parseNowOutput, copiesOf, type LandQueueEntry, type QueueEntrySkip } from "./land-queue";
import { healthScript, parseHealth } from "./lead-loop";

/** The known-limit string, carried verbatim in every report. */
export const THROUGHPUT_REPORT_KNOWN_LIMIT =
  "A run killed before reaching terminal writes no ledger entry, so a never-completed kill is invisible to the cost-of-a-kill " +
  "measure — the report names this limit rather than pretending the measure is complete. 247 reports the numbers; it never " +
  "computes a baseline, never sets the ratchet, never restarts the server. Tokens are explicit unknown (null), never zero. " +
  "The ledger tail covers the last N lines only — runs older than the tail are not counted, and the report says so when the tail is incomplete.";

/** Per-file read bound (bytes of decoded text): far under the
 * ~60KB exec-trap stdout cap, with headroom for the READ header. */
export const THROUGHPUT_READ_MAX_BYTES = 48 * 1024;
/** The baselines file and the ledger tail are small; a file over
 * this bound is recorded missing-with-reason (the bound named). */
export const THROUGHPUT_BASELINES_MAX_BYTES = 16 * 1024;
/** The ledger tail is byte-capped at the same bound. */
export const THROUGHPUT_LEDGER_TAIL_MAX_BYTES = 16 * 1024;
/** The ledger tail's default line count (the daily-brief pattern). */
export const THROUGHPUT_LEDGER_TAIL_LINES = 20;
/** The window default: the report date, one day. */
export const THROUGHPUT_DEFAULT_WINDOW_DAYS = 1;
/** A step unmoved for longer than this is stalled (default). */
export const THROUGHPUT_DEFAULT_STALLED_AFTER_MS = 2 * 60 * 60 * 1000;

export type JsonObject = Record<string, unknown>;

function isPlainObject(v: unknown): v is JsonObject {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === "string" && v !== "";
}

/** The standard project config (mechanics §3): inlined by the
 * launcher; the workflow never reads agentts.project.json itself. */
export interface ThroughputReportProjectConfig {
  linearProject: string;
  repo: string;
  stateDir: string;
  roster?: Record<string, string>;
  thresholds?: Record<string, number>;
  workDir: string;
  resumeDir?: string;
}

/** One ledger entry as 247 reads it (the fields the derivation
 * needs; a collected record is never an entry — see
 * parseLedgerEntries). */
export interface LedgerEntryLite {
  runId: string;
  workflow: string;
  status: string;
  startedAt: string | null;
  finishedAt: string | null;
  wallMs: number | null;
  gateHoldMs: number | null;
  tokensTotal: number | null;
  error: string | null;
}

/** One audit baselines metric, as read from the baselines file
 * (BRA-166 shape: <workflow>::wallMs / <workflow>::tokens). */
export interface AuditBaselineMetric {
  unit: string;
  kind: string;
  baseline: number;
  threshold: number;
  multiple: number;
}

/** One per-workflow audit observation (the audit's rule,
 * reimplemented here — 247 reads the audit's FILES, never
 * imports the audit module): the median active wall over the
 * last 5 done runs, plus the baseline/threshold when the
 * baselines file carries the workflow's wallMs metric. */
export interface ThroughputAuditObservation {
  workflow: string;
  doneRuns: number;
  failedRuns: number;
  wallMedianMs: number | null;
  wallRuns: number;
  tokenMedianMs: number | null;
  tokenRuns: number;
  baselineMs: number | null;
  thresholdMs: number | null;
  baselineStatus: "present" | "no-baseline";
}

/** One per-item line in the throughput report. */
export interface ThroughputItemLine {
  issue: string;
  title: string;
  status: string;
  /** Completed verified work, the Director's way: a done ledger
   * run names the item in the window AND a matched merge report
   * has verdict "merged". */
  counted: boolean;
  landed: boolean;
  landedAt: string | null;
  /** The copy creation time (the pickup anchor — manifest
   * `copiedAt`, or the copy dir mtime fallback). Null when no copy
   * could be resolved for the item. */
  pickup: string | null;
  /** Which anchor the pickup came from ("manifest" | "mtime"),
   * null when no pickup could be resolved. */
  pickupSource: "manifest" | "mtime" | null;
  pickupToLandedMs: number | null;
  pickupToLandedUnknownReason?: string;
  verifyMs: number | null;
  verifyUnknownReason?: string;
  /** The merge report's typecheck.passed (null when no merge
   * report matched, or its typecheck carries no boolean). */
  typecheckPassed: boolean | null;
  closeMs: number | null;
  closeUnknownReason?: string;
  buildMs: number | null;
  buildUnknownReason?: string;
}

/** A failed run in the window, named for the cost-of-a-kill. */
export interface ThroughputFailedRun {
  runId: string;
  workflow: string;
  wallMs: number | null;
  tokens: number | null;
}

/** The totals of the throughput report. */
export interface ThroughputTotals {
  itemsInWindow: number;
  tasksCompleted: number;
  landings: number;
  medianPickupToLandedMs: number | null;
  medianVerifyMs: number | null;
  doneRuns: number;
  failedRuns: ThroughputFailedRun[];
  /** Sum of active wall over failed runs with a known wall time;
   * 0 when there are no failed runs; null when failed runs exist
   * but none has a known wall time. */
  killWallMsTotal: number | null;
  /** Sum of tokens over failed runs that reported them; null when
   * no failed run reported tokens (including zero failed runs). */
  killTokensTotal: number | null;
  skippedLedgerLines: number;
  collectedRecords: number;
  undatedRuns: number;
}

/** One stalled step, as a number. */
export interface ThroughputStalledStep {
  issue: string;
  status: string;
  stalledForMs: number;
  lastMovedAt: string;
}

/** One missing source, with the reason named. */
export interface ThroughputMissingSource {
  source: string;
  reason: string;
}

/** One queue entry awaiting Quality ("pending_qa" — verification done,
 * the verdict outstanding). Counted as pending, shown as awaiting
 * Quality — NOT landed, NOT stalled. */
export interface ThroughputPendingQa {
  issue: string;
  title: string;
  readyAt: string | null;
}

/** The dated throughput report file (throughput-YYYY-MM-DD.json)
 * — the shape the daily-brief aggregate validates and reads. */
export interface ThroughputReportFile {
  date: string;
  windowDays: number;
  windowStart: string;
  windowEnd: string;
  generatedAt: string;
  items: ThroughputItemLine[];
  totals: ThroughputTotals;
  stalled: ThroughputStalledStep[];
  /** Queue entries skipped-with-reason (an out-of-vocabulary
   * status) ride here as missing sources, one per skipped entry
   * (`queue:<issue>`), so the skip is named, never silent. */
  missing: ThroughputMissingSource[];
  /** Queue entries awaiting Quality, in file order. */
  pendingQa: ThroughputPendingQa[];
  audit: ThroughputAuditObservation[];
  machineDown: boolean;
  machineDownReason?: string;
  serverHealth: { checked: boolean; ok: boolean; reason?: string };
  knownLimit: string;
}

/** The section of the throughput report the daily-brief aggregate
 * renders — the validated shape, counted the Director's way. */
export interface ThroughputSection {
  date: string;
  windowDays: number;
  tasksCompleted: number;
  landings: number;
  itemsInWindow: number;
  medianPickupToLandedMs: number | null;
  medianVerifyMs: number | null;
  killWallMsTotal: number | null;
  killTokensTotal: number | null;
  stalled: ThroughputStalledStep[];
  missing: ThroughputMissingSource[];
  /** Queue entries awaiting Quality, in file order. */
  pendingQa: ThroughputPendingQa[];
  machineDown: boolean;
}

export interface ThroughputReportRunInput {
  /** e.g. "BRA-247". */
  reportId: string;
  /** The report's date (YYYY-MM-DD) — never today inferred from
   * the clock. */
  date: string;
  /** Days back from the report date the window covers (default 1). */
  windowDays?: number;
  /** The dated throughput report's path, e.g.
   * <reportsDir>/throughput-YYYY-MM-DD.json. */
  reportPath: string;
  /** Absolute path to the queue file. */
  queuePath: string;
  /** Merge-report file paths, one per landed item, in time order
   * (the last match wins when several match one item). */
  mergeReportPaths?: string[];
  /** How many ledger lines the tail reads (default 20). */
  ledgerTailLines?: number;
  /** The production worker-server URL for the /health check
   * (machine-down). Absent: the check is skipped and logged. */
  serverUrl?: string;
  /** A step unmoved for longer than this is stalled (default 2h). */
  stalledAfterMs?: number;
  dryRun?: boolean;
  /** Present when the run is cancellable (the cancel check reads
   * the live flag from stateDir/queue.json). */
  runId?: string;
  /** Caller-supplied now (ISO), for tests and for stalled ages. */
  now?: string;
  bunPath?: string;
}

export interface ThroughputReportInput {
  project: ThroughputReportProjectConfig;
  run: ThroughputReportRunInput;
  /** The driving session — required, never assumed from the
   * launcher (BRA-211). Informational until Phase 2. */
  owner: string;
  launchedBy?: string;
}

export interface ThroughputReport {
  reportId: string;
  verdict: "reported" | "dry-run" | "failed";
  dryRun: boolean;
  owner: string;
  launchedBy?: string;
  cancelChecked: boolean;
  cancelled: boolean;
  date: string;
  windowDays: number;
  reportPath?: string;
  items: ThroughputItemLine[];
  totals: ThroughputTotals;
  stalled: ThroughputStalledStep[];
  missing: ThroughputMissingSource[];
  machineDown: boolean;
  notes: string[];
  knownLimit: string;
}

/** Validate the run input. Pure — returns the error strings (empty
 * when valid), each naming the missing or malformed field. The
 * entry converts these into a refused report; nothing throws for
 * bad input. A null/absent run is an error here too, but the entry
 * guards it first (never dereferenced). */
export function validateThroughputReportInput(input: unknown): string[] {
  const errors: string[] = [];
  if (!isPlainObject(input)) return ["throughput-report: input is not an object"];
  const project = (input as JsonObject).project;
  const run = (input as JsonObject).run;
  if (!isPlainObject(project)) errors.push("throughput-report: input has no project object");
  else {
    const p = project as JsonObject;
    for (const f of ["linearProject", "repo", "stateDir", "workDir"]) {
      if (!isNonEmptyString(p[f])) errors.push("throughput-report: project has no " + f + " string");
    }
  }
  if (!isPlainObject(run)) {
    errors.push("throughput-report: input has no run object");
    return errors;
  }
  const r = run as JsonObject;
  if (!isNonEmptyString(r.reportId)) errors.push("throughput-report: run has no reportId string");
  if (typeof r.date !== "string" || !isValidDateString(r.date)) {
    errors.push("throughput-report: run.date must be a valid YYYY-MM-DD date");
  }
  if (r.windowDays !== undefined && (typeof r.windowDays !== "number" || !Number.isInteger(r.windowDays) || r.windowDays < 1)) {
    errors.push("throughput-report: run.windowDays must be a positive integer when present");
  }
  if (!isNonEmptyString(r.reportPath)) errors.push("throughput-report: run has no reportPath string");
  if (!isNonEmptyString(r.queuePath)) errors.push("throughput-report: run has no queuePath string");
  if (r.mergeReportPaths !== undefined) {
    if (!Array.isArray(r.mergeReportPaths) || r.mergeReportPaths.some((p) => !isNonEmptyString(p))) {
      errors.push("throughput-report: run.mergeReportPaths must be an array of non-empty strings when present");
    }
  }
  if (r.ledgerTailLines !== undefined && (typeof r.ledgerTailLines !== "number" || !Number.isInteger(r.ledgerTailLines) || r.ledgerTailLines < 1)) {
    errors.push("throughput-report: run.ledgerTailLines must be a positive integer when present");
  }
  if (r.serverUrl !== undefined && !isNonEmptyString(r.serverUrl)) {
    errors.push("throughput-report: run.serverUrl must be a non-empty string when present");
  }
  if (r.stalledAfterMs !== undefined && (typeof r.stalledAfterMs !== "number" || r.stalledAfterMs < 0)) {
    errors.push("throughput-report: run.stalledAfterMs must be a non-negative number when present");
  }
  if (r.dryRun !== undefined && typeof r.dryRun !== "boolean") {
    errors.push("throughput-report: run.dryRun must be a boolean when present");
  }
  if (r.runId !== undefined && typeof r.runId !== "string") {
    errors.push("throughput-report: run.runId must be a string when present");
  }
  if (r.now !== undefined && typeof r.now !== "string") {
    errors.push("throughput-report: run.now must be a string when present");
  }
  if (!isNonEmptyString((input as JsonObject).owner)) {
    errors.push("throughput-report: input has no owner string — the owner is the driving session, never assumed from the launcher");
  }
  return errors;
}

/** Normalize an issue key / runId token for matching: lowercase,
 * non-alphanumerics stripped. "BRA-261/262/263" -> "bra261262263";
 * "BRA-274" -> "bra274". Pure. */
export function normalizeIssueKey(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** The runId's middle key: split on "-", drop a leading "run"
 * segment, then consume the issue-key-shaped segments — the first
 * matching `bra<digits>[letter]`, then any number of pure-digit
 * segments (a multi-issue run) — and normalize the join.
 * "run-bra274-accept-real" -> "bra274";
 * "run-bra261-262-263-accept-real" -> "bra261262263";
 * "run-bra210c-accept-real" -> "bra210c" (NOT "bra210" — the middle
 * key is one token, never a prefix); "run-bra301-build" -> "bra301"
 * (the suffix is ignored without an enumerated list). A runId with
 * no issue-key-shaped segment ("loop-fix-1") yields "", which
 * matches nothing. Pure. */
export function runItemKey(runId: string): string {
  const parts = runId.split("-").filter((p) => p !== "");
  if (parts[0] === "run") parts.shift();
  const key: string[] = [];
  for (const p of parts) {
    if (key.length === 0 ? /^bra\d+[a-z]?$/i.test(p) : /^\d+$/.test(p)) key.push(p);
    else break;
  }
  return normalizeIssueKey(key.join("-"));
}

/** The median of a number list (the audit's rule, BRA-166).
 * Null on an empty list. Pure. */
export function median(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Active wall time of a ledger entry: wallMs minus gateHoldMs
 * when both are known, wallMs when the gate hold is unknown, null
 * when the wall time is unknown. Gate-hold time is human waiting,
 * not workflow slowness (the audit's rule, BRA-166). Pure. */
export function activeWallMs(e: LedgerEntryLite): number | null {
  if (typeof e.wallMs !== "number") return null;
  return e.wallMs - (typeof e.gateHoldMs === "number" ? e.gateHoldMs : 0);
}

/** Parse ledger tail lines into entries. Pure. A line is an entry
 * when it parses as a JSON object with runId + workflow strings;
 * a `collected` record (kind "collected", GC's record) is counted
 * separately and never returned as an entry; any other unparsable
 * or wrong-shaped line is skipped and counted. The ledger's own
 * rule: a corrupt line is skipped on load, never fatal. */
export function parseLedgerEntries(text: string): { entries: LedgerEntryLite[]; skipped: number; collected: number } {
  const entries: LedgerEntryLite[] = [];
  let skipped = 0;
  let collected = 0;
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    let v: unknown;
    try {
      v = JSON.parse(line) as unknown;
    } catch {
      skipped++;
      continue;
    }
    if (!isPlainObject(v) || !isNonEmptyString(v.runId) || !isNonEmptyString(v.workflow)) {
      skipped++;
      continue;
    }
    if (v.kind === "collected" || v.status === "collected") {
      collected++;
      continue;
    }
    if (v.status !== "done" && v.status !== "failed") {
      skipped++;
      continue;
    }
    entries.push({
      runId: v.runId as string,
      workflow: v.workflow as string,
      status: v.status as string,
      startedAt: typeof v.startedAt === "string" ? (v.startedAt as string) : null,
      finishedAt: typeof v.finishedAt === "string" ? (v.finishedAt as string) : null,
      wallMs: typeof v.wallMs === "number" ? (v.wallMs as number) : null,
      gateHoldMs: typeof v.gateHoldMs === "number" ? (v.gateHoldMs as number) : null,
      tokensTotal: isPlainObject(v.tokens) && typeof (v.tokens as JsonObject).total === "number" ? ((v.tokens as JsonObject).total as number) : null,
      error: typeof v.error === "string" ? (v.error as string) : null,
    });
  }
  return { entries, skipped, collected };
}

/** Parse the audit baselines file's text. Pure. Missing is handled
 * by the caller (a missing file is NO-BASELINE, not corrupt). A
 * file that parses but is not a baselines file (wrong version, no
 * metrics object, a metric without numeric baseline/threshold) is
 * corrupt — reported, never parsed past (the audit fails loudly
 * on one). */
export function parseBaselinesFile(text: string): { kind: "ok"; metrics: Record<string, AuditBaselineMetric> } | { kind: "corrupt"; reason: string } {
  let v: unknown;
  try {
    v = JSON.parse(text) as unknown;
  } catch (e) {
    return { kind: "corrupt", reason: "baselines file is unparsable JSON: " + (e as Error).message.slice(0, 200) };
  }
  if (!isPlainObject(v)) return { kind: "corrupt", reason: "baselines file is not a JSON object" };
  if (v.version !== 1) return { kind: "corrupt", reason: "baselines file version is not 1 (got " + JSON.stringify(v.version) + ")" };
  if (!isPlainObject(v.metrics)) return { kind: "corrupt", reason: "baselines file has no metrics object" };
  const metrics: Record<string, AuditBaselineMetric> = {};
  for (const [id, m] of Object.entries(v.metrics as JsonObject)) {
    if (!isPlainObject(m) || typeof m.baseline !== "number" || typeof m.threshold !== "number") {
      return { kind: "corrupt", reason: "baselines metric " + JSON.stringify(id) + " has no numeric baseline/threshold" };
    }
    metrics[id] = {
      unit: typeof m.unit === "string" ? (m.unit as string) : "",
      kind: typeof m.kind === "string" ? (m.kind as string) : "",
      baseline: m.baseline as number,
      threshold: m.threshold as number,
      multiple: typeof m.multiple === "number" ? (m.multiple as number) : 0,
    };
  }
  return { kind: "ok", metrics };
}

/** One workflow's wall observation (the audit's rule, BRA-166):
 * the median active wall over the last 5 done runs, plus the
 * token median over done runs that reported tokens. Only DONE
 * runs feed a median. Pure. */
export function observeWorkflowWall(
  entries: LedgerEntryLite[],
  workflow: string,
  window: number = 5,
): { doneRuns: number; failedRuns: number; wallMedianMs: number | null; wallRuns: number; tokenMedianMs: number | null; tokenRuns: number } {
  // Counts run over every supplied entry for the workflow; the
  // medians run over the LAST `window` DONE runs (the audit's rule:
  // median of the last 5 done runs — a failed run must not push a
  // done run out of the window).
  const mine = entries.filter((e) => e.workflow === workflow);
  const done = mine.filter((e) => e.status === "done");
  const recent = done.slice(-window);
  const walls = recent.map(activeWallMs).filter((w): w is number => w !== null);
  const tokens = recent.map((e) => e.tokensTotal).filter((t): t is number => typeof t === "number");
  return {
    doneRuns: done.length,
    failedRuns: mine.filter((e) => e.status === "failed").length,
    wallMedianMs: median(walls),
    wallRuns: walls.length,
    tokenMedianMs: median(tokens),
    tokenRuns: tokens.length,
  };
}

/** A parsed merge report, as 247 reads it: the fields the verify
 * join needs. Pure — the entry validates the parsed JSON into this
 * shape (a report without them is missing-with-reason, never a
 * refusal). */
export interface MergeReportSummary {
  mergeId: string;
  verdict: string;
  suiteElapsedMs: number | null;
  typecheckPassed: boolean | null;
  sectionsRan: number | null;
  totalOk: number | null;
}

/** Validate a parsed merge report JSON into the summary shape.
 * Pure — returns null when the JSON is not a merge report (no
 * mergeId string, no verdict string). */
export function parseMergeReport(value: unknown): MergeReportSummary | null {
  if (!isPlainObject(value)) return null;
  if (!isNonEmptyString(value.mergeId) || !isNonEmptyString(value.verdict)) return null;
  const suite = isPlainObject(value.suite) ? (value.suite as JsonObject) : null;
  const typecheck = isPlainObject(value.typecheck) ? (value.typecheck as JsonObject) : null;
  return {
    mergeId: value.mergeId as string,
    verdict: value.verdict as string,
    suiteElapsedMs: suite !== null && typeof suite.elapsedMs === "number" ? (suite.elapsedMs as number) : null,
    typecheckPassed: typecheck !== null && typeof typecheck.passed === "boolean" ? (typecheck.passed as boolean) : null,
    sectionsRan: suite !== null && typeof suite.sectionsRan === "number" ? (suite.sectionsRan as number) : null,
    totalOk: suite !== null && typeof suite.totalOk === "number" ? (suite.totalOk as number) : null,
  };
}

/** The close time recorded in a queue entry's notes, when the
 * notes record it: `closed <ISO timestamp>` (or `close <ISO
 * timestamp>`). The live file's notes say "closed in Linear
 * 05:28 PST" (no ISO timestamp), so those close times are
 * unknown — the notes are free text and the workflow never
 * guesses a time from them. Pure. */
export function closeTimeFromNotes(notes: string): string | null {
  const m = /\bclosed?\s+(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)/i.exec(notes);
  if (!m) return null;
  const d = new Date(m[1]);
  return Number.isNaN(d.getTime()) ? null : m[1];
}

/** The window bounds for a report date + window days (UTC).
 * Pure. */
export function windowBounds(date: string, windowDays: number): { start: string; end: string } {
  // The window covers the report date and the (windowDays - 1)
  // days before it: [date - (windowDays - 1), date + 1). A 1-day
  // window is the report date alone; a 7-day window ends the day
  // after the report date and starts 6 days before it.
  const dayMs = 24 * 60 * 60 * 1000;
  const start = new Date(new Date(date + "T00:00:00Z").getTime() - (windowDays - 1) * dayMs);
  const end = new Date(start.getTime() + windowDays * dayMs);
  return { start: start.toISOString(), end: end.toISOString() };
}

/** One item's pickup (the copy creation time). Pure data — the
 * entry resolves it per item from the queue entry's copies and
 * passes the map into deriveThroughput. */
export interface ItemPickup {
  /** The copy creation time (manifest `copiedAt`, or the copy dir
   * mtime fallback). Null when no copy could be resolved. */
  pickup: string | null;
  /** Which anchor the pickup came from, null when unresolved. */
  source: "manifest" | "mtime" | null;
  /** Why the pickup is unknown, when it is (naming the copy
   * paths that failed). */
  reason?: string;
}

/** The copy manifest's file name (record-copy-manifest.sh writes
 * `<copy>/.agentts-copy-manifest.json`). */
export const COPY_MANIFEST_NAME = ".agentts-copy-manifest.json";

/** Extract the copy creation time from a copy manifest's text.
 * Pure — returns the copiedAt ISO, or null with the reason the
 * manifest carries no usable time. This pins the manifest contract
 * for tests; the trap script (copyCreatedScript) implements the
 * same contract in python in-shell, because the manifest (~167KB
 * for a 1,297-file copy) is far over the trap bound and must never
 * be read whole. */
export function parseCopyManifestCopiedAt(text: string): { copiedAt: string | null; reason?: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch (e) {
    return { copiedAt: null, reason: "manifest is unparsable JSON: " + (e as Error).message.slice(0, 200) };
  }
  if (!isPlainObject(parsed)) return { copiedAt: null, reason: "manifest is not a JSON object" };
  const copiedAt = (parsed as JsonObject).copiedAt;
  if (typeof copiedAt !== "string" || copiedAt === "") return { copiedAt: null, reason: "manifest has no copiedAt string" };
  const d = new Date(copiedAt);
  if (Number.isNaN(d.getTime())) return { copiedAt: null, reason: "manifest copiedAt is not a valid timestamp: " + JSON.stringify(copiedAt) };
  return { copiedAt };
}

/** The copy-created script: print one `CREATED <iso> <source>`
 * line for a copy dir — `<iso>` from the copy's manifest
 * `copiedAt` (source "manifest"), else the copy dir's mtime
 * (source "mtime"). A manifest that is present but unusable rides
 * as a trailing note (`CREATED <iso> mtime <note>`). A `~`-prefixed
 * path is expanded to the home dir. Exit codes: 0 = resolved;
 * 2 = the copy dir is missing (`CREATED-MISSING <path>`); 1 =
 * unreadable (`CREATED-ERROR <reason>`). Pure. The manifest is
 * never printed — only its copiedAt crosses the trap boundary. */
export function copyCreatedScript(copyPath: string): string {
  const py = [
    "import os, sys, json",
    "from datetime import datetime, timezone",
    "p = os.path.expanduser(sys.argv[1])",
    "if not os.path.isdir(p):",
    "    print('CREATED-MISSING ' + p)",
    "    raise SystemExit(2)",
    "note = None",
    "try:",
    "    with open(os.path.join(p, '" + COPY_MANIFEST_NAME + "'), 'r', encoding='utf-8') as f:",
    "        m = json.load(f)",
    "    c = m.get('copiedAt') if isinstance(m, dict) else None",
    "    if isinstance(c, str) and c != '':",
    "        d = datetime.fromisoformat(c.replace('Z', '+00:00'))",
    "        print('CREATED ' + d.astimezone(timezone.utc).isoformat() + ' manifest')",
    "        raise SystemExit(0)",
    "    note = 'manifest has no copiedAt string'",
    "except FileNotFoundError:",
    "    note = None",
    "except (OSError, ValueError, json.JSONDecodeError) as e:",
    "    note = 'manifest unusable: ' + str(e)[:120]",
    "try:",
    "    mt = os.stat(p).st_mtime",
    "    iso = datetime.fromtimestamp(mt, tz=timezone.utc).isoformat()",
    "    print('CREATED ' + iso + ' mtime' + (' ' + note if note else ''))",
    "    raise SystemExit(0)",
    "except OSError as e:",
    "    print('CREATED-ERROR ' + str(e)[:200])",
    "    raise SystemExit(1)",
  ];
  return (
    "python3 - " +
    shellQuote(copyPath) +
    " <<'THROUGHPUT_CREATED_PY'\n" +
    py.join("\n") +
    "\nTHROUGHPUT_CREATED_PY"
  );
}

/** Parse a copy-created trap's stdout. Throws loudly on a
 * malformed line — a read that returns something unparseable is
 * a broken trap, never a silent empty pickup. Pure. */
export function parseCopyCreated(text: string): { createdAt: string; source: "manifest" | "mtime"; note?: string } {
  const line = (text.split("\n")[0] ?? "").trim();
  const m = /^CREATED (\S+) (manifest|mtime)(?: (.*))?$/.exec(line);
  if (!m) throw new Error("throughput-report: copy-created output is not a CREATED line: " + JSON.stringify(line.slice(0, 200)));
  const d = new Date(m[1]);
  if (Number.isNaN(d.getTime())) throw new Error("throughput-report: copy-created time is not a valid timestamp: " + JSON.stringify(m[1]));
  return { createdAt: m[1], source: m[2] as "manifest" | "mtime", ...(m[3] !== undefined && m[3] !== "" ? { note: m[3] } : {}) };
}

/** Derive the throughput report from the validated sources. Pure
 * — every rule is deterministic from its arguments; every number
 * whose source is absent is null with the reason named, never
 * zero, never guessed. */
export function deriveThroughput(args: {
  date: string;
  windowDays: number;
  now: string;
  /** Ledger entries from the tail (any date — the window filter
   * applies here). */
  ledgerEntries: LedgerEntryLite[];
  ledgerSkippedLines: number;
  ledgerCollected: number;
  ledgerMissing: boolean;
  ledgerTailIncomplete: boolean;
  ledgerTailPrinted: number;
  ledgerTailTotal: number;
  /** Queue items (empty when the queue file is missing). An entry
   * with status "pending_qa" is in here — counted as pending,
   * shown as awaiting Quality (the `pendingQa` list), NOT landed, NOT
   * stalled. An entry skipped-with-reason never reaches this list
   * (it rides `queueSkipped` instead). */
  queueItems: LandQueueEntry[];
  /** Queue entries skipped-with-reason (an out-of-vocabulary
   * status or a missing title only — see validateQueueFileForRead).
   * Each rides the report's missing sources as `queue:<issue>`,
   * named, never silently dropped. */
  queueSkipped?: QueueEntrySkip[];
  /** The queue file's top-level `updated` timestamp (null when
   * the file is missing or carries none). */
  queueUpdated: string | null;
  queueMissing: boolean;
  /** Merge reports, in caller order (the last match wins). */
  mergeReports: MergeReportSummary[];
  mergeReportMissing: { path: string; reason: string }[];
  /** The audit baselines (null when the file is missing or
   * corrupt — the reason rides `baselinesMissingReason`). */
  baselines: Record<string, AuditBaselineMetric> | null;
  baselinesMissingReason: string | null;
  /** The /health outcome (checked false when no serverUrl was
   * supplied). */
  serverHealth: { checked: boolean; ok: boolean; reason?: string };
  /** The pickup per item (copy creation time — manifest
   * `copiedAt`, or the copy dir mtime fallback), keyed by the
   * queue entry's issue. An item with no map entry has no copy
   * recorded and its pickup is unknown. */
  pickups: Map<string, ItemPickup>;
  stalledAfterMs: number;
}): ThroughputReportFile {
  const { start, end } = windowBounds(args.date, args.windowDays);
  const startMs = new Date(start).getTime();
  const endMs = new Date(end).getTime();
  const nowMs = new Date(args.now).getTime();
  const inWindow = (iso: string | null): boolean => {
    if (iso === null) return false;
    const t = new Date(iso).getTime();
    return !Number.isNaN(t) && t >= startMs && t < endMs;
  };
  const missing: ThroughputMissingSource[] = [];
  if (args.ledgerMissing) missing.push({ source: "ledger", reason: "ledger file not found — no runs counted" });
  if (args.ledgerTailIncomplete) {
    missing.push({
      source: "ledger-tail",
      reason: "ledger tail covers the last " + args.ledgerTailPrinted + " of " + args.ledgerTailTotal + " lines — runs older than the tail are not counted",
    });
  }
  if (args.baselinesMissingReason !== null) {
    missing.push({ source: "audit-baselines", reason: args.baselinesMissingReason });
  }
  if (args.queueMissing) missing.push({ source: "queue", reason: "queue file not found — no per-item lines" });
  for (const s of args.queueSkipped ?? []) {
    missing.push({ source: "queue:" + s.issue, reason: s.reason + " — entry skipped, not counted" });
  }
  for (const m of args.mergeReportMissing) missing.push({ source: "merge-report:" + m.path, reason: m.reason });

  // The window's runs: startedAt inside [start, end). Undated
  // runs (no startedAt) are excluded from window quantities and
  // counted, never silently dropped.
  const windowRuns = args.ledgerEntries.filter((e) => inWindow(e.startedAt));
  const undatedRuns = args.ledgerEntries.filter((e) => e.startedAt === null).length;
  const doneRuns = windowRuns.filter((e) => e.status === "done");
  const failedRuns = windowRuns.filter((e) => e.status === "failed");

  // Merge reports, keyed by normalized issue: a report belongs to
  // an item when the report's mergeId, normalized, CONTAINS the
  // item's normalized issue key. The last match in caller order
  // wins.
  const reportFor = (issue: string): MergeReportSummary | null => {
    const key = normalizeIssueKey(issue);
    let found: MergeReportSummary | null = null;
    for (const r of args.mergeReports) {
      if (normalizeIssueKey(r.mergeId).includes(key)) found = r;
    }
    return found;
  };
  const runsNaming = (issue: string): LedgerEntryLite[] => {
    const key = normalizeIssueKey(issue);
    return windowRuns.filter((e) => runItemKey(e.runId) === key);
  };

  const items: ThroughputItemLine[] = [];
  for (const entry of args.queueItems) {
    const issue = entry.issue;
    const itemRuns = runsNaming(issue);
    const doneNaming = itemRuns.filter((e) => e.status === "done");
    const landedAt = typeof entry.landed_at === "string" ? entry.landed_at : null;
    const landed = landedAt !== null && inWindow(landedAt);
    const landedEver = landedAt !== null;
    // Pickup: the COPY CREATION TIME (Director ruling, Nov 22
    // ~01:46 PST) — the manifest `copiedAt`, or the copy dir mtime
    // fallback, as resolved by the entry and passed in as the
    // pickups map. The ledger's earliest startedAt is NOT the
    // pickup: it drops the setup lag the standing latency keeps.
    // An item with no copy recorded has an unknown pickup; an item
    // whose copies could not be resolved names the failure.
    const pickupEntry = args.pickups.get(issue);
    const pickup = pickupEntry?.pickup ?? null;
    const pickupSource = pickupEntry?.source ?? null;
    let pickupToLandedMs: number | null = null;
    let pickupToLandedUnknownReason: string | undefined;
    if (pickup === null) {
      pickupToLandedUnknownReason = pickupEntry?.reason ?? "no copy recorded for this item — pickup unknown";
    } else if (!landedEver) {
      pickupToLandedUnknownReason = "item has not landed";
    } else {
      const p = new Date(pickup).getTime();
      const l = new Date(landedAt as string).getTime();
      if (Number.isNaN(p) || Number.isNaN(l)) pickupToLandedUnknownReason = "pickup or landed time is not a valid timestamp";
      else pickupToLandedMs = l - p;
    }
    const report = reportFor(issue);
    const verifyMs = report !== null ? report.suiteElapsedMs : null;
    const verifyUnknownReason =
      report === null
        ? "no merge report supplied for this item"
        : report.suiteElapsedMs === null
          ? "merge report " + report.mergeId + " has no suite.elapsedMs"
          : undefined;
    const typecheckPassed = report !== null ? report.typecheckPassed : null;
    const counted = doneNaming.length > 0 && report !== null && report.verdict === "merged";
    // Close: `closed <ISO>` in the notes, else unknown.
    const notes = typeof entry.notes === "string" ? entry.notes : "";
    const closedAt = closeTimeFromNotes(notes);
    let closeMs: number | null = null;
    let closeUnknownReason: string | undefined;
    if (closedAt === null) {
      closeUnknownReason = "no close time recorded in the queue notes";
    } else if (!landedEver) {
      closeUnknownReason = "close time recorded but the item has not landed";
    } else {
      const c = new Date(closedAt).getTime();
      const l = new Date(landedAt as string).getTime();
      if (Number.isNaN(c) || Number.isNaN(l)) closeUnknownReason = "close or landed time is not a valid timestamp";
      else closeMs = c - l;
    }
    // Build: the sum of active wall over the item's done runs in
    // the window (only done runs feed a time measure).
    const buildWalls = doneNaming.map(activeWallMs).filter((w): w is number => w !== null);
    const buildMs = buildWalls.length > 0 ? buildWalls.reduce((a, b) => a + b, 0) : null;
    const buildUnknownReason =
      doneNaming.length === 0
        ? "no done run names this item in the window"
        : buildWalls.length < doneNaming.length
          ? "some done runs naming this item have no known wall time (" + buildWalls.length + " of " + doneNaming.length + " known)"
          : undefined;
    items.push({
      issue,
      title: typeof entry.title === "string" ? entry.title : "",
      status: typeof entry.status === "string" ? entry.status : "",
      counted,
      landed,
      landedAt,
      pickup,
      pickupSource,
      pickupToLandedMs,
      pickupToLandedUnknownReason,
      verifyMs,
      verifyUnknownReason,
      typecheckPassed,
      closeMs,
      closeUnknownReason,
      buildMs,
      buildUnknownReason,
    });
  }

  // Totals, counted the Director's way.
  const itemsInWindow = items.filter((i) => {
    const landedInWindow = i.landed;
    const namedInWindow = runsNaming(i.issue).length > 0;
    return landedInWindow || namedInWindow;
  }).length;
  const tasksCompleted = items.filter((i) => i.counted).length;
  const landings = items.filter((i) => i.landed).length;
  const pickupKnown = items.map((i) => i.pickupToLandedMs).filter((v): v is number => v !== null);
  const verifyKnown = items.map((i) => i.verifyMs).filter((v): v is number => v !== null);
  const failedList: ThroughputFailedRun[] = failedRuns.map((e) => ({
    runId: e.runId,
    workflow: e.workflow,
    wallMs: activeWallMs(e),
    tokens: e.tokensTotal,
  }));
  const killWalls = failedList.map((f) => f.wallMs).filter((w): w is number => w !== null);
  const killWallMsTotal = failedList.length === 0 ? 0 : killWalls.length > 0 ? killWalls.reduce((a, b) => a + b, 0) : null;
  const killTokens = failedList.map((f) => f.tokens).filter((t): t is number => t !== null);
  const killTokensTotal = killTokens.length > 0 ? killTokens.reduce((a, b) => a + b, 0) : null;
  const totals: ThroughputTotals = {
    itemsInWindow,
    tasksCompleted,
    landings,
    medianPickupToLandedMs: median(pickupKnown),
    medianVerifyMs: median(verifyKnown),
    doneRuns: doneRuns.length,
    failedRuns: failedList,
    killWallMsTotal,
    killTokensTotal,
    skippedLedgerLines: args.ledgerSkippedLines,
    collectedRecords: args.ledgerCollected,
    undatedRuns,
  };

  // Stalled: a non-landed item whose last movement (ready_at, else
  // the queue file's updated timestamp) is older than
  // stalledAfterMs before now. The status is named — a paused item
  // is a deliberate hold, not a surprise.
  const stalled: ThroughputStalledStep[] = [];
  for (const entry of args.queueItems) {
    const status = typeof entry.status === "string" ? entry.status : "";
    if (status !== "ready" && status !== "blocked" && status !== "paused") continue;
    const lastMovedAt = typeof entry.ready_at === "string" && entry.ready_at !== "" ? entry.ready_at : args.queueUpdated;
    if (lastMovedAt === null) continue;
    const lastMs = new Date(lastMovedAt).getTime();
    if (Number.isNaN(lastMs)) continue;
    if (nowMs - lastMs > args.stalledAfterMs) {
      stalled.push({ issue: entry.issue, status, stalledForMs: nowMs - lastMs, lastMovedAt });
    }
  }

  // Audit observations: one per workflow with done runs in the
  // window (the audit's rule — median of the last 5 done runs,
  // active wall). The baseline/threshold ride the baselines file
  // when it carries the workflow's wallMs metric.
  const audit: ThroughputAuditObservation[] = [];  const workflows = [...new Set(doneRuns.map((e) => e.workflow))].sort();
  for (const workflow of workflows) {
    const obs = observeWorkflowWall(args.ledgerEntries, workflow, 5);
    const metric = args.baselines !== null ? args.baselines[workflow + "::wallMs"] : undefined;
    audit.push({
      workflow,
      doneRuns: obs.doneRuns,
      failedRuns: obs.failedRuns,
      wallMedianMs: obs.wallMedianMs,
      wallRuns: obs.wallRuns,
      tokenMedianMs: obs.tokenMedianMs,
      tokenRuns: obs.tokenRuns,
      baselineMs: metric !== undefined ? metric.baseline : null,
      thresholdMs: metric !== undefined ? metric.threshold : null,
      baselineStatus: metric !== undefined ? "present" : "no-baseline",
    });
  }

  // Machine-down: no new runs in the window AND the production
  // server is down. A quiet window with the server up is not
  // machine-down — it is a quiet window, named as one. No
  // serverUrl means the check was skipped (server state unknown).
  let machineDown = false;
  let machineDownReason: string | undefined;
  if (windowRuns.length === 0 && args.serverHealth.checked && !args.serverHealth.ok) {
    machineDown = true;
    machineDownReason = "no new runs in the window and the production server is down (" + (args.serverHealth.reason ?? "/health did not answer ok") + ") — throughput zero";
  } else if (windowRuns.length === 0 && !args.serverHealth.checked) {
    machineDownReason = "no new runs in the window; no serverUrl supplied — machine-down check skipped (server state unknown)";
  } else if (windowRuns.length === 0) {
    machineDownReason = "no new runs in the window; the production server answers /health — a quiet window, not a down machine";
  }

  // Awaiting Quality: a "pending_qa" entry is in flight, not landed
  // and not stalled — verification done, Quality's verdict outstanding
  // (Landing ruling, Nov 22 ~03:38 PST). It is counted as pending and
  // shown as awaiting Quality. The stalled rule above already excludes
  // it (ready/blocked/paused only); the item line carries its
  // status, so it is never mistaken for a landing.
  const pendingQa: ThroughputPendingQa[] = args.queueItems
    .filter((entry) => entry.status === "pending_qa")
    .map((entry) => ({
      issue: entry.issue,
      title: typeof entry.title === "string" ? entry.title : "",
      readyAt: typeof entry.ready_at === "string" ? entry.ready_at : null,
    }));

  return {
    date: args.date,
    windowDays: args.windowDays,
    windowStart: start,
    windowEnd: end,
    generatedAt: args.now,
    items,
    totals,
    stalled,
    missing,
    pendingQa,
    audit,
    machineDown,
    machineDownReason,
    serverHealth: args.serverHealth,
    knownLimit: THROUGHPUT_REPORT_KNOWN_LIMIT,
  };
}

/** The section of a throughput report file the daily-brief
 * aggregate renders. Pure. */
export function throughputSectionOf(file: ThroughputReportFile): ThroughputSection {
  return {
    date: file.date,
    windowDays: file.windowDays,
    tasksCompleted: file.totals.tasksCompleted,
    landings: file.totals.landings,
    itemsInWindow: file.totals.itemsInWindow,
    medianPickupToLandedMs: file.totals.medianPickupToLandedMs,
    medianVerifyMs: file.totals.medianVerifyMs,
    killWallMsTotal: file.totals.killWallMsTotal,
    killTokensTotal: file.totals.killTokensTotal,
    stalled: file.stalled,
    missing: file.missing,
    pendingQa: file.pendingQa,
    machineDown: file.machineDown,
  };
}

/** Validate a parsed throughput report file (the daily-brief
 * aggregate's read of 247's output). Pure — returns the section
 * plus the errors (empty when valid). The date must match the
 * brief's date; the totals must carry the counted numbers; the
 * stalled and missing lists must be arrays. A malformed file is
 * recorded missing-with-reason by the aggregate, never parsed
 * past it. */
export function validateThroughputReportFile(
  value: unknown,
  expectedDate: string,
): { valid: true; section: ThroughputSection } | { valid: false; reason: string } {
  if (!isPlainObject(value)) return { valid: false, reason: "throughput report is not a JSON object" };
  if (value.date !== expectedDate) {
    return { valid: false, reason: "throughput report date " + JSON.stringify(value.date) + " does not match brief date " + JSON.stringify(expectedDate) };
  }
  if (!Array.isArray(value.items)) return { valid: false, reason: "throughput report has no items array" };
  if (!isPlainObject(value.totals)) return { valid: false, reason: "throughput report has no totals object" };
  const totals = value.totals as JsonObject;
  for (const f of ["itemsInWindow", "tasksCompleted", "landings"]) {
    if (typeof totals[f] !== "number") return { valid: false, reason: "throughput report totals." + f + " is not a number" };
  }
  if (!Array.isArray(value.stalled)) return { valid: false, reason: "throughput report has no stalled array" };
  if (!Array.isArray(value.missing)) return { valid: false, reason: "throughput report has no missing array" };
  const file = value as unknown as ThroughputReportFile;
  return { valid: true, section: throughputSectionOf(file) };
}

/** Assemble the workflow report. Pure. The verdict is "reported"
 * only when the run wrote (or, in dry-run, planned) cleanly;
 * "dry-run" when the plan is clean and nothing was written;
 * "failed" otherwise. Every failure is named in notes. */
export function buildThroughputReport(args: {
  reportId: string;
  verdict: ThroughputReport["verdict"];
  dryRun: boolean;
  owner: string;
  launchedBy?: string;
  cancelChecked: boolean;
  cancelled: boolean;
  date: string;
  windowDays: number;
  reportPath?: string;
  items: ThroughputItemLine[];
  totals: ThroughputTotals;
  stalled: ThroughputStalledStep[];
  missing: ThroughputMissingSource[];
  machineDown: boolean;
  extraNotes?: string[];
}): ThroughputReport {
  const notes: string[] = [...(args.extraNotes ?? [])];
  if (args.cancelled) {
    notes.push("run cancelled — throughput report refused, nothing was written");
  }
  return {
    reportId: args.reportId,
    verdict: args.verdict,
    dryRun: args.dryRun,
    owner: args.owner,
    launchedBy: args.launchedBy,
    cancelChecked: args.cancelChecked,
    cancelled: args.cancelled,
    date: args.date,
    windowDays: args.windowDays,
    reportPath: args.reportPath,
    items: args.items,
    totals: args.totals,
    stalled: args.stalled,
    missing: args.missing,
    machineDown: args.machineDown,
    notes,
    knownLimit: THROUGHPUT_REPORT_KNOWN_LIMIT,
  };
}

// ------------------------------------------------------------------
// Trap scripts (pure — their shapes are unit-tested in §C).
// ------------------------------------------------------------------

/** The bounded tail script: print one `BTAIL <printed> <total>`
 * header line, then the last lines of the file, newest last,
 * byte-capped at maxBytes (the most recent lines survive the cap).
 * Exit codes: 0 = read; 2 = file missing (`BTAIL-MISSING <path>`);
 * 1 = unreadable. Pure. The header lets the caller name the
 * tail's incompleteness (printed < total) instead of silently
 * undercounting. */
export function boundedTailScript(filePath: string, maxLines: number, maxBytes: number): string {
  const py = [
    "import sys",
    "p = sys.argv[1]",
    "mx = int(sys.argv[2])",
    "mb = int(sys.argv[3])",
    "try:",
    "    raw = open(p, 'rb').read()",
    "except FileNotFoundError:",
    "    print('BTAIL-MISSING ' + p)",
    "    raise SystemExit(2)",
    "except OSError as e:",
    "    print('BTAIL-ERROR ' + str(e)[:200])",
    "    raise SystemExit(1)",
    "lines = raw.decode('utf-8', 'replace').splitlines()",
    "total = len(lines)",
    "tail = lines[-mx:] if mx > 0 else []",
    "kept = []",
    "size = 0",
    "for ln in reversed(tail):",
    "    n = len(ln.encode('utf-8')) + 1",
    "    if kept and size + n > mb:",
    "        break",
    "    kept.append(ln)",
    "    size += n",
    "kept.reverse()",
    "sys.stdout.write('BTAIL %d %d\\n' % (len(kept), total))",
    "for ln in kept:",
    "    sys.stdout.write(ln + '\\n')",
  ];
  return (
    "python3 - " +
    shellQuote(filePath) +
    " " +
    String(maxLines) +
    " " +
    String(maxBytes) +
    " <<'THROUGHPUT_TAIL_PY'\n" +
    py.join("\n") +
    "\nTHROUGHPUT_TAIL_PY"
  );
}

/** Parse a bounded-tail trap's stdout. Throws loudly on a
 * malformed header — a read that returns something unparseable is
 * a broken trap, never a silent empty file. Pure. */
export function parseBoundedTail(text: string): { printed: number; total: number; lines: string[] } {
  const lines = text.split("\n");
  const header = (lines[0] ?? "").trim();
  const m = /^BTAIL (\d+) (\d+)$/.exec(header);
  if (!m) throw new Error("throughput-report: tail output is not a BTAIL line: " + JSON.stringify(header.slice(0, 200)));
  return { printed: Number(m[1]), total: Number(m[2]), lines: lines.slice(1).filter((l) => l !== "") };
}

// ------------------------------------------------------------------
// Trap I/O helpers (exec traps; not pure).
// ------------------------------------------------------------------

type ReadResult =
  | { kind: "ok"; total: number; printed: number; content: string }
  | { kind: "missing" }
  | { kind: "error"; reason: string };

/** Read one file through a bounded exec trap. A missing file is a
 * result, not a throw — the caller records it. A truncated read is
 * reported in the result (the caller refuses, never parses a
 * truncated file). A malformed trap response throws loudly. */
function readFileViaTrap(filePath: string, maxBytes: number): ReadResult {
  const r = exec({ cmd: "/bin/sh", args: ["-c", readFileScript(filePath, maxBytes)] });
  if (r.exitCode === 2) return { kind: "missing" };
  if (r.exitCode === 1) {
    return { kind: "error", reason: (r.stdout ?? "").trim().slice(0, 200) || "read failed (rc 1)" };
  }
  if (r.exitCode !== 0) {
    throw new Error(
      "throughput-report: read trap failed unexpectedly for " +
        filePath +
        " (rc " +
        r.exitCode +
        "): " +
        ((r.stderr ?? "") + (r.stdout ?? "")).slice(0, 200),
    );
  }
  const parsed = parseReadOutput(r.stdout ?? "");
  return { kind: "ok", total: parsed.total, printed: parsed.printed, content: parsed.content };
}

/** Write one text file through chunked base64 traps + rename +
 * read-back (the dispatch pattern). Throws loudly on any failure
 * — a half-written report must not report success. */
function writeTextFile(tmpPath: string, destPath: string, content: string): void {
  const chunks = splitHandoffChunks(content);
  for (let i = 0; i < chunks.length; i++) {
    const r = exec({ cmd: "/bin/sh", args: ["-c", chunkWriteScript(chunks[i], i, tmpPath)] });
    if (r.exitCode !== 0 || (r.stdout ?? "").trim() !== "CHUNK " + i) {
      throw new Error(
        "throughput-report: write chunk " + i + " failed for " + destPath + ": " + JSON.stringify((r.stdout ?? "").slice(0, 200)),
      );
    }
  }
  const fin = exec({ cmd: "/bin/sh", args: ["-c", finalizeWriteScript(tmpPath, destPath, "json")] });
  if (fin.exitCode !== 0) {
    throw new Error("throughput-report: write finalize failed for " + destPath + " (rc " + fin.exitCode + ")");
  }
  const summary = parseWriteSummary(fin.stdout ?? "");
  if (summary.path !== destPath) {
    throw new Error("throughput-report: write summary names the wrong path: " + JSON.stringify(summary.path));
  }
}

// ------------------------------------------------------------------
// Entry.
// ------------------------------------------------------------------

export default function throughputReport(input: ThroughputReportInput): ThroughputReport {
  const dryRun = isPlainObject(input) && isPlainObject((input as JsonObject).run) && (input as ThroughputReportInput).run.dryRun === true;
  const owner = isPlainObject(input) && typeof (input as JsonObject).owner === "string" ? ((input as JsonObject).owner as string) : "";
  const launchedBy =
    isPlainObject(input) && typeof (input as JsonObject).launchedBy === "string" ? ((input as JsonObject).launchedBy as string) : undefined;
  let cancelChecked = false;
  let cancelled = false;

  const refusedReport = (notes: string[], reportId?: string, date?: string): ThroughputReport =>
    buildThroughputReport({
      reportId: reportId ?? (typeof input?.run?.reportId === "string" ? input.run.reportId : ""),
      verdict: "failed",
      dryRun,
      owner,
      launchedBy,
      cancelChecked,
      cancelled,
      date: date ?? "",
      windowDays: 1,
      items: [],
      totals: {
        itemsInWindow: 0,
        tasksCompleted: 0,
        landings: 0,
        medianPickupToLandedMs: null,
        medianVerifyMs: null,
        doneRuns: 0,
        failedRuns: [],
        killWallMsTotal: null,
        killTokensTotal: null,
        skippedLedgerLines: 0,
        collectedRecords: 0,
        undatedRuns: 0,
      },
      stalled: [],
      missing: [],
      machineDown: false,
      extraNotes: notes,
    });

  // Validate first, fail-closed. A null/absent run is refused,
  // never dereferenced (this workflow validates first, so it does
  // not have the defect).
  if (!isPlainObject(input)) return refusedReport(["throughput-report: input is not an object"]);
  if (!isPlainObject((input as JsonObject).run)) {
    return refusedReport(["throughput-report: input has no run object"]);
  }
  const run = (input as ThroughputReportInput).run;
  const validationErrors = validateThroughputReportInput(input);
  if (validationErrors.length > 0) {
    return refusedReport(validationErrors, run.reportId, run.date);
  }
  const project = (input as ThroughputReportInput).project;
  const stateDir = project.stateDir;
  const windowDays = run.windowDays ?? THROUGHPUT_DEFAULT_WINDOW_DAYS;
  const stalledAfterMs = run.stalledAfterMs ?? THROUGHPUT_DEFAULT_STALLED_AFTER_MS;
  const ledgerTailLines = run.ledgerTailLines ?? THROUGHPUT_LEDGER_TAIL_LINES;

  // Step 0: mkdir the work dir (exec trap), then the cancel check.
  const mk = exec({ cmd: "mkdir", args: ["-p", project.workDir + "/tmp"] });
  if (mk.exitCode !== 0) {
    throw new Error("throughput-report: cannot create workDir tmp " + project.workDir + "/tmp (rc " + mk.exitCode + ")");
  }
  if (typeof run.runId === "string" && run.runId !== "") {
    const check = exec({ cmd: "/bin/sh", args: ["-c", cancelCheckScript(stateDir, run.runId)] });
    if (check.exitCode === 2) {
      return refusedReport(["throughput-report: cancel check: no queue entry for run " + run.runId], run.reportId, run.date);
    }
    if (check.exitCode === 3) {
      return refusedReport(["throughput-report: cancel check: " + (check.stdout ?? "").trim().slice(0, 200)], run.reportId, run.date);
    }
    if (check.exitCode !== 0) {
      throw new Error(
        "throughput-report: cancel check failed unexpectedly (rc " +
          check.exitCode +
          "): " +
          ((check.stderr ?? "") + (check.stdout ?? "")).slice(0, 200),
      );
    }
    let status: string;
    try {
      status = parseRunStatus(check.stdout ?? "");
    } catch (e) {
      throw new Error("throughput-report: cancel status is malformed: " + (e as Error).message);
    }
    cancelChecked = true;
    if (status === "cancelled") {
      cancelled = true;
      return refusedReport(["throughput-report: run " + run.runId + " is cancelled — the report exits cleanly without advancing"], run.reportId, run.date);
    }
  }

  // The clock: run.now when the caller supplies it, else the
  // trap's UTC time.
  let now: string;
  if (typeof run.now === "string" && run.now !== "") {
    now = run.now;
  } else {
    const clock = exec({ cmd: "/bin/sh", args: ["-c", nowScript()] });
    if (clock.exitCode !== 0) {
      throw new Error("throughput-report: clock trap failed (rc " + clock.exitCode + ")");
    }
    now = parseNowOutput(clock.stdout ?? "");
  }
  const tmpDir = project.workDir + "/tmp";

  // The ledger tail (never the whole file).
  const ledgerPath = stateDir + "/ledger/run-ledger.jsonl";
  const ledgerResult = exec({
    cmd: "/bin/sh",
    args: ["-c", boundedTailScript(ledgerPath, ledgerTailLines, THROUGHPUT_LEDGER_TAIL_MAX_BYTES)],
  });
  let ledgerEntries: LedgerEntryLite[] = [];
  let ledgerSkipped = 0;
  let ledgerCollected = 0;
  let ledgerMissing = false;
  let ledgerTailPrinted = 0;
  let ledgerTailTotal = 0;
  if (ledgerResult.exitCode === 2) {
    ledgerMissing = true;
  } else if (ledgerResult.exitCode === 1) {
    ledgerMissing = true;
  } else if (ledgerResult.exitCode !== 0) {
    throw new Error("throughput-report: ledger tail trap failed unexpectedly (rc " + ledgerResult.exitCode + ")");
  } else {
    const tail = parseBoundedTail(ledgerResult.stdout ?? "");
    ledgerTailPrinted = tail.printed;
    ledgerTailTotal = tail.total;
    const parsed = parseLedgerEntries(tail.lines.join("\n"));
    ledgerEntries = parsed.entries;
    ledgerSkipped = parsed.skipped;
    ledgerCollected = parsed.collected;
  }
  const ledgerTailIncomplete = !ledgerMissing && ledgerTailPrinted < ledgerTailTotal;

  // The audit baselines file (missing is NO-BASELINE, corrupt is
  // reported, never parsed past).
  const baselinesPath = stateDir + "/ledger/workflow-baselines.json";
  const baselinesRead = readFileViaTrap(baselinesPath, THROUGHPUT_BASELINES_MAX_BYTES);
  let baselines: Record<string, AuditBaselineMetric> | null = null;
  let baselinesMissingReason: string | null = null;
  if (baselinesRead.kind === "missing") {
    baselinesMissingReason = "audit baselines file not found — NO-BASELINE, reported, skipped, never a failure";
  } else if (baselinesRead.kind === "error") {
    baselinesMissingReason = "audit baselines file unreadable: " + baselinesRead.reason;
  } else if (baselinesRead.printed < baselinesRead.total) {
    baselinesMissingReason =
      "audit baselines file exceeds the " + THROUGHPUT_BASELINES_MAX_BYTES + "-byte read bound (" + baselinesRead.total + " bytes) — recorded missing-with-reason, never truncated into a wrong parse";
  } else {
    const parsed = parseBaselinesFile(baselinesRead.content);
    if (parsed.kind === "ok") baselines = parsed.metrics;
    else baselinesMissingReason = "audit baselines file corrupt: " + parsed.reason;
  }

  // The land queue file (48KB bound; missing is reported, invalid
  // refuses the run — a corrupt queue must not be parsed past).
  // The lenient read (fix round, Nov 22): an entry whose ONLY
  // defect is an out-of-vocabulary status is skipped-with-reason
  // (named in the report's missing sources + notes, not counted);
  // a "pending_qa" entry is in the vocabulary and is never
  // skipped — it rides the file's `pendingQa` list.
  const queueRead = readFileViaTrap(run.queuePath, LAND_QUEUE_READ_MAX_BYTES);
  let queueItems: LandQueueEntry[] = [];
  let queueSkipped: QueueEntrySkip[] = [];
  let queueUpdated: string | null = null;
  let queueMissing = false;
  if (queueRead.kind === "missing") {
    queueMissing = true;
  } else if (queueRead.kind === "error") {
    return refusedReport(["throughput-report: queue file unreadable: " + queueRead.reason], run.reportId, run.date);
  } else if (queueRead.printed < queueRead.total) {
    return refusedReport(
      ["throughput-report: queue file exceeds the " + LAND_QUEUE_READ_MAX_BYTES + "-byte read bound (" + queueRead.total + " bytes) — rotation needed, see BACKLOG.md"],
      run.reportId,
      run.date,
    );
  } else {
    let queueJson: unknown;
    try {
      queueJson = JSON.parse(queueRead.content) as unknown;
    } catch (e) {
      return refusedReport(["throughput-report: queue file is unparsable JSON: " + (e as Error).message.slice(0, 200)], run.reportId, run.date);
    }
    const { items, skipped, errors } = validateQueueFileForRead(queueJson);
    if (errors.length > 0) {
      return refusedReport(errors, run.reportId, run.date);
    }
    queueItems = items;
    queueSkipped = skipped;
    queueUpdated = isPlainObject(queueJson) && typeof (queueJson as JsonObject).updated === "string" ? ((queueJson as JsonObject).updated as string) : null;
  }
  // The queue notes: skipped entries and awaiting-Quality entries are
  // named on the report, never silent.
  const queueNotes: string[] = [];
  if (queueSkipped.length > 0) {
    queueNotes.push(
      "skipped " + queueSkipped.length + " queue entr" + (queueSkipped.length === 1 ? "y" : "ies") + " (named in missing sources): " +
        queueSkipped.map((s) => s.issue + " (" + s.status + "): " + s.reason).join(", "),
    );
  }
  const pendingQaIssues = queueItems.filter((e) => e.status === "pending_qa").map((e) => e.issue);
  if (pendingQaIssues.length > 0) {
    queueNotes.push(pendingQaIssues.length + " item(s) awaiting Quality: " + pendingQaIssues.join(", "));
  }

  // The merge reports (missing or malformed is recorded
  // missing-with-reason per path, never a refusal — a merge report
  // is optional evidence).
  const mergeReports: MergeReportSummary[] = [];
  const mergeReportMissing: { path: string; reason: string }[] = [];
  for (const p of run.mergeReportPaths ?? []) {
    const read = readFileViaTrap(p, THROUGHPUT_READ_MAX_BYTES);
    if (read.kind === "missing") {
      mergeReportMissing.push({ path: p, reason: "merge report file not found" });
      continue;
    }
    if (read.kind === "error") {
      mergeReportMissing.push({ path: p, reason: "merge report unreadable: " + read.reason });
      continue;
    }
    if (read.printed < read.total) {
      mergeReportMissing.push({ path: p, reason: "merge report exceeds the " + THROUGHPUT_READ_MAX_BYTES + "-byte read bound (" + read.total + " bytes)" });
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(read.content) as unknown;
    } catch (e) {
      mergeReportMissing.push({ path: p, reason: "merge report is unparsable JSON: " + (e as Error).message.slice(0, 200) });
      continue;
    }
    const summary = parseMergeReport(parsed);
    if (summary === null) {
      mergeReportMissing.push({ path: p, reason: "merge report has no mergeId/verdict strings — not a merge report" });
      continue;
    }
    mergeReports.push(summary);
  }

  // The /health check (the lead-loop's parked-iteration shape).
  // Absent serverUrl: the check is skipped and logged.
  let serverHealth: { checked: boolean; ok: boolean; reason?: string };
  if (typeof run.serverUrl === "string" && run.serverUrl !== "") {
    const health = exec({ cmd: "/bin/sh", args: ["-c", healthScript(run.serverUrl)] });
    if (health.exitCode !== 0) {
      serverHealth = { checked: true, ok: false, reason: "health trap failed (rc " + health.exitCode + ")" };
    } else {
      const ok = parseHealth(health.stdout ?? "");
      serverHealth = ok
        ? { checked: true, ok: true }
        : { checked: true, ok: false, reason: "/health did not answer ok" };
    }
  } else {
    serverHealth = { checked: false, ok: false, reason: "no serverUrl supplied — machine-down check skipped (server state unknown)" };
  }

  // The pickup per item: the COPY CREATION TIME (Director ruling,
  // Nov 22 ~01:46 PST) — the copy's manifest `copiedAt`, falling
  // back to the copy dir's mtime. One bounded trap per copy (the
  // trap extracts only `copiedAt` in-shell — the manifest is far
  // over the trap bound and is never printed). An item with several
  // copies takes the EARLIEST creation time (the work started when
  // the first copy was made). A copy dir that is missing
  // contributes nothing; when no copy resolves, the pickup is
  // unknown with the failure named. The fallback is named in the
  // report's notes; the per-item anchor rides the item line.
  const pickups = new Map<string, ItemPickup>();
  const pickupNotes: string[] = [];
  for (const entry of queueItems) {
    const copies = copiesOf(entry);
    if (copies.length === 0) continue;
    let best: { createdAt: string; source: "manifest" | "mtime" } | null = null;
    const failures: string[] = [];
    for (const copyPath of copies) {
      const created = exec({ cmd: "/bin/sh", args: ["-c", copyCreatedScript(copyPath)] });
      if (created.exitCode === 2) {
        failures.push(copyPath + " (copy dir missing)");
        continue;
      }
      if (created.exitCode === 1) {
        failures.push(copyPath + " (unreadable: " + (created.stdout ?? "").trim().slice(0, 200) + ")");
        continue;
      }
      if (created.exitCode !== 0) {
        throw new Error(
          "throughput-report: copy-created trap failed unexpectedly for " +
            copyPath +
            " (rc " +
            created.exitCode +
            "): " +
            ((created.stderr ?? "") + (created.stdout ?? "")).slice(0, 200),
        );
      }
      const parsed = parseCopyCreated(created.stdout ?? "");
      if (parsed.note !== undefined) pickupNotes.push(entry.issue + " pickup: " + parsed.note);
      if (best === null || parsed.createdAt < best.createdAt) {
        best = { createdAt: parsed.createdAt, source: parsed.source };
      }
    }
    if (best !== null) {
      pickups.set(entry.issue, { pickup: best.createdAt, source: best.source });
      if (best.source === "mtime") {
        pickupNotes.push(entry.issue + " pickup from copy-dir mtime fallback (no usable manifest in the copy)");
      }
    } else {
      pickups.set(entry.issue, { pickup: null, source: null, reason: "no copy could be resolved: " + failures.join("; ") });
    }
  }

  const file = deriveThroughput({
    date: run.date,
    windowDays,
    now,
    ledgerEntries,
    ledgerSkippedLines: ledgerSkipped,
    ledgerCollected,
    ledgerMissing,
    ledgerTailIncomplete,
    ledgerTailPrinted,
    ledgerTailTotal,
    queueItems,
    queueSkipped,
    queueUpdated,
    queueMissing,
    mergeReports,
    mergeReportMissing,
    baselines,
    baselinesMissingReason,
    serverHealth,
    pickups,
    stalledAfterMs,
  });

  if (dryRun) {
    return buildThroughputReport({
      reportId: run.reportId,
      verdict: "dry-run",
      dryRun: true,
      owner: input.owner,
      launchedBy: input.launchedBy,
      cancelChecked,
      cancelled,
      date: run.date,
      windowDays,
      reportPath: run.reportPath,
      items: file.items,
      totals: file.totals,
      stalled: file.stalled,
      missing: file.missing,
      machineDown: file.machineDown,
      extraNotes: [
        "dry-run: would write the throughput report to " + run.reportPath + "; nothing written",
        "dry-run: " + file.totals.tasksCompleted + " completed, " + file.totals.landings + " landings, " + file.stalled.length + " stalled step(s), " + file.missing.length + " missing source(s)" + (file.machineDown ? " — MACHINE DOWN" : ""),
        ...queueNotes,
        ...pickupNotes,
      ],
    });
  }

  const content = JSON.stringify(file, null, 2) + "\n";
  writeTextFile(tmpDir + "/throughput-" + run.date + ".tmp", run.reportPath, content);
  return buildThroughputReport({
    reportId: run.reportId,
    verdict: "reported",
    dryRun: false,
    owner: input.owner,
    launchedBy: input.launchedBy,
    cancelChecked,
    cancelled,
    date: run.date,
    windowDays,
    reportPath: run.reportPath,
    items: file.items,
    totals: file.totals,
    stalled: file.stalled,
    missing: file.missing,
    machineDown: file.machineDown,
    extraNotes: [
      "throughput report written to " + run.reportPath,
      file.totals.tasksCompleted + " completed, " + file.totals.landings + " landings, " + file.stalled.length + " stalled step(s), " + file.missing.length + " missing source(s)" + (file.machineDown ? " — MACHINE DOWN: " + (file.machineDownReason ?? "") : ""),
      ...queueNotes,
      ...pickupNotes,
    ],
  });
}
