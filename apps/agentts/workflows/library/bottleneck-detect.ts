// bottleneck-detect — Fleet Ops bottleneck detection + P0 filing (BRA-248).
//
// The alarms' second half: watch the numbers 247 reports, identify
// the bottleneck, and file a P0 with numbers when a throughput
// STAGE of the machine is the bottleneck and the P0 bar is met
// (Quality ruling, Nov 22 ~03:37 PST — reading (b) stands: the machine
// as a system, measured stage by stage; the code names the slowest
// WORKFLOW, never a worker, because the ledger records no agent).
// 248 reads the same sources
// 247 reads (the ledger tail, the audit baselines file, the land
// queue, the merge reports) PLUS 247's report — it re-derives the
// decomposition from the sources and cross-checks it against 247's
// report when one is supplied (a mismatch is logged, never fatal).
// 248 never fixes the bottleneck, never takes implementation work,
// never sits in the critical path of a build. It files the P0; the
// fix is a build, and the P0 is a decision for the Director.
//
// The bottleneck (brief decision 7 — the worker settles the measure;
// this is it, recorded here):
//   - Per item, the pickup-to-landed latency decomposes into three
//     components: build (the sum of active wall over the item's done
//     runs in the window), verify (the merge report's suite.elapsedMs),
//     queue-wait (the residual: pickup-to-landed minus build minus
//     verify — the serial queue / Landing wait). Pickup is the COPY
//     CREATION TIME (Director ruling, Nov 22 ~01:46 PST — the
//     copy's manifest `copiedAt`, else the copy dir mtime; see
//     throughput-report.ts for the anchor record). Only items with all
//     three known decompose; the residual is clamped at 0 for the
//     share computation (overlapping runs can make it negative) and
//     the clamp is logged when it happens.
//   - The bottleneck is the component with the largest MEDIAN share
//     of pickup-to-landed across the decomposed items. A share of
//     0.5 or more names the bottleneck; below 0.5 no single stage
//     dominates and the bottleneck is "none" (reported, not filed).
//     No decomposed item at all means the bottleneck is "unknown"
//     (reported, not filed, the reason named).
//   - Machine-down overrides: no new runs in the window AND the
//     production server is down (/health) — the bottleneck IS the
//     machine down, share 1.0, every item in the window blocked.
//     (The machine-down verdict comes from the same derivation 247
//     uses — deriveThroughput — so the two workflows agree.)
//   - Kinds: "machine-down" (the machine itself), "merge" (merge
//     bandwidth — the merge workflow's tier-1), "queue-wait" (the
//     serial queue / Landing wait), "build" (build-stage slowness — the
//     slowest workflow is named in the filing), "none", "unknown".
//     A one-off slow worker on one item, a blocked dependency, a
//     day with fewer landings name no stage with a median share ≥
//     0.5, so the kind is "none" (reported, not filed) — a stage is
//     what files, and the P0 bar is the second gate.
//   - The machine-down bar: a known median pickup-to-landed
//     requires done runs in the window, and a down machine runs
//     nothing — so the median is ALWAYS unknown when the machine is
//     down. When the machine is down and a fix cost is supplied,
//     the bar is met by construction: throughput is zero with items
//     blocked, and the fix restores all throughput. The saving is
//     unmeasurable, not zero, and the filing says so. Without a fix
//     cost the bar cannot be evaluated and nothing is filed.
//
// The P0 bar (brief decision 7 — Brandon's bar, Nov 19): an upgrade
// is P0 only if implementing it now makes the current release ETA
// sooner, including the work to do the upgrade. ETA saving =
// bottleneck share x median pickup-to-landed x items blocked (in
// wall-clock ms); expected saving = probability x ETA saving
// (expected value counts for speculative items); the cost is the
// fix cost the caller supplies (build + verification, one number,
// run.fixCostMs) and the probability is run.fixProbability
// (default 1). The P0 passes when expected saving > cost. No fix
// cost supplied means the bar cannot be evaluated — reported, not
// filed, the reason named. A P0 without numbers is an opinion, not
// a filing.
//
// Filing (brief decision 7): while the Linear free-plan limit holds,
// the goal's BACKLOG.md is the filing target — a filing there counts
// as filed as long as the record is complete and findable (title,
// priority P0, estimate, code area, acceptance criteria, parent,
// source + the numbers). The filing is written in the breakdown.ts
// pattern (rendered by a pure function, chunked base64 to a temp
// file, appended with the blank-line handling, read back to verify).
// Idempotency: the entry carries a `fleet-ops-p0: <bottleneck>/<date>`
// marker. 248 does not file a second P0 for the same bottleneck
// while the first is unanswered, and it does not quietly drop the
// first one — "unanswered" means the filing is still present in
// BACKLOG.md with no `- **Resolved:**` line recorded under its
// entry (a human answers a P0 by adding that line under the entry;
// the filing itself says so). A filed P0 stops the pass until it is
// answered — 248 returns the filed/open P0 in its report (the
// Director reads it and answers it); the workflow itself halts
// nothing — it reports the stop.
//
// Design decisions (brief ~/workspace/bra247-248-impl-brief.md):
//
// 1. Two workflows, one copy, one worker (this file + throughput-report.ts).
// 2. Sources as above; reads via exec traps in the dispatch pattern,
//    never trap stdout, never Buffer. Per-file read bounds — 48KB
//    generic, 16KB for the ledger tail and the baselines file, 48KB
//    for the queue file and the merge reports. An over-bound file is
//    recorded missing-with-reason, never truncated into a wrong parse.
// 3. The bottleneck measure and the P0 bar are defined above.
// 4. Counting follows the Director's rule (via deriveThroughput).
// 5. A stalled step is a number, never silence (via deriveThroughput).
// 6. 247 feeds the daily brief (throughput-report.ts + daily-brief.ts).
// 7. 248 files only P0s, with numbers, and only when the machine is
//    the bottleneck and the bar is met (above).
// 8. Machine-down and missing-source are numbers, never silence.
// 9. Cancel is check-then-act; a null run is refused, never
//    dereferenced. Dry-run writes nothing.
// 10. The workflows never do implementation work, never close,
//     never merge, never decide acceptance.
// 11. Predictor-record scoring is out of this build.
// 12. BRA-245/246 (server restart, VM-replacement recovery) are out
//     of scope — 248 files the P0 for a down machine; the restart
//     itself is 245/246's job.
//
// Known v0 limits, carried verbatim in every report:
//
// - 248 files a P0 with numbers only when a throughput stage of
//   the machine is the bottleneck and the P0 bar is met. A filed P0
//   stops the pass until it is answered — 248 reports the stop, it
//   halts nothing itself. A bottleneck that is not a stage, or that
//   fails the bar, is reported, not filed. The fix cost and
//   probability come from the run input — without them the bar
//   cannot be evaluated and nothing is filed.

import { exec } from "../../src/agentts";
import { shellQuote, cancelCheckScript, parseRunStatus } from "./triage";
import { splitHandoffChunks, parseWriteSummary } from "./dispatch";
import { readFileScript, parseReadOutput, chunkWriteScript, finalizeWriteScript, isValidDateString } from "./daily-brief";
import { validateQueueFileForRead, LAND_QUEUE_READ_MAX_BYTES, nowScript, parseNowOutput, copiesOf, type LandQueueEntry, type QueueEntrySkip } from "./land-queue";
import { healthScript, parseHealth } from "./lead-loop";
import { backlogEntryChunkScript, backlogAppendScript } from "./breakdown";
import {
  parseLedgerEntries,
  parseBaselinesFile,
  parseMergeReport,
  median,
  activeWallMs,
  deriveThroughput,
  boundedTailScript,
  parseBoundedTail,
  copyCreatedScript,
  parseCopyCreated,
  validateThroughputReportFile,
  THROUGHPUT_READ_MAX_BYTES,
  THROUGHPUT_BASELINES_MAX_BYTES,
  THROUGHPUT_LEDGER_TAIL_MAX_BYTES,
  THROUGHPUT_LEDGER_TAIL_LINES,
  THROUGHPUT_DEFAULT_WINDOW_DAYS,
  THROUGHPUT_DEFAULT_STALLED_AFTER_MS,
  type LedgerEntryLite,
  type AuditBaselineMetric,
  type MergeReportSummary,
  type ThroughputReportFile,
  type ThroughputItemLine,
  type ItemPickup,
} from "./throughput-report";

/** The known-limit string, carried verbatim in every report. */
export const BOTTLENECK_DETECT_KNOWN_LIMIT =
  "248 files a P0 with numbers only when a throughput stage of the machine is the bottleneck and the P0 bar is met. A filed P0 stops the pass " +
  "until it is answered — 248 reports the stop, it halts nothing itself. A bottleneck that is not a stage, or that fails the bar, is reported, not " +
  "filed. The fix cost and probability come from the run input — without them the bar cannot be evaluated and nothing is filed.";

/** The share a component must hold to name the bottleneck. */
export const BOTTLENECK_SHARE_THRESHOLD = 0.5;

export type JsonObject = Record<string, unknown>;

function isPlainObject(v: unknown): v is JsonObject {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === "string" && v !== "";
}

export interface BottleneckDetectProjectConfig {
  linearProject: string;
  repo: string;
  stateDir: string;
  roster?: Record<string, string>;
  thresholds?: Record<string, number>;
  workDir: string;
  resumeDir?: string;
}

export type BottleneckKind = "machine-down" | "merge" | "queue-wait" | "build" | "none" | "unknown";

/** One item's latency decomposition (all three components known,
 * or nulls with the reason the decomposition is incomplete). */
export interface BottleneckItemDecomposition {
  issue: string;
  pickupToLandedMs: number | null;
  buildMs: number | null;
  verifyMs: number | null;
  queueWaitMs: number | null;
  queueWaitClamped: boolean;
}

/** The identified bottleneck. */
export interface BottleneckFinding {
  kind: BottleneckKind;
  /** The bottleneck's median share of pickup-to-landed (1.0 for
   * machine-down; null when no share could be measured). */
  share: number | null;
  /** The median pickup-to-landed the saving is computed from
   * (null when no item has a known pickup-to-landed). */
  medianPickupToLandedMs: number | null;
  /** Items the bottleneck blocks. */
  itemsBlocked: number;
  /** The slowest workflow, when the bottleneck is "build" (null
   * otherwise). */
  slowestWorkflow: string | null;
  /** One line, numbers included. */
  detail: string;
}

/** The P0 bar's evaluation. */
export interface P0BarEvaluation {
  /** share x median pickup-to-landed x items blocked (ms). */
  etaSavingMs: number | null;
  /** probability x ETA saving (ms). */
  expectedSavingMs: number | null;
  costMs: number | null;
  probability: number;
  passes: boolean;
  reason: string;
}

/** A P0 already filed for a bottleneck (open = unanswered). */
export interface OpenP0 {
  bottleneck: string;
  marker: string;
  heading: string;
  resolved: boolean;
}

export interface BottleneckDetectRunInput {
  /** e.g. "BRA-248". */
  bottleneckId: string;
  /** The report's date (YYYY-MM-DD) — never today inferred from
   * the clock. */
  date: string;
  /** Days back from the report date the window covers (default 1). */
  windowDays?: number;
  /** Absolute path to the queue file. */
  queuePath: string;
  /** Merge-report file paths, one per landed item, in time order. */
  mergeReportPaths?: string[];
  /** 247's throughput report file for the same date, when one
   * exists — 248 cross-checks its own derivation against it. */
  throughputReportPath?: string;
  /** Absolute path to the goal's BACKLOG.md — the filing target
   * while the Linear limit holds. Required when a filing would
   * happen; the run refuses loudly at filing time when absent. */
  backlogPath?: string;
  /** How many ledger lines the tail reads (default 20). */
  ledgerTailLines?: number;
  /** The production worker-server URL for the /health check. */
  serverUrl?: string;
  /** A step unmoved for longer than this is stalled (default 2h). */
  stalledAfterMs?: number;
  /** The fix cost in ms (build + verification, one number) for
   * the P0 bar. Absent: the bar cannot be evaluated, nothing is
   * filed. */
  fixCostMs?: number;
  /** The probability the fix buys the ETA saving (default 1) —
   * expected value counts for speculative items. */
  fixProbability?: number;
  dryRun?: boolean;
  /** Present when the run is cancellable (the cancel check reads
   * the live flag from stateDir/queue.json). */
  runId?: string;
  /** Caller-supplied now (ISO), for tests. */
  now?: string;
  bunPath?: string;
}

export interface BottleneckDetectInput {
  project: BottleneckDetectProjectConfig;
  run: BottleneckDetectRunInput;
  /** The driving session — required, never assumed from the
   * launcher (BRA-211). Informational until Phase 2. */
  owner: string;
  launchedBy?: string;
}

export interface BottleneckDetectReport {
  bottleneckId: string;
  verdict: "checked" | "filed" | "dry-run" | "failed";
  dryRun: boolean;
  owner: string;
  launchedBy?: string;
  cancelChecked: boolean;
  cancelled: boolean;
  date: string;
  windowDays: number;
  bottleneck: BottleneckFinding;
  bar: P0BarEvaluation;
  /** True when this run filed a P0. */
  filed: boolean;
  /** The filing's marker + heading, when filed. */
  filedMarker?: string;
  filedHeading?: string;
  /** The open (unanswered) P0 for this bottleneck, when one
   * already exists — a second filing is a no-op. */
  openP0?: OpenP0;
  notes: string[];
  knownLimit: string;
}

// ------------------------------------------------------------------
// Pure functions.
// ------------------------------------------------------------------

/** Validate the run input. Returns the errors (empty when valid).
 * Pure — the workflow refuses at submit when the answer is not
 * empty, and it never calls anything outside this function. */
export function validateBottleneckDetectInput(input: unknown): string[] {
  const errors: string[] = [];
  if (!isPlainObject(input)) return ["bottleneck-detect: input is not an object"];
  if (!isPlainObject(input.project)) return ["bottleneck-detect: input has no project object"];
  if (!isPlainObject(input.run)) return ["bottleneck-detect: input has no run object"];
  if (typeof input.owner !== "string" || input.owner === "") errors.push("bottleneck-detect: owner is required");
  const project = input.project as JsonObject;
  if (typeof project.linearProject !== "string" || project.linearProject === "") errors.push("bottleneck-detect: project.linearProject is required");
  if (typeof project.repo !== "string" || project.repo === "") errors.push("bottleneck-detect: project.repo is required");
  if (typeof project.stateDir !== "string" || project.stateDir === "") errors.push("bottleneck-detect: project.stateDir is required");
  if (typeof project.workDir !== "string" || project.workDir === "") errors.push("bottleneck-detect: project.workDir is required");
  const run = input.run as JsonObject;
  if (typeof run.bottleneckId !== "string" || run.bottleneckId === "") errors.push("bottleneck-detect: run.bottleneckId is required");
  if (typeof run.date !== "string" || !isValidDateString(run.date)) {
    errors.push("bottleneck-detect: run.date must be a YYYY-MM-DD date string");
  }
  if (typeof run.queuePath !== "string" || run.queuePath === "") errors.push("bottleneck-detect: run.queuePath is required");
  if (run.windowDays !== undefined && (typeof run.windowDays !== "number" || !Number.isInteger(run.windowDays) || run.windowDays < 1)) {
    errors.push("bottleneck-detect: run.windowDays must be a positive integer");
  }
  if (run.ledgerTailLines !== undefined && (typeof run.ledgerTailLines !== "number" || !Number.isInteger(run.ledgerTailLines) || run.ledgerTailLines < 1)) {
    errors.push("bottleneck-detect: run.ledgerTailLines must be a positive integer");
  }
  if (run.stalledAfterMs !== undefined && (typeof run.stalledAfterMs !== "number" || run.stalledAfterMs < 0)) {
    errors.push("bottleneck-detect: run.stalledAfterMs must be a non-negative number");
  }
  if (run.fixCostMs !== undefined && (typeof run.fixCostMs !== "number" || run.fixCostMs < 0)) {
    errors.push("bottleneck-detect: run.fixCostMs must be a non-negative number");
  }
  if (run.fixProbability !== undefined && (typeof run.fixProbability !== "number" || run.fixProbability <= 0 || run.fixProbability > 1)) {
    errors.push("bottleneck-detect: run.fixProbability must be a number in (0, 1]");
  }
  if (run.mergeReportPaths !== undefined && (!Array.isArray(run.mergeReportPaths) || run.mergeReportPaths.some((p) => typeof p !== "string"))) {
    errors.push("bottleneck-detect: run.mergeReportPaths must be an array of path strings");
  }
  return errors;
}

/** Decompose one item's latency. Queue-wait is the residual:
 * pickup-to-landed minus build minus verify. When all three are
 * known the decomposition is complete; the residual is clamped at
 * 0 for the share computation (overlapping runs can make it
 * negative) and the clamp is recorded. Pure. */
export function decomposeItem(item: ThroughputItemLine): BottleneckItemDecomposition {
  const pickup = item.pickupToLandedMs;
  const build = item.buildMs;
  const verify = item.verifyMs;
  let queueWait: number | null = null;
  let clamped = false;
  if (pickup !== null && build !== null && verify !== null) {
    queueWait = pickup - build - verify;
    if (queueWait < 0) {
      queueWait = 0;
      clamped = true;
    }
  }
  return {
    issue: item.issue,
    pickupToLandedMs: pickup,
    buildMs: build,
    verifyMs: verify,
    queueWaitMs: queueWait,
    queueWaitClamped: clamped,
  };
}

/** The slowest workflow by median active wall, over done runs in
 * the window — named when the bottleneck is "build". Pure. */
export function slowestWorkflowOf(entries: LedgerEntryLite[], windowStart: string, windowEnd: string): string | null {
  const startMs = new Date(windowStart).getTime();
  const endMs = new Date(windowEnd).getTime();
  const byWorkflow = new Map<string, number[]>();
  for (const e of entries) {
    if (e.status !== "done") continue;
    if (e.startedAt === null) continue;
    const t = new Date(e.startedAt).getTime();
    if (Number.isNaN(t) || t < startMs || t >= endMs) continue;
    const w = activeWallMs(e);
    if (w === null) continue;
    const list = byWorkflow.get(e.workflow) ?? [];
    list.push(w);
    byWorkflow.set(e.workflow, list);
  }
  let best: string | null = null;
  let bestMedian: number | null = null;
  for (const [workflow, walls] of [...byWorkflow.entries()].sort()) {
    const m = median(walls);
    if (m === null) continue;
    if (bestMedian === null || m > bestMedian) {
      best = workflow;
      bestMedian = m;
    }
  }
  return best;
}

/** Identify the bottleneck from a derived throughput file (plus
 * the ledger entries for the slowest-workflow naming). Pure.
 * Machine-down overrides (share 1.0); otherwise the largest median
 * component share wins at 0.5 or more; below 0.5 the bottleneck is
 * "none"; no complete decomposition means "unknown". */
export function identifyBottleneck(args: {
  file: ThroughputReportFile;
  entries: LedgerEntryLite[];
}): BottleneckFinding {
  const { file, entries } = args;
  const itemsBlocked = file.totals.itemsInWindow;
  if (file.machineDown) {
    // The machine blocks the items still waiting — the non-landed
    // queue items — not the items that landed or were named in the
    // window (there are none: a down machine runs nothing).
    const waiting = file.items.filter((i) => !i.landed).length;
    return {
      kind: "machine-down",
      share: 1.0,
      medianPickupToLandedMs: file.totals.medianPickupToLandedMs,
      itemsBlocked: waiting,
      slowestWorkflow: null,
      detail: "machine down — no new runs in the window and the production server is down; throughput zero, " + waiting + " item(s) blocked",
    };
  }
  const decomposed = file.items.map(decomposeItem).filter((d) => d.queueWaitMs !== null && d.pickupToLandedMs !== null && d.pickupToLandedMs > 0);
  if (decomposed.length === 0) {
    const reason =
      file.items.length === 0
        ? "no items in the window"
        : "no item has a complete latency decomposition (pickup, build and verify all known)";
    return {
      kind: "unknown",
      share: null,
      medianPickupToLandedMs: file.totals.medianPickupToLandedMs,
      itemsBlocked,
      slowestWorkflow: null,
      detail: "bottleneck unknown — " + reason,
    };
  }
  const shares = (pick: (d: BottleneckItemDecomposition) => number | null): number[] =>
    decomposed
      .map((d) => (d.pickupToLandedMs !== null && pick(d) !== null ? (pick(d) as number) / (d.pickupToLandedMs as number) : null))
      .filter((v): v is number => v !== null);
  const buildShare = median(shares((d) => d.buildMs));
  const verifyShare = median(shares((d) => d.verifyMs));
  const queueShare = median(shares((d) => d.queueWaitMs));
  const candidates: { kind: BottleneckKind; share: number | null }[] = [
    { kind: "build", share: buildShare },
    { kind: "merge", share: verifyShare },
    { kind: "queue-wait", share: queueShare },
  ];
  candidates.sort((a, b) => (b.share ?? 0) - (a.share ?? 0));
  const best = candidates[0];
  const clamped = decomposed.filter((d) => d.queueWaitClamped).length;
  const clampNote = clamped > 0 ? " (queue-wait clamped at 0 for " + clamped + " item(s) with overlapping runs)" : "";
  if (best.share === null || best.share < BOTTLENECK_SHARE_THRESHOLD) {
    const parts = candidates.map((c) => c.kind + " " + (c.share === null ? "n/a" : (c.share * 100).toFixed(0) + "%")).join(", ");
    return {
      kind: "none",
      share: best.share,
      medianPickupToLandedMs: file.totals.medianPickupToLandedMs,
      itemsBlocked,
      slowestWorkflow: null,
      detail: "no single stage dominates — median shares over " + decomposed.length + " decomposed item(s): " + parts + clampNote,
    };
  }
  const slowest = best.kind === "build" ? slowestWorkflowOf(entries, file.windowStart, file.windowEnd) : null;
  const kindWord = best.kind === "merge" ? "merge bandwidth" : best.kind === "queue-wait" ? "queue wait" : "build time";
  return {
    kind: best.kind,
    share: best.share,
    medianPickupToLandedMs: file.totals.medianPickupToLandedMs,
    itemsBlocked,
    slowestWorkflow: slowest,
    detail:
      kindWord +
      " is the bottleneck — median share " +
      (best.share * 100).toFixed(0) +
      "% of pickup-to-landed over " +
      decomposed.length +
      " decomposed item(s), " +
      itemsBlocked +
      " item(s) blocked" +
      (slowest !== null ? ", slowest workflow " + slowest : "") +
      clampNote,
  };
}

/** Evaluate the P0 bar. ETA saving = share x median
 * pickup-to-landed x items blocked; expected saving = probability
 * x ETA saving; the P0 passes when expected saving > cost. A
 * missing median or a missing fix cost makes the bar unevaluable —
 * reported, not filed, the reason named. Pure. */
export function evaluateP0Bar(args: {
  finding: BottleneckFinding;
  fixCostMs?: number;
  fixProbability?: number;
}): P0BarEvaluation {
  const probability = args.fixProbability ?? 1;
  if (args.finding.kind === "none" || args.finding.kind === "unknown") {
    return {
      etaSavingMs: null,
      expectedSavingMs: null,
      costMs: args.fixCostMs ?? null,
      probability,
      passes: false,
      reason: "the bottleneck is " + args.finding.kind + " — there is nothing to file a P0 against",
    };
  }
  if (args.finding.share === null || args.finding.medianPickupToLandedMs === null) {
    // Machine-down with no measurable median: a known median
    // requires done runs in the window, and a down machine runs
    // nothing — so the median is ALWAYS unknown when the machine
    // is down. The bar is met by construction when a fix cost is
    // supplied: throughput is zero with items blocked, and the fix
    // restores all throughput. The saving is unmeasurable, not
    // zero, and the filing says so.
    if (args.finding.kind === "machine-down" && args.fixCostMs !== undefined) {
      return {
        etaSavingMs: null,
        expectedSavingMs: null,
        costMs: args.fixCostMs,
        probability,
        passes: true,
        reason:
          "machine down with " +
          args.finding.itemsBlocked +
          " item(s) blocked and throughput zero — no completed item in the window to measure the saving against; the fix restores all throughput, so the bar is met by construction (the saving is unmeasurable, not zero)",
      };
    }
    return {
      etaSavingMs: null,
      expectedSavingMs: null,
      costMs: args.fixCostMs ?? null,
      probability,
      passes: false,
      reason: "no measured median pickup-to-landed — the ETA saving cannot be computed",
    };
  }
  const etaSavingMs = args.finding.share * args.finding.medianPickupToLandedMs * args.finding.itemsBlocked;
  if (args.fixCostMs === undefined) {
    return {
      etaSavingMs,
      expectedSavingMs: null,
      costMs: null,
      probability,
      passes: false,
      reason: "no fix cost supplied (run.fixCostMs) — the P0 bar cannot be evaluated, so nothing is filed",
    };
  }
  const expectedSavingMs = probability * etaSavingMs;
  const passes = expectedSavingMs > args.fixCostMs;
  return {
    etaSavingMs,
    expectedSavingMs,
    costMs: args.fixCostMs,
    probability,
    passes,
    reason: passes
      ? "expected saving " + Math.round(expectedSavingMs) + " ms beats fix cost " + args.fixCostMs + " ms — P0"
      : "expected saving " + Math.round(expectedSavingMs) + " ms does not beat fix cost " + args.fixCostMs + " ms — not a P0",
  };
}

/** The bottleneck's filing title and code area (the fix's owner). */
export function bottleneckTitleAndArea(kind: BottleneckKind, slowestWorkflow: string | null): { title: string; area: string } {
  switch (kind) {
    case "machine-down":
      return { title: "Machine down", area: "fleet-ops / worker server (BRA-245/246 server auto-restart)" };
    case "merge":
      return { title: "Merge bandwidth bottleneck", area: "workflows/library/merge.ts" };
    case "queue-wait":
      return { title: "Queue wait bottleneck", area: "workflows/library/land-queue.ts" };
    case "build":
      return { title: "Build time bottleneck", area: "workflows/library (slowest workflow: " + (slowestWorkflow ?? "unknown") + ")" };
    default:
      return { title: "Bottleneck", area: "workflows/library" };
  }
}

/** Render the P0's BACKLOG.md entry. Pure. The entry carries its
 * marker, its numbers, and the instruction for answering it. */
export function renderP0Entry(args: {
  finding: BottleneckFinding;
  bar: P0BarEvaluation;
  date: string;
  source: string;
}): { heading: string; marker: string; body: string } {
  const { title, area } = bottleneckTitleAndArea(args.finding.kind, args.finding.slowestWorkflow);
  const heading = "## Unfiled: " + title + " (P0, " + args.date + ")";
  const marker = "fleet-ops-p0: " + args.finding.kind + "/" + args.date;
  const fmt = (ms: number | null): string => (ms === null ? "unknown" : Math.round(ms) + " ms (" + (ms / 3600000).toFixed(2) + " h)");
  const estimateHours = args.bar.costMs !== null ? Math.max(0.1, Math.round((args.bar.costMs / 3600000) * 10) / 10) : 1;
  const body = [
    "- **Recorded:** " + args.date + " by bottleneck-detect (BRA-248).",
    "- **Priority:** P0.",
    "- **Estimate:** " + estimateHours + "h.",
    "- **Code area:** " + area + ".",
    "- **Parent:** BRA-248.",
    "- **Source:** " + args.source + ".",
    "- **Marker:** " + marker + ".",
    "- **Bottleneck:** " + args.finding.detail + ".",
    "- **Numbers:** median pickup-to-landed " + fmt(args.finding.medianPickupToLandedMs) + "; bottleneck share " + (args.finding.share === null ? "unknown" : (args.finding.share * 100).toFixed(0) + "%") + "; items blocked " + args.finding.itemsBlocked + "; ETA saving " + fmt(args.bar.etaSavingMs) + "; fix cost " + fmt(args.bar.costMs) + "; probability " + args.bar.probability + "; expected saving " + fmt(args.bar.expectedSavingMs) + ".",
    "- **Acceptance:** the bottleneck is fixed (the machine up, the merge faster, the queue wait shorter, or the build faster — whichever the filing names) and a later 248 run reports the share below " + BOTTLENECK_SHARE_THRESHOLD + " for the same window, or the P0 is answered with a `- **Resolved:**` line below.",
    "- To answer this P0, add a `- **Resolved:** <reason>` line under this entry — bottleneck-detect will not file a second P0 for the same bottleneck while this one is unanswered.",
  ].join("\n") + "\n";
  return { heading, marker, body };
}

/** The awk script that prints the BACKLOG.md blocks for one
 * bottleneck title (headings `## Unfiled: <title> (P0, ...)`).
 * Pure. The output is bounded to the matching blocks; a file with
 * no such filing prints nothing. */
export function p0EntryReadScript(backlogPath: string, title: string): string {
  const lines = [
    "if [ ! -f " + shellQuote(backlogPath) + " ]; then exit 0; fi",
    "awk 'BEGIN {p=0; h=0}",
    "  /^## / {",
    "    if (h==1 && p==1) { for (i=1;i<=n;i++) print b[i] }",
    "    n=0; p=0; h=0;",
    "    if (index($0, \"## Unfiled: " + title + " (P0, \") == 1) { h=1 }",
    "  }",
    "  { n++; b[n]=$0; if (h==1 && index($0, \"fleet-ops-p0:\") > 0) p=1 }",
    "  END { if (h==1 && p==1) { for (i=1;i<=n;i++) print b[i] } }' " + shellQuote(backlogPath),
  ];
  return lines.join("\n");
}

/** Find the open (unanswered) P0s for a bottleneck among the
 * blocks the read script printed. An entry is answered when its
 * block carries a `- **Resolved:**` line. Pure. */
export function findOpenP0(blocks: string, bottleneck: string): OpenP0[] {
  const found: OpenP0[] = [];
  const chunks = blocks.split(/^## /m).filter((c) => c.trim() !== "");
  for (const chunk of chunks) {
    const lines = chunk.split("\n");
    const heading = "## " + (lines[0] ?? "").trim();
    const markerLine = lines.find((l) => l.includes("fleet-ops-p0: " + bottleneck + "/"));
    if (markerLine === undefined) continue;
    // The marker line ends with a sentence period ("- **Marker:**
    // fleet-ops-p0: build/2026-11-22.") — strip it so the marker
    // matches the rendered marker exactly.
    const marker = (markerLine.match(/fleet-ops-p0: [^\s]+/) ?? [""])[0].replace(/\.$/, "");
    const resolved = lines.some((l) => l.trim().startsWith("- **Resolved:**"));
    found.push({ bottleneck, marker, heading, resolved });
  }
  return found;
}

/** Assemble the workflow report. Pure. The verdict is "filed"
 * when this run filed a P0, "checked" when it ran clean and filed
 * nothing (the bottleneck is none/unknown, the bar failed, or an
 * open P0 already exists), "dry-run" when the plan is clean and
 * nothing was written, "failed" otherwise. */
export function buildBottleneckDetectReport(args: {
  bottleneckId: string;
  verdict: BottleneckDetectReport["verdict"];
  dryRun: boolean;
  owner: string;
  launchedBy?: string;
  cancelChecked: boolean;
  cancelled: boolean;
  date: string;
  windowDays: number;
  bottleneck: BottleneckFinding;
  bar: P0BarEvaluation;
  filed: boolean;
  filedMarker?: string;
  filedHeading?: string;
  openP0?: OpenP0;
  extraNotes?: string[];
}): BottleneckDetectReport {
  const notes: string[] = [...(args.extraNotes ?? [])];
  if (args.cancelled) {
    notes.push("run cancelled — bottleneck detection refused, nothing was written");
  }
  return {
    bottleneckId: args.bottleneckId,
    verdict: args.verdict,
    dryRun: args.dryRun,
    owner: args.owner,
    launchedBy: args.launchedBy,
    cancelChecked: args.cancelChecked,
    cancelled: args.cancelled,
    date: args.date,
    windowDays: args.windowDays,
    bottleneck: args.bottleneck,
    bar: args.bar,
    filed: args.filed,
    filedMarker: args.filedMarker,
    filedHeading: args.filedHeading,
    openP0: args.openP0,
    notes,
    knownLimit: BOTTLENECK_DETECT_KNOWN_LIMIT,
  };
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
      "bottleneck-detect: read trap failed unexpectedly for " +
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
 * — a half-written file must not report success. */
function writeTextFile(tmpPath: string, destPath: string, content: string): void {
  const chunks = splitHandoffChunks(content);
  for (let i = 0; i < chunks.length; i++) {
    const r = exec({ cmd: "/bin/sh", args: ["-c", chunkWriteScript(chunks[i], i, tmpPath)] });
    if (r.exitCode !== 0 || (r.stdout ?? "").trim() !== "CHUNK " + i) {
      throw new Error(
        "bottleneck-detect: write chunk " + i + " failed for " + destPath + ": " + JSON.stringify((r.stdout ?? "").slice(0, 200)),
      );
    }
  }
  const fin = exec({ cmd: "/bin/sh", args: ["-c", finalizeWriteScript(tmpPath, destPath, "json")] });
  if (fin.exitCode !== 0) {
    throw new Error("bottleneck-detect: write finalize failed for " + destPath + " (rc " + fin.exitCode + ")");
  }
  const summary = parseWriteSummary(fin.stdout ?? "");
  if (summary.path !== destPath) {
    throw new Error("bottleneck-detect: write summary names the wrong path: " + JSON.stringify(summary.path));
  }
}

// ------------------------------------------------------------------
// Entry.
// ------------------------------------------------------------------

export default function detectBottleneck(input: BottleneckDetectInput): BottleneckDetectReport {
  const dryRun = isPlainObject(input) && isPlainObject((input as JsonObject).run) && (input as BottleneckDetectInput).run.dryRun === true;
  const owner = isPlainObject(input) && typeof (input as JsonObject).owner === "string" ? ((input as JsonObject).owner as string) : "";
  const launchedBy =
    isPlainObject(input) && typeof (input as JsonObject).launchedBy === "string" ? ((input as JsonObject).launchedBy as string) : undefined;
  let cancelChecked = false;
  let cancelled = false;

  const refusedReport = (notes: string[], bottleneckId?: string, date?: string): BottleneckDetectReport =>
    buildBottleneckDetectReport({
      bottleneckId: bottleneckId ?? (typeof input?.run?.bottleneckId === "string" ? input.run.bottleneckId : ""),
      verdict: "failed",
      dryRun,
      owner,
      launchedBy,
      cancelChecked,
      cancelled,
      date: date ?? "",
      windowDays: 1,
      bottleneck: {
        kind: "unknown",
        share: null,
        medianPickupToLandedMs: null,
        itemsBlocked: 0,
        slowestWorkflow: null,
        detail: "bottleneck detection refused — see notes",
      },
      bar: { etaSavingMs: null, expectedSavingMs: null, costMs: null, probability: 1, passes: false, reason: "the run was refused — the bar was not evaluated" },
      filed: false,
      extraNotes: notes,
    });

  // Validate first, fail-closed. A null/absent run is refused,
  // never dereferenced (this workflow validates first, so it does
  // not have the defect).
  if (!isPlainObject(input)) return refusedReport(["bottleneck-detect: input is not an object"]);
  if (!isPlainObject((input as JsonObject).run)) {
    return refusedReport(["bottleneck-detect: input has no run object"]);
  }
  const run = (input as BottleneckDetectInput).run;
  const validationErrors = validateBottleneckDetectInput(input);
  if (validationErrors.length > 0) {
    return refusedReport(validationErrors, run.bottleneckId, run.date);
  }
  const project = (input as BottleneckDetectInput).project;
  const stateDir = project.stateDir;
  const windowDays = run.windowDays ?? THROUGHPUT_DEFAULT_WINDOW_DAYS;
  const stalledAfterMs = run.stalledAfterMs ?? THROUGHPUT_DEFAULT_STALLED_AFTER_MS;
  const ledgerTailLines = run.ledgerTailLines ?? THROUGHPUT_LEDGER_TAIL_LINES;

  // Step 0: mkdir the work dir (exec trap), then the cancel check.
  const mk = exec({ cmd: "mkdir", args: ["-p", project.workDir + "/tmp"] });
  if (mk.exitCode !== 0) {
    throw new Error("bottleneck-detect: cannot create workDir tmp " + project.workDir + "/tmp (rc " + mk.exitCode + ")");
  }
  if (typeof run.runId === "string" && run.runId !== "") {
    const check = exec({ cmd: "/bin/sh", args: ["-c", cancelCheckScript(stateDir, run.runId)] });
    if (check.exitCode === 2) {
      return refusedReport(["bottleneck-detect: cancel check: no queue entry for run " + run.runId], run.bottleneckId, run.date);
    }
    if (check.exitCode === 3) {
      return refusedReport(["bottleneck-detect: cancel check: " + (check.stdout ?? "").trim().slice(0, 200)], run.bottleneckId, run.date);
    }
    if (check.exitCode !== 0) {
      throw new Error(
        "bottleneck-detect: cancel check failed unexpectedly (rc " +
          check.exitCode +
          "): " +
          ((check.stderr ?? "") + (check.stdout ?? "")).slice(0, 200),
      );
    }
    let status: string;
    try {
      status = parseRunStatus(check.stdout ?? "");
    } catch (e) {
      throw new Error("bottleneck-detect: cancel status is malformed: " + (e as Error).message);
    }
    cancelChecked = true;
    if (status === "cancelled") {
      cancelled = true;
      return refusedReport(["bottleneck-detect: run " + run.runId + " is cancelled — detection refused, nothing was written"], run.bottleneckId, run.date);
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
      throw new Error("bottleneck-detect: clock trap failed (rc " + clock.exitCode + ")");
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
    throw new Error("bottleneck-detect: ledger tail trap failed unexpectedly (rc " + ledgerResult.exitCode + ")");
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

  // The ratchet log tail (a missing file is fine — no ratchet
  // activity; the last line, when present, rides the report's
  // notes as the most recent tighten/loosen).
  let ratchetLastLine: string | null = null;
  const ratchetResult = exec({
    cmd: "/bin/sh",
    args: ["-c", boundedTailScript(stateDir + "/ledger/workflow-ratchet.log", 5, THROUGHPUT_LEDGER_TAIL_MAX_BYTES)],
  });
  if (ratchetResult.exitCode === 0) {
    const tail = parseBoundedTail(ratchetResult.stdout ?? "");
    if (tail.lines.length > 0) ratchetLastLine = tail.lines[tail.lines.length - 1];
  }

  // The land queue file (48KB bound; missing is reported, invalid
  // refuses the run — a corrupt queue must not be parsed past).
  // The lenient read (fix round, Nov 22): an entry whose ONLY
  // defect is an out-of-vocabulary status is skipped-with-reason
  // (named in the report's notes, not counted); a "pending_qa"
  // entry is in the vocabulary and is never skipped — it rides
  // the derived file's `pendingQa` list.
  const queueRead = readFileViaTrap(run.queuePath, LAND_QUEUE_READ_MAX_BYTES);
  let queueItems: LandQueueEntry[] = [];
  let queueSkipped: QueueEntrySkip[] = [];
  let queueUpdated: string | null = null;
  let queueMissing = false;
  if (queueRead.kind === "missing") {
    queueMissing = true;
  } else if (queueRead.kind === "error") {
    return refusedReport(["bottleneck-detect: queue file unreadable: " + queueRead.reason], run.bottleneckId, run.date);
  } else if (queueRead.printed < queueRead.total) {
    return refusedReport(
      ["bottleneck-detect: queue file exceeds the " + LAND_QUEUE_READ_MAX_BYTES + "-byte read bound (" + queueRead.total + " bytes) — rotation needed, see BACKLOG.md"],
      run.bottleneckId,
      run.date,
    );
  } else {
    let queueJson: unknown;
    try {
      queueJson = JSON.parse(queueRead.content) as unknown;
    } catch (e) {
      return refusedReport(["bottleneck-detect: queue file is unparsable JSON: " + (e as Error).message.slice(0, 200)], run.bottleneckId, run.date);
    }
    const { items, skipped, errors } = validateQueueFileForRead(queueJson);
    if (errors.length > 0) {
      return refusedReport(errors, run.bottleneckId, run.date);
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
      "skipped " + queueSkipped.length + " queue entr" + (queueSkipped.length === 1 ? "y" : "ies") + ": " +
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
  // Nov 22 ~01:46 PST) — the same resolution 247 runs (manifest
  // `copiedAt`, else the copy dir mtime; earliest copy wins for a
  // multi-copy item). 248 re-derives the decomposition from the
  // sources, so it resolves the pickups itself rather than trusting
  // 247's report for them.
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
          "bottleneck-detect: copy-created trap failed unexpectedly for " +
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

  // Derive the throughput numbers from the sources (the same
  // derivation 247 runs — the two workflows agree by construction).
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

  // Cross-check against 247's report when one is supplied (a
  // mismatch is logged, never fatal). When the file is absent or
  // malformed, 248 derived from the sources — logged, not a
  // refusal.
  const crossCheckNotes: string[] = [];
  if (typeof run.throughputReportPath === "string" && run.throughputReportPath !== "") {
    const read = readFileViaTrap(run.throughputReportPath, THROUGHPUT_READ_MAX_BYTES);
    if (read.kind === "missing") {
      crossCheckNotes.push("no throughput report supplied at " + run.throughputReportPath + " — the decomposition was derived from the sources");
    } else if (read.kind === "error") {
      crossCheckNotes.push("throughput report unreadable (" + read.reason + ") — the decomposition was derived from the sources");
    } else if (read.printed < read.total) {
      crossCheckNotes.push("throughput report exceeds the read bound — the decomposition was derived from the sources");
    } else {
      let parsed: unknown;
      try {
        parsed = JSON.parse(read.content) as unknown;
      } catch {
        parsed = null;
      }
      if (parsed === null) {
        crossCheckNotes.push("throughput report is unparsable JSON — the decomposition was derived from the sources");
      } else {
        const validation = validateThroughputReportFile(parsed, run.date);
        if (!validation.valid) {
          crossCheckNotes.push("throughput report malformed (" + validation.reason + ") — the decomposition was derived from the sources");
        } else {
          const s = validation.section;
          const mismatches: string[] = [];
          if (s.tasksCompleted !== file.totals.tasksCompleted) mismatches.push("tasksCompleted " + s.tasksCompleted + " vs " + file.totals.tasksCompleted);
          if (s.landings !== file.totals.landings) mismatches.push("landings " + s.landings + " vs " + file.totals.landings);
          if (s.medianPickupToLandedMs !== file.totals.medianPickupToLandedMs) {
            mismatches.push("medianPickupToLandedMs " + s.medianPickupToLandedMs + " vs " + file.totals.medianPickupToLandedMs);
          }
          if (mismatches.length > 0) {
            crossCheckNotes.push("throughput report cross-check MISMATCH (derived numbers used): " + mismatches.join("; "));
          } else {
            crossCheckNotes.push("throughput report cross-check agrees (tasksCompleted " + s.tasksCompleted + ", landings " + s.landings + ")");
          }
        }
      }
    }
  } else {
    crossCheckNotes.push("no throughput report supplied — the decomposition was derived from the sources");
  }
  if (ratchetLastLine !== null) {
    crossCheckNotes.push("last ratchet line: " + ratchetLastLine.slice(0, 200));
  }

  const finding = identifyBottleneck({ file, entries: ledgerEntries });
  const bar = evaluateP0Bar({ finding, fixCostMs: run.fixCostMs, fixProbability: run.fixProbability });
  const { title } = bottleneckTitleAndArea(finding.kind, finding.slowestWorkflow);

  // Filing decision: a P0 files only when the bottleneck is the
  // machine's (machine-down / merge / queue-wait / build) AND the
  // bar passes. An open (unanswered) P0 for the same bottleneck
  // makes the filing a no-op — the open P0 rides the report.
  const fileable = (finding.kind === "machine-down" || finding.kind === "merge" || finding.kind === "queue-wait" || finding.kind === "build") && bar.passes;
  let openP0: OpenP0 | undefined;
  let filed = false;
  let filedMarker: string | undefined;
  let filedHeading: string | undefined;
  const filingNotes: string[] = [];

  if (fileable && !dryRun) {
    if (typeof run.backlogPath !== "string" || run.backlogPath === "") {
      return refusedReport(
        ["bottleneck-detect: the P0 bar passes for " + finding.kind + " but run.backlogPath is missing — the filing has no target; supply run.backlogPath"],
        run.bottleneckId,
        run.date,
      );
    }
    const read = exec({ cmd: "/bin/sh", args: ["-c", p0EntryReadScript(run.backlogPath, title)] });
    if (read.exitCode !== 0) {
      throw new Error("bottleneck-detect: P0 read trap failed (rc " + read.exitCode + "): " + ((read.stderr ?? "") + (read.stdout ?? "")).slice(0, 200));
    }
    const open = findOpenP0(read.stdout ?? "", finding.kind).filter((o) => !o.resolved);
    if (open.length > 0) {
      openP0 = open[0];
      filingNotes.push("an open P0 for " + finding.kind + " already exists (" + openP0.marker + ") — no second filing; the open P0 rides this report");
    } else {
      const entry = renderP0Entry({ finding, bar, date: run.date, source: "bottleneck-detect run " + run.bottleneckId + " on " + run.date });
      const tmpPath = tmpDir + "/p0-" + run.date + "-" + finding.kind + ".tmp";
      const chunks = splitHandoffChunks(entry.heading + "\n\n" + entry.body);
      for (let i = 0; i < chunks.length; i++) {
        const r = exec({ cmd: "/bin/sh", args: ["-c", backlogEntryChunkScript(chunks[i], i, tmpPath)] });
        if (r.exitCode !== 0 || (r.stdout ?? "").trim() !== "CHUNK " + i) {
          throw new Error("bottleneck-detect: P0 chunk " + i + " failed: " + JSON.stringify((r.stdout ?? "").slice(0, 200)));
        }
      }
      const appended = exec({ cmd: "/bin/sh", args: ["-c", backlogAppendScript(tmpPath, run.backlogPath)] });
      if (appended.exitCode !== 0) {
        throw new Error("bottleneck-detect: P0 append failed (rc " + appended.exitCode + "): " + JSON.stringify(((appended.stderr ?? "") + (appended.stdout ?? "")).slice(0, 200)));
      }
      let summary: { bytes: number; path: string };
      try {
        summary = parseWriteSummary(appended.stdout ?? "");
      } catch (e) {
        throw new Error("bottleneck-detect: P0 append summary is malformed: " + (e as Error).message);
      }
      if (summary.path !== run.backlogPath) {
        throw new Error("bottleneck-detect: P0 append wrote the wrong path: " + JSON.stringify(summary.path));
      }
      const verify = exec({ cmd: "/bin/sh", args: ["-c", p0EntryReadScript(run.backlogPath, title)] });
      if (verify.exitCode !== 0) {
        throw new Error("bottleneck-detect: P0 read-back failed (rc " + verify.exitCode + ")");
      }
      const written = findOpenP0(verify.stdout ?? "", finding.kind).filter((o) => !o.resolved);
      if (written.length === 0) {
        throw new Error("bottleneck-detect: P0 read-back failed — the entry is not present in " + run.backlogPath + " after append");
      }
      filed = true;
      filedMarker = entry.marker;
      filedHeading = entry.heading;
      filingNotes.push("P0 filed in BACKLOG.md: " + entry.heading + " (" + entry.marker + ")");
    }
  } else if (fileable && dryRun) {
    if (typeof run.backlogPath === "string" && run.backlogPath !== "") {
      const read = exec({ cmd: "/bin/sh", args: ["-c", p0EntryReadScript(run.backlogPath, title)] });
      if (read.exitCode === 0) {
        const open = findOpenP0(read.stdout ?? "", finding.kind).filter((o) => !o.resolved);
        if (open.length > 0) {
          openP0 = open[0];
          filingNotes.push("dry-run: an open P0 for " + finding.kind + " already exists (" + openP0.marker + ") — a real run would file nothing");
        }
      }
    }
    if (!openP0) {
      filingNotes.push("dry-run: would file a P0 for " + finding.kind + " in BACKLOG.md; nothing written");
    }
  } else if (!fileable) {
    filingNotes.push("no filing: " + bar.reason);
  }

  const verdict = dryRun ? "dry-run" : filed ? "filed" : "checked";
  return buildBottleneckDetectReport({
    bottleneckId: run.bottleneckId,
    verdict,
    dryRun,
    owner: input.owner,
    launchedBy: input.launchedBy,
    cancelChecked,
    cancelled,
    date: run.date,
    windowDays,
    bottleneck: finding,
    bar,
    filed,
    filedMarker,
    filedHeading,
    openP0,
    extraNotes: [...crossCheckNotes, ...pickupNotes, ...queueNotes, ...filingNotes, finding.detail, "bar: " + bar.reason],
  });
}
