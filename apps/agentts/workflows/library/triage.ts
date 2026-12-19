// triage — encode the backlog triage as a workflow (BRA-210).
//
// The fleet is expected to run the backlog autonomously, but the
// dependency graph and the code-area map live only in GOAL.md prose —
// Linear carries no relations on any r2 item, and no issue records
// its likely files. Triage is the PM's judgment per cycle. This
// workflow encodes it: read the open list from BACKLOG.md, record
// priority / dependencies / code area / what-it-blocks per filing,
// rank ready → gated-but-speculable → blocked → parked, and emit
// the ranked queue JSON + a drift note vs the BACKLOG.md order. It
// proposes order changes; it never makes them. The PM closes issues
// and decides order changes.
//
// BACKLOG.md is the open-list source (review-push first batch,
// item 2 — filing "triage reads its open list from frozen Linear
// and a Nov 20 GOAL.md order", BACKLOG.md line 4576). Linear is
// frozen (free-plan limit hit Nov 20) and GOAL.md's r2 priority
// order predates the loops landing, batch 41, the message queue,
// two-phase tier-1, and the incident-response milestone — so a
// week of filings exists only in BACKLOG.md and was invisible to
// triage. There is NO Linear call on the triage path anymore:
// the fetch step is gone, and the rank script reads BACKLOG.md
// from disk. GOAL.md's r2 order is dropped as an input — the
// settled order is BACKLOG.md's own file order (filings are
// appended in filing order; the re-triage record is the ordering
// authority). GOAL.md is still read by ONE step only: step 3b
// (checkUntriaged) uses its parallel-work map as the code-area
// vocabulary for triaging new filings — the map, not the order.
// The daily feed still reads GOAL.md's order (daily-feed.ts /
// scripts/daily-feed-publish.ts) and dependency-mapping only
// presence-guards GOAL.md — so after this change the three
// workflows do NOT read one order; re-pointing the daily feed is
// a separate decision, not this item (see the build report's
// hard-question 3 answer).
//
// What the manual triage does (the spec, from the PM lead's design,
// re-pointed at BACKLOG.md):
//
// 1. Read the open list from BACKLOG.md (headings + status):
//    every "## Unfiled:" filing, open unless its body carries an
//    explicit closure marker (see backlogFilingStatus — the rule
//    is fail-open: a landed-but-unmarked filing stays open and
//    gets triaged, visibly, rather than silently disappearing).
// 2. For each open filing, record: priority (its Priority bullet
//    / heading parenthetical), dependencies (its Parent /
//    Depends-on bullets + dependency sentences, open when
//    another open filing carries the id as its subject — heading
//    or Parent bullet — not on a passing mention), code area
//    (its own Code area bullet, else "unknown" — never invented),
//    what it blocks, decision-gated or not.
// 3. Rank: ready items first (not gated, dependencies closed or
//    unresolvable); then gated-but-speculable (BRA-157's territory
//    — triage flags them, it does not speculate); then blocked;
//    then parked / out-of-r2. Within a bucket the BACKLOG.md file
//    order is preserved — the queue reproduces the settled order
//    for the ranked items and never invents new order (see design
//    decision 5).
// 4. Output: a ranked queue JSON + a drift note vs the BACKLOG.md
//    order (unknown code areas, status-uncertain filings). The
//    drift note is the PM's decision input.
// 5. Write the queue + drift note to the r2 goal's hidden files
//    (a dated pair plus a stable ranked-queue.json so any reader
//    finds the latest without listing). Triage also owns dedup /
//    won't-fix recording: a won't-fix decision with a recorded
//    reason is a triage output.
//
// The workflow's steps (exec traps, direct adapter):
//
// 0. Validate the input (pure): project + run fields present,
//    owner present (never assume launcher == owner — the Director
//    launches with owner set to the PM lead and never owns).
//    Any failure refuses the run, writing nothing.
// 1. (No fetch step: there is no Linear call on the path. The
//    rank script reads BACKLOG.md from disk in step 3.)
// 2. Cancel check (when runId is present): read the run's status
//    from the queue.json in stateDir in-shell and refuse, writing
//    nothing, when it is cancelled — check-then-act before the
//    write step. The driver also checks before each drive step;
//    this is the workflow's own gate for the mutation. When runId
//    is absent the check is skipped (cancelChecked false).
// 3. Rank + write: a bun script (scripts/triage-rank.ts) reads
//    BACKLOG.md from disk, ranks it with the pure helpers in this
//    file, renders the drift note, and writes the outputs
//    atomically (write to a temp file, then rename —
//    a failure never leaves a partial output). Only a one-line
//    JSON summary returns. A missing BACKLOG.md, or one with no
//    open filings, refuses the run, writing nothing. In dry-run
//    mode the script computes but writes nothing.
// 3b. checkUntriaged (the PM triage step): a bun script
//    (scripts/triage-untriaged.ts) reads BACKLOG.md + GOAL.md from
//    disk, triages every filing that arrived since the last pass
//    (dependencies mapped, code areas assigned, priorities
//    re-ranked with ripple effects), writes the marker on each
//    triaged filing and a dated entry to the re-triage record,
//    atomically. Only a one-line JSON summary returns. A missing
//    BACKLOG.md skips the step with a note — the triage verdict is
//    unaffected. A step failure refuses the run (the step never
//    claims a triage without the record). In dry-run mode the
//    script computes but writes nothing. Runs after the step-2
//    cancel check, so a cancelled run returns before it.
// 4. Produce a triage report. The verdict is evidence, NOT
//    acceptance: the PM reviews the queue + drift note and decides
//    order changes. (Triage never closes, merges, or decides
//    acceptance — that rule holds everywhere in the set.)
//
// Design decisions:
//
// 1. The ranking is deterministic from BACKLOG.md as read. It
//    cannot see dependencies or code areas not recorded in the
//    filings: a filing with no Code area bullet is recorded as
//    "unknown" and flagged in the drift note — never invented.
// 2. Dependencies come from the filing's Parent / Depends-on /
//    Dependency bullets plus dependency sentences in its body
//    ("depends on" / "blocked by" / "needs" / "requires" /
//    "gated on" + a BRA id → a dependency; "unblocks" / "gates" /
//    "blocks" + a BRA id → this filing blocks that one). A
//    dependency is open when another OPEN filing carries the id
//    as its subject (its heading, or its Parent / Depends-on /
//    Dependency bullet) — a passing mention in prose does not
//    block. A dependency naming no filing at all is recorded,
//    not resolved — the queue carries it, the PM judges it.
// 3. Decision-gated is detected from the body
//    ("decision-gated", "awaiting Brandon", "Brandon's call /
//    decision"). A gated filing that is otherwise ready goes to
//    gated-but-speculable; triage flags it and does not speculate.
// 4. Bucket precedence: won't-fix → parked; out-of-r2 or
//    parallel-track (body markers) → parked; open dependency →
//    blocked; decision-gated → gated-but-speculable; otherwise
//    ready. A blocked filing stays blocked even when it is also
//    decision-gated — a concrete unlanded dependency is the
//    binding constraint.
// 5. Sort is (bucket, BACKLOG.md file position, priority, key).
//    The BACKLOG.md order is therefore reproduced WITHIN each
//    bucket, and priority never reorders — file position is the
//    settled order (filings are appended in filing order; the
//    re-triage record is the ordering authority). Priority is
//    carried on each item for the PM, and only breaks ties that
//    file position cannot (none — positions are unique).
//    Priority-vs-position drift is NOT emitted on this path:
//    on BACKLOG.md scale it is noise, not signal — measured on
//    the real file (Nov 29, 2026: 457 of 478 open filings would
//    flag, because filing order is chronological, not
//    priority-sorted). The PM re-orders through the re-triage
//    record, not through drift flags.
// 6. Status is fail-open by design (see backlogFilingStatus):
//    a filing is closed only on an explicit closure marker; a
//    landed-but-unmarked filing stays open and is triaged,
//    visibly. Filings whose bodies mention CLOSED / LANDED /
//    MERGED without matching a closure marker are flagged
//    "uncertain-status" in the drift note — the PM verifies them.
//    The closure vocabulary is the documented list, not a guess:
//    the M29 filing (BACKLOG.md line 3521) records that the file
//    has no uniform status field, so this rule is the uniform
//    field until the M29 work lands.
// 7. Trap-stdout budget: the same ~60KB cap as merge. The rank
//    trap returns one JSON summary line (counts + top 5 ids +
//    the first 50 drift entries + the truncated total, never the
//    queue). The full drift list lives in the drift-note file on
//    disk. The cap is load-bearing, not theoretical: measured on
//    the real BACKLOG.md (Nov 29, 2026) the full drift list is
//    266 entries / ~52KB — already close to the cap, and it grows
//    with the file — while the truncated summary is ~10KB. The
//    cancel trap returns one STATUS line. No trap returns a
//    listing, a manifest, or a full queue.
//
// Legacy (kept, not called by the workflow): parseLinearIssues,
// linearListScript, parseFetchSummary, rankIssues, parseGoalOrder
// and the Linear fetch machinery below. The workflow's live path
// no longer calls any of them — they are pinned by §C tests and
// parseGoalOrder is still read by the daily feed
// (daily-feed.ts, scripts/daily-feed-publish.ts). Removing them
// is a test-rewrite + cross-workflow change, not this item; the
// build report records the deferral. The Linear CLI binary path
// (TRIAGE_LINEAR_BIN) and the input's linearProject / linearBin /
// limit fields are retained for input-contract stability (dispatch
// constructs triage inputs with them) and are validated but never
// invoked — grep the workflow function: no Linear call remains.
//
// Known v0 limits, carried verbatim in every report:
//
// - The ranking sees only what BACKLOG.md records: dependencies
//   and code areas not written in the filings are unknown, never
//   inferred. Status is fail-open: a filing is closed only on an
//   explicit closure marker (see backlogFilingStatus), so a
//   landed-but-unmarked filing is triaged as open until the PM
//   marks it — and a filing whose body mentions CLOSED / LANDED /
//   MERGED without matching a marker is flagged uncertain-status
//   in the drift note.
// - The settled order is BACKLOG.md's file order. GOAL.md's r2
//   order is no longer read by the rank path; the daily feed
//   still reads it, so the workflows do not share one order (see
//   the header). Step 3b still reads GOAL.md's parallel-work map
//   as its code-area vocabulary; a GOAL.md rewrite that moves
//   that map breaks step 3b loudly (the run refuses) instead of
//   misranking silently.
// - The rank summary carries at most the first 50 drift entries
//   (TRIAGE_BACKLOG_DRIFT_MAX) plus the truncated total — the full
//   list is in the drift-note file on disk, and the report notes
//   the truncation. A triage that read only the report's drift
//   list would see a prefix; the file is the complete record.
// - Cancellation is check-then-act before the write step only; the
//   driver also checks before each drive step. A cancel landing
//   mid-slice still finishes that slice's read (read-only).
// - A false pass — a test that passes for the wrong reason — is NOT
//   diagnosed by this workflow (same limit as BRA-126/verify-fix).

import { exec } from "../../src/agentts";

/** Default Linear CLI (the launcher may override it in the input —
 * the test passes a stub). */
export const TRIAGE_LINEAR_BIN = "/opt/hatch/bin/linear";
/** Default bun binary. */
export const TRIAGE_BUN_PATH = "/opt/hatch-image/bin/bun";

/** One Linear issue, as returned by `linear call-tool
 * --name list_issues` (the MCP envelope's inner issues JSON). */
export interface LinearIssue {
  id: string;
  title: string;
  description: string;
  status: string;
  statusType: string;
  priority: { value: number; name: string } | null;
  url: string;
}

/** One numbered item of the GOAL.md r2 priority order. */
export interface GoalOrderItem {
  /** The BRA ids in this item, in order (an item may carry several,
   * e.g. "BRA-216 lead workflows + BRA-210 triage"). */
  ids: string[];
  /** The item's text (for the done marker). */
  text: string;
  /** True when the item's text marks it done/closed/landed. */
  done: boolean;
}

/** The GOAL.md r2 order, as parsed. */
export interface GoalOrder {
  /** The numbered chain, in order (items 1–10 in the current GOAL.md). */
  ordered: GoalOrderItem[];
  /** Flattened ordered ids, first-appearance order. */
  orderedIds: string[];
  /** Supporting fixes (fold in as they block). */
  supporting: string[];
  /** Parallel-track items (their own gate, not r2). */
  parallelTrack: string[];
  /** Out-of-r2 items (r3 / parked). */
  outOfR2: string[];
}

/** One code-area record from the GOAL.md parallel-work map. */
export interface CodeAreaEntry {
  area: string;
  files: string[];
}

/** One ranked queue item (the BRA-160 handoff — fixed here). */
export interface RankedQueueItem {
  issueId: string;
  title: string;
  priority: string;
  bucket: "ready" | "gated-but-speculable" | "blocked" | "parked";
  dependencies: string[];
  codeArea: string;
  /** Likely files from the parallel-work map (empty when unknown). */
  files: string[];
  blocks: string[];
  decisionGated: boolean;
  notes: string[];
}

/** The ranked queue JSON (the BRA-160 handoff). */
export interface RankedQueue {
  generatedAt: string;
  source: string;
  triageId: string;
  counts: {
    open: number;
    ready: number;
    gatedButSpeculable: number;
    blocked: number;
    parked: number;
    duplicates: number;
    wontFix: number;
  };
  items: RankedQueueItem[];
}

/** One drift entry: a flag for the PM, never an order change. */
export interface DriftEntry {
  kind: "unslotted" | "priority-vs-position" | "stale-state" | "unknown-code-area" | "uncertain-status";
  issueId: string;
  detail: string;
}

/** A won't-fix decision to record (supplied by the launcher). */
export interface WontFixEntry {
  issueId: string;
  reason: string;
}

/** Per-project config (mechanics §3 — the same shape for every
 * lead workflow). The workflow never reads agentts.project.json
 * itself; the launcher inlines it here. linearProject is retained
 * for input-contract stability (dispatch constructs triage inputs
 * with it); the workflow makes no Linear call and never reads it. */
export interface TriageProjectConfig {
  /** Linear project id/key (e.g. "P-BRA-2"). Retained, unread. */
  linearProject: string;
  /** Absolute path of the project's repo (the live tree). */
  repo: string;
  /** Absolute path of the project's AgentTS state dir. */
  stateDir: string;
  /** Lead roster: role -> chat/session id. Carried for future
   * per-lead routing; triage does not dispatch. */
  roster: Record<string, string>;
  /** Numeric thresholds the workflow enforces (unused by triage
   * v0 — carried for the set). */
  thresholds?: Record<string, number>;
}

/** Per-run triage input (the workflow's own contract). */
export interface TriageRunInput {
  /** e.g. "BRA-210-TRIAGE-2026-11-21". */
  triageId: string;
  /** Directory containing GOAL.md (input — the order + map source). */
  goalDir: string;
  /** Dated queue JSON output path. */
  queuePath: string;
  /** Dated drift-note output path. */
  driftNotePath: string;
  /** Stable ranked-queue.json output path (same content, overwritten). */
  stableQueuePath: string;
  /** Absolute scratch dir (work files). Created by the workflow. */
  workDir: string;
  /** Linear list limit (default 200). Retained for input-contract
   * stability (dispatch constructs triage inputs with it); the
   * workflow makes no Linear call and never reads it. */
  limit?: number;
  /** Linear CLI (default /opt/hatch/bin/linear). Retained for
   * input-contract stability; the workflow makes no Linear call
   * and never reads it. */
  linearBin?: string;
  /** bun binary (default /opt/hatch-image/bin/bun). */
  bunPath?: string;
  /** Plan the triage but write nothing (default false). */
  dryRun?: boolean;
  /** Won't-fix decisions to record (each parks its item with the reason). */
  wontFix?: WontFixEntry[];
  /** The run's own id — when present, the workflow checks the run's
   * cancelled flag in stateDir/queue.json before writing. */
  runId?: string;
}

/** Input to the triage workflow (two layers, mechanics §3). */
export interface TriageInput {
  project: TriageProjectConfig;
  run: TriageRunInput;
  /** Launching session (provenance). */
  launchedBy?: string;
  /** Owning session — the session that executes and drives the run
   * (the PM lead). Required: never assume launcher == owner. */
  owner: string;
}

/** The triage report — the workflow's output, for the PM's review. */
export interface TriageReport {
  triageId: string;
  /** "triaged" means the queue + drift note were written and the
   * counts check out. "dry-run" means the plan is clean and nothing
   * was written. "failed" means the triage did not happen. None of
   * these is acceptance: the PM reviews the queue + drift note and
   * decides order changes. */
  verdict: string;
  dryRun: boolean;
  owner: string;
  launchedBy?: string;
  /** The cancelled flag was checked before the write step. */
  cancelChecked: boolean;
  /** The run was cancelled when checked. */
  cancelled: boolean;
  /** Open filings in the BACKLOG.md open list. */
  open: number;
  counts: RankedQueue["counts"];
  queuePath: string;
  driftNotePath: string;
  stableQueuePath: string;
  drift: DriftEntry[];
  /** Drift entries past the summary cap (TRIAGE_BACKLOG_DRIFT_MAX)
   * that this report does not carry — the full list is in the
   * drift-note file, and the notes name the truncation. 0 when the
   * report carries the whole list. */
  driftTruncated: number;
  /** Filing keys seen more than once in the BACKLOG.md open list (deduped). */
  duplicates: string[];
  wontFix: WontFixEntry[];
  /** The known v0 limits, carried verbatim in every report. */
  knownLimit: string;
  /** Every discrepancy, named with its counts. Empty when triaged. */
  notes: string[];
  /** The untriaged step (step 3b) ran against a BACKLOG.md in the
   * goal dir. False when the step was skipped (no BACKLOG.md) or
   * the run refused before it. */
  untriagedChecked: boolean;
  /** Filings the step found this pass. */
  untriagedFound: number;
  /** Filings the step triaged this pass. */
  untriagedTriaged: number;
  /** Filings skipped this pass (already marked or triaged as
   * filed). */
  untriagedSkipped: number;
  /** The step's triage changed the settled order (a filing was
   * placed in the order, or a P0 was bumped to P1). */
  untriagedOrderChanged: boolean;
  /** Ripple bumps recorded this pass (proposed re-ranks, never
   * applied to the bumped filing's text). */
  untriagedBumps: string[];
  /** The BACKLOG.md the step read (and wrote to, unless dry-run
   * or skipped). */
  untriagedRecordPath: string;
  /** The step's note: why it skipped, or its counts. */
  untriagedNote: string;
}

/** The rank script's one-line JSON summary (returned by the rank trap).
 * The drift list in it is capped at the first
 * TRIAGE_BACKLOG_DRIFT_MAX entries plus the truncated total — the
 * full list is in the drift-note file on disk, and the report notes
 * the truncation. The queue itself, with all items, never crosses
 * a trap boundary. */
export interface RankSummary {
  ok: boolean;
  open: number;
  counts: RankedQueue["counts"];
  driftCount: number;
  drift: DriftEntry[];
  /** Drift entries past the cap that the summary does not carry
   * (TRIAGE_BACKLOG_DRIFT_MAX) — the full list is in the
   * drift-note file on disk. 0 when nothing was truncated. */
  driftTruncated: number;
  duplicates: string[];
  queuePath: string;
  driftNotePath: string;
  stableQueuePath: string;
  bytesWritten: number;
  top: string[];
}

export const TRIAGE_KNOWN_LIMIT =
  "v0 limit: the ranking sees only what BACKLOG.md records - dependencies and code areas not written in the filings are unknown, never inferred; status is fail-open - a filing is closed only on an explicit closure marker (see backlogFilingStatus), so a landed-but-unmarked filing is triaged as open until the PM marks it, and a filing whose body mentions CLOSED / LANDED / MERGED without matching a marker is flagged uncertain-status in the drift note; the settled order is BACKLOG.md's file order - GOAL.md's r2 order is no longer read by the rank path, the daily feed still reads it, so the workflows do not share one order, and step 3b still reads GOAL.md's parallel-work map as its code-area vocabulary; the rank summary carries at most the first 50 drift entries plus the truncated total - the full list is in the drift-note file on disk, and the report notes the truncation; cancellation is check-then-act before the write step only - the driver also checks before each drive step, and a cancel landing mid-slice still finishes that slice's read (read-only); a false pass - a test that passes for the wrong reason - is NOT diagnosed by this workflow (same limit as BRA-126/verify-fix).";

/** Single-quote a string for /bin/sh. Pure. */
export function shellQuote(s: string): string {
  return "'" + s.replace(/'/g, "'\\''") + "'";
}

/** Expand every BRA reference in a text, in first-appearance order,
 * deduped. Ranges expand (BRA-148–153 and BRA-148-153 both give
 * 148..153); slash lists expand too (BRA-134/135/136 gives 134,
 * 135, 136 — the bare numbers carry no BRA- prefix). One
 * left-to-right pass, so the order is the text's order: separate
 * passes (ranges first, then slash lists, then plain ids) reordered
 * the result — the range BRA-148–153 came out before BRA-154 even
 * though the text lists 154 first — and the supporting order feeds
 * positionOf, so a wrong order misranks supporting fixes. Pure —
 * unit-tested directly. */
export function expandIssueRefs(text: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (id: string): void => {
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  };
  const re = /BRA-(\d+)(?:\s*[–-]\s*(\d{1,3})\b|((?:\/\d{1,3})+))?/g;
  for (const m of text.matchAll(re)) {
    const start = parseInt(m[1], 10);
    if (m[2] !== undefined) {
      // Range: BRA-148–153 / BRA-148-153.
      const end = parseInt(m[2], 10);
      if (end > start && end - start <= 500) {
        for (let n = start; n <= end; n++) push("BRA-" + n);
      } else {
        push("BRA-" + m[1]);
      }
    } else if (m[3] !== undefined) {
      // Slash list: BRA-134/135/136.
      push("BRA-" + m[1]);
      for (const n of m[3].slice(1).split("/")) push("BRA-" + n);
    } else {
      push("BRA-" + m[1]);
    }
  }
  return out;
}

/** Parse the `linear call-tool --name list_issues` output: the MCP
 * envelope whose content[0].text is the inner issues JSON. LEGACY —
 * the workflow no longer fetches from Linear (the open list is
 * BACKLOG.md); kept because §C pins it and the daily feed still
 * reads Linear-adjacent shapes. Pure — unit-tested directly.
 * Throws loudly on any malformation: a triage run from a
 * misparsed list would rank the wrong backlog. */
export function parseLinearIssues(text: string): LinearIssue[] {
  let envelope: unknown;
  try {
    envelope = JSON.parse(text);
  } catch (e) {
    throw new Error("triage: linear output is not valid JSON: " + (e as Error).message);
  }
  if (typeof envelope !== "object" || envelope === null || Array.isArray(envelope)) {
    throw new Error("triage: linear output is not a JSON object");
  }
  const env = envelope as Record<string, unknown>;
  const result = env.result as Record<string, unknown> | undefined;
  if (typeof result !== "object" || result === null) {
    throw new Error("triage: linear output has no result object");
  }
  const content = result.content as unknown;
  if (!Array.isArray(content) || content.length === 0 || typeof content[0] !== "object" || content[0] === null) {
    throw new Error("triage: linear output has no content block");
  }
  const innerText = (content[0] as Record<string, unknown>).text;
  if (typeof innerText !== "string" || innerText === "") {
    throw new Error("triage: linear output content has no text");
  }
  let inner: unknown;
  try {
    inner = JSON.parse(innerText);
  } catch (e) {
    throw new Error("triage: linear issues JSON is not valid JSON: " + (e as Error).message);
  }
  if (typeof inner !== "object" || inner === null || Array.isArray(inner)) {
    throw new Error("triage: linear issues JSON is not a JSON object");
  }
  const issues = (inner as Record<string, unknown>).issues;
  if (!Array.isArray(issues)) {
    throw new Error("triage: linear issues JSON has no issues array");
  }
  const out: LinearIssue[] = [];
  for (const raw of issues as unknown[]) {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      throw new Error("triage: linear issue is not a JSON object");
    }
    const o = raw as Record<string, unknown>;
    if (typeof o.id !== "string" || o.id === "") {
      throw new Error("triage: linear issue has no id string");
    }
    if (typeof o.title !== "string") {
      throw new Error("triage: linear issue " + JSON.stringify(o.id) + " has no title string");
    }
    if (typeof o.statusType !== "string" || o.statusType === "") {
      throw new Error("triage: linear issue " + JSON.stringify(o.id) + " has no statusType string");
    }
    let priority: { value: number; name: string } | null = null;
    if (o.priority !== null && o.priority !== undefined) {
      if (typeof o.priority !== "object" || Array.isArray(o.priority)) {
        throw new Error("triage: linear issue " + JSON.stringify(o.id) + " has no priority object");
      }
      const p = o.priority as Record<string, unknown>;
      if (typeof p.value !== "number" || typeof p.name !== "string") {
        throw new Error("triage: linear issue " + JSON.stringify(o.id) + " has no priority value/name");
      }
      priority = { value: p.value as number, name: p.name as string };
    }
    out.push({
      id: o.id as string,
      title: o.title as string,
      description: typeof o.description === "string" ? (o.description as string) : "",
      status: typeof o.status === "string" ? (o.status as string) : "",
      statusType: o.statusType as string,
      priority,
      url: typeof o.url === "string" ? (o.url as string) : "",
    });
  }
  return out;
}

/** Parse the GOAL.md r2 priority order section. Pure — unit-tested
 * directly. Throws loudly when the section or any of its parts is
 * missing: a triage run without the order would invent one. The
 * section is the "**r2 priority order" bullet, ending at the next
 * top-level bullet; the numbered chain is split on "N. " markers;
 * the trailing sentences are split off by their markers
 * ("Supporting fixes", "Parallel track:", "Out of r2:"). The
 * supporting list is only the parenthesized list after "Supporting
 * fixes" — later sentences in that stretch (e.g. the BRA-155
 * closure sentence) are not listings. */
export function parseGoalOrder(goalText: string): GoalOrder {
  const marker = "**r2 priority order";
  const start = goalText.indexOf(marker);
  if (start < 0) {
    throw new Error("triage: GOAL.md has no r2 priority order section");
  }
  const rest = goalText.slice(start);
  const nextBullet = rest.indexOf("\n- **", marker.length);
  const section = nextBullet < 0 ? rest : rest.slice(0, nextBullet);
  // The numbered chain: split on "N. " markers (lookahead so the
  // number stays with its chunk). The first chunk is the header.
  const chunks = section.split(/(?=\b\d{1,2}\.\s)/);
  const ordered: GoalOrderItem[] = [];
  let trailing = "";
  for (const chunk of chunks) {
    const m = chunk.match(/^(\d{1,2})\.\s/);
    if (!m) continue;
    // The last numbered chunk also carries the trailing sentences
    // (Supporting fixes / Parallel track / Out of r2) — split them
    // off at their markers.
    let body = chunk;
    for (const tm of ["Supporting fixes", "Parallel track:", "Out of r2:"]) {
      const idx = body.indexOf(tm);
      if (idx >= 0) {
        if (trailing === "") trailing = body.slice(idx);
        body = body.slice(0, idx);
      }
    }
    // The item's subject ids are the refs in its lead — the text
    // before the first parenthetical. A parenthetical is a note
    // about the item, not a listing: item 2 "(completes on the
    // BRA-159 acceptance run)" says when the pilot completes, and
    // expanding the whole chunk put BRA-159 in item 2 as well as
    // item 3 — double stale-state entries and a wrong position.
    // (A future item whose subject id appears only inside a paren
    // would drop out of the chain and surface as unslotted drift —
    // visible, not silent.) The done marker is read from the full
    // body — item 1's "(done Nov 20)" lives inside its paren.
    const lead = body.split("(")[0];
    const ids = expandIssueRefs(lead);
    if (ids.length === 0) continue;
    ordered.push({ ids, text: body.trim(), done: /done|closed|landed/i.test(body) });
  }
  if (ordered.length === 0) {
    throw new Error("triage: GOAL.md r2 priority order has no numbered items");
  }
  // The trailing sentences: supporting / parallel track / out of r2.
  // The supporting list is ONLY the parenthesized list after
  // "Supporting fixes" — the sentences that follow it are not part
  // of the list. (The real GOAL.md says "BRA-155 closes when the Quality
  // lead verifies real items end to end." right after the list; a
  // whole-slice expansion counted BRA-155 as a supporting fix, but
  // the brief's known drift is BRA-155 unslotted — the sentence is
  // a closure criterion, not a listing. Taking the parens group
  // keeps it unslotted.)
  const supportingMarker = "Supporting fixes";
  const parallelMarker = "Parallel track:";
  const outMarker = "Out of r2:";
  const sIdx = trailing.indexOf(supportingMarker);
  const pIdx = trailing.indexOf(parallelMarker);
  const oIdx = trailing.indexOf(outMarker);
  if (sIdx < 0 || pIdx < 0 || oIdx < 0) {
    throw new Error("triage: GOAL.md r2 priority order is missing its supporting / parallel-track / out-of-r2 parts");
  }
  const supportParen = trailing.slice(sIdx, pIdx).match(/\(\s*([^)]*)\)/);
  if (supportParen === null) {
    throw new Error("triage: GOAL.md supporting fixes have no parenthesized issue list");
  }
  const supporting = expandIssueRefs(supportParen[1]);
  if (supporting.length === 0) {
    throw new Error("triage: GOAL.md supporting fixes list has no issue references");
  }
  const parallelTrack = expandIssueRefs(trailing.slice(pIdx, oIdx));
  const outOfR2 = expandIssueRefs(trailing.slice(oIdx));
  const orderedIds: string[] = [];
  for (const item of ordered) {
    for (const id of item.ids) {
      if (!orderedIds.includes(id)) orderedIds.push(id);
    }
  }
  return { ordered, orderedIds, supporting, parallelTrack, outOfR2 };
}

/** Parse the GOAL.md parallel-work map section into
 * issueId -> {area, files}. Pure — unit-tested directly. Each
 * bullet "- **Area** — ..." contributes its area name and, for
 * every BRA-id group in the bullet, the backticked paths in the
 * parenthetical that follows the group. An issue in no bullet is
 * absent from the map (code area "unknown"). Throws loudly when
 * the section is missing. */
export function parseParallelWorkMap(goalText: string): Record<string, CodeAreaEntry> {
  const marker = "## Parallel-work map";
  const start = goalText.indexOf(marker);
  if (start < 0) {
    throw new Error("triage: GOAL.md has no parallel-work map section");
  }
  const rest = goalText.slice(start);
  const nextHeading = rest.indexOf("\n## ", marker.length);
  const section = nextHeading < 0 ? rest : rest.slice(0, nextHeading);
  const out: Record<string, CodeAreaEntry> = {};
  for (const line of section.split("\n")) {
    if (!line.startsWith("- **")) continue;
    const areaMatch = line.match(/^-\s*\*\*([^*]+)\*\*/);
    if (!areaMatch) continue;
    const area = areaMatch[1].trim();
    const afterDash = line.slice(areaMatch[0].length);
    // Groups: a BRA-id list, optionally followed by a parenthetical
    // with the files for that group.
    const groupRe = /((?:BRA-\d+(?:\s*,\s*BRA-\d+)*))\s*(\(([^)]*)\))?/g;
    for (const gm of afterDash.matchAll(groupRe)) {
      const ids = expandIssueRefs(gm[1]);
      const files: string[] = [];
      if (gm[3] !== undefined) {
        for (const fm of gm[3].matchAll(/`([^`]+)`/g)) files.push(fm[1]);
      }
      for (const id of ids) {
        if (out[id] === undefined) out[id] = { area, files };
      }
    }
  }
  return out;
}

/** Classify one issue's description: its dependencies, what it
 * blocks, and whether it is decision-gated. Pure — unit-tested
 * directly. Sentence-level rules: a sentence with "depends on" /
 * "blocked by" / "needs" / "requires" / "gated on" + a BRA id names
 * a dependency; a sentence with "unblocks" / "gates" / "blocks" +
 * a BRA id names something this item blocks; a sentence with
 * "decision-gated" / "awaiting Brandon" / "Brandon's call" /
 * "Brandon's decision" marks the item decision-gated. */
export function classifyDependency(description: string): {
  dependencies: string[];
  blocks: string[];
  decisionGated: boolean;
} {
  const dependencies: string[] = [];
  const blocks: string[] = [];
  let decisionGated = false;
  const pushUnique = (arr: string[], id: string): void => {
    if (!arr.includes(id)) arr.push(id);
  };
  for (const sentence of description.split(/(?<=[.!?])\s+/)) {
    const refs = expandIssueRefs(sentence);
    if (/decision-gated|awaiting Brandon|Brandon's call|Brandon's decision/i.test(sentence)) {
      decisionGated = true;
    }
    if (refs.length === 0) continue;
    if (/depends on|blocked by|\bneeds\b|requires|gated on/i.test(sentence)) {
      for (const id of refs) pushUnique(dependencies, id);
    }
    if (/unblocks|\bgates\b|\bblocks\b/i.test(sentence)) {
      for (const id of refs) pushUnique(blocks, id);
    }
  }
  return { dependencies, blocks, decisionGated };
}

/** Linear priority value for sorting (lower = higher priority).
 * None (0) sorts last. Pure. */
export function prioritySortValue(priority: { value: number; name: string } | null): number {
  if (priority === null || priority.value === 0) return 5;
  return priority.value;
}

/** Rank the open issues. Pure — unit-tested directly. Returns the
 * ranked queue items, the drift entries for the PM, and the
 * duplicate ids found in the Linear list. Bucket precedence:
 * won't-fix → parked; out-of-r2 or parallel-track → parked; open
 * dependency → blocked; decision-gated → gated-but-speculable;
 * otherwise ready. Sort is (bucket, GOAL.md position, Linear
 * priority, id). */
export function rankIssues(args: {
  issues: LinearIssue[];
  goal: GoalOrder;
  codeMap: Record<string, CodeAreaEntry>;
  wontFix?: WontFixEntry[];
}): { items: RankedQueueItem[]; drift: DriftEntry[]; duplicates: string[]; open: number } {
  const openIssues = args.issues.filter((i) => ["unstarted", "started", "backlog"].includes(i.statusType));
  const open = openIssues.length;
  const openSet = new Set(openIssues.map((i) => i.id));
  const wontFixById = new Map<string, string>();
  for (const w of args.wontFix ?? []) wontFixById.set(w.issueId, w.reason);
  const duplicates: string[] = [];
  const seen = new Set<string>();
  const deduped: LinearIssue[] = [];
  for (const issue of openIssues) {
    if (seen.has(issue.id)) {
      if (!duplicates.includes(issue.id)) duplicates.push(issue.id);
      continue;
    }
    seen.add(issue.id);
    deduped.push(issue);
  }
  const positionOf = (id: string): number => {
    for (let i = 0; i < args.goal.ordered.length; i++) {
      if (args.goal.ordered[i].ids.includes(id)) return i;
    }
    const sIdx = args.goal.supporting.indexOf(id);
    if (sIdx >= 0) return 1000 + sIdx;
    return Number.POSITIVE_INFINITY;
  };
  const items: RankedQueueItem[] = [];
  for (const issue of deduped) {
    const cls = classifyDependency(issue.description);
    const code = args.codeMap[issue.id];
    const codeArea = code === undefined ? "unknown" : code.area;
    const files = code === undefined ? [] : code.files;
    const wontFixReason = wontFixById.get(issue.id);
    const isOut = args.goal.outOfR2.includes(issue.id);
    const isParallel = args.goal.parallelTrack.includes(issue.id);
    const openDeps = cls.dependencies.filter((d) => openSet.has(d));
    let bucket: RankedQueueItem["bucket"];
    const notes: string[] = [];
    if (wontFixReason !== undefined) {
      bucket = "parked";
      notes.push("won't-fix: " + wontFixReason);
    } else if (isOut || isParallel) {
      bucket = "parked";
      notes.push(isOut ? "out of r2" : "parallel track — its own gate, not r2");
    } else if (openDeps.length > 0) {
      bucket = "blocked";
      notes.push("blocked by open: " + openDeps.join(", "));
    } else if (cls.decisionGated) {
      bucket = "gated-but-speculable";
      notes.push("decision-gated — flagged, not speculated");
    } else {
      bucket = "ready";
    }
    if (codeArea === "unknown") notes.push("unknown code area");
    if (positionOf(issue.id) === Number.POSITIVE_INFINITY && !isOut && !isParallel) {
      notes.push("not in the GOAL.md r2 order");
    }
    items.push({
      issueId: issue.id,
      title: issue.title,
      priority: issue.priority === null ? "None" : issue.priority.name,
      bucket,
      dependencies: cls.dependencies,
      codeArea,
      files,
      blocks: cls.blocks,
      decisionGated: cls.decisionGated,
      notes,
    });
  }
  const bucketOrder: Record<RankedQueueItem["bucket"], number> = {
    ready: 0,
    "gated-but-speculable": 1,
    blocked: 2,
    parked: 3,
  };
  items.sort((a, b) => {
    const byBucket = bucketOrder[a.bucket] - bucketOrder[b.bucket];
    if (byBucket !== 0) return byBucket;
    const pa = positionOf(a.issueId);
    const pb = positionOf(b.issueId);
    if (pa !== pb) return pa - pb;
    const prioA = prioritySortValue(deduped.find((i) => i.id === a.issueId)?.priority ?? null);
    const prioB = prioritySortValue(deduped.find((i) => i.id === b.issueId)?.priority ?? null);
    if (prioA !== prioB) return prioA - prioB;
    return a.issueId < b.issueId ? -1 : a.issueId > b.issueId ? 1 : 0;
  });
  // Drift: unslotted, priority-vs-position, stale-state,
  // unknown-code-area. One entry per issue per kind (the
  // priority-vs-position entry names the first lower-priority item
  // that precedes it in the GOAL.md order).
  const drift: DriftEntry[] = [];
  const priorityOf = (id: string): number =>
    prioritySortValue(deduped.find((i) => i.id === id)?.priority ?? null);
  for (const item of items) {
    const pos = positionOf(item.issueId);
    if (pos === Number.POSITIVE_INFINITY && !args.goal.outOfR2.includes(item.issueId) && !args.goal.parallelTrack.includes(item.issueId)) {
      drift.push({
        kind: "unslotted",
        issueId: item.issueId,
        detail: "not in the GOAL.md r2 order (no chain position, not a supporting fix, not out of r2)",
      });
    }
    if (pos !== Number.POSITIVE_INFINITY) {
      const myPrio = priorityOf(item.issueId);
      let firstLower: string | null = null;
      let firstLowerPrio = "";
      for (const other of items) {
        if (other.issueId === item.issueId) continue;
        const oPos = positionOf(other.issueId);
        if (oPos === Number.POSITIVE_INFINITY || oPos >= pos) continue;
        const oPrio = priorityOf(other.issueId);
        if (oPrio > myPrio) {
          firstLower = other.issueId;
          firstLowerPrio = other.priority;
          break;
        }
      }
      if (firstLower !== null) {
        drift.push({
          kind: "priority-vs-position",
          issueId: item.issueId,
          detail:
            item.priority +
            " but sits after " +
            firstLower +
            " (" +
            firstLowerPrio +
            ") in the GOAL.md order",
        });
      }
    }
    if (item.codeArea === "unknown") {
      drift.push({
        kind: "unknown-code-area",
        issueId: item.issueId,
        detail: "no code area in the GOAL.md parallel-work map",
      });
    }
  }
  const reportedStale = new Set<string>();
  for (const entry of args.goal.ordered) {
    for (const id of entry.ids) {
      if (!openSet.has(id) && !entry.done && !reportedStale.has(id)) {
        reportedStale.add(id);
        drift.push({
          kind: "stale-state",
          issueId: id,
          detail: "GOAL.md lists it in the r2 order as in flight, but Linear shows it closed",
        });
      }
    }
  }
  const kindOrder: Record<DriftEntry["kind"], number> = {
    unslotted: 0,
    "priority-vs-position": 1,
    "stale-state": 2,
    "unknown-code-area": 3,
    "uncertain-status": 4,
  };
  drift.sort((a, b) => {
    const byKind = kindOrder[a.kind] - kindOrder[b.kind];
    if (byKind !== 0) return byKind;
    return a.issueId < b.issueId ? -1 : a.issueId > b.issueId ? 1 : 0;
  });
  return { items, drift, duplicates, open };
}

/** Render the drift note markdown from the drift entries. Pure —
 * unit-tested directly. The note proposes; it never changes order.
 * orderLabel names the order the note is drift against ("the
 * GOAL.md order" for the legacy Linear path, "the BACKLOG.md
 * order" for the backlog path). */
export function renderDriftNote(args: {
  triageId: string;
  generatedAt: string;
  drift: DriftEntry[];
  counts: RankedQueue["counts"];
  orderLabel?: string;
}): string {
  const orderLabel = args.orderLabel ?? "the GOAL.md order";
  const lines: string[] = [];
  lines.push("# Triage drift note — " + args.triageId);
  lines.push("");
  lines.push("Generated " + args.generatedAt + ". Open: " + args.counts.open + " (ready " + args.counts.ready + ", gated-but-speculable " + args.counts.gatedButSpeculable + ", blocked " + args.counts.blocked + ", parked " + args.counts.parked + ", duplicates " + args.counts.duplicates + ", won't-fix " + args.counts.wontFix + ").");
  lines.push("");
  lines.push("Triage proposes order changes; it never makes them. The PM decides.");
  lines.push("");
  if (args.drift.length === 0) {
    lines.push("No drift vs " + orderLabel + ".");
    lines.push("");
    return lines.join("\n");
  }
  const sections: [DriftEntry["kind"], string][] = [
    ["unslotted", "## Unslotted (open, but not in the GOAL.md r2 order)"],
    ["priority-vs-position", "## Priority vs position (a higher-priority item sits below a lower-priority one)"],
    ["stale-state", "## Stale state (GOAL.md lists it in flight, Linear shows it closed)"],
    ["unknown-code-area", "## Unknown code area (no code area recorded for the item)"],
    ["uncertain-status", "## Uncertain status (the filing mentions CLOSED / LANDED / MERGED but matches no closure marker — verify whether it is still open)"],
  ];
  for (const [kind, heading] of sections) {
    const entries = args.drift.filter((d) => d.kind === kind);
    if (entries.length === 0) continue;
    lines.push(heading);
    lines.push("");
    for (const e of entries) lines.push("- **" + e.issueId + "**: " + e.detail);
    lines.push("");
  }
  return lines.join("\n");
}

/** The fetch trap's one-line summary: `FETCHED <count> <bytes>`. Pure. */
export function parseFetchSummary(text: string): { count: number; bytes: number } {
  const line = text.trim().split("\n")[0] ?? "";
  const m = line.match(/^FETCHED (\d+) (\d+)$/);
  if (!m) {
    throw new Error("triage: fetch summary is not a FETCHED line: " + JSON.stringify(line.slice(0, 200)));
  }
  return { count: parseInt(m[1], 10), bytes: parseInt(m[2], 10) };
}

/** The rank trap's one-line JSON summary. Pure — unit-tested directly.
 * Throws loudly on any malformation: a rank that cannot be trusted
 * is worse than no rank at all. */
export function parseRankSummary(text: string): RankSummary {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.trim().split("\n")[0] ?? "");
  } catch (e) {
    throw new Error("triage: rank summary is not valid JSON: " + (e as Error).message);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("triage: rank summary is not a JSON object");
  }
  const o = parsed as Record<string, unknown>;
  if (o.ok !== true) {
    throw new Error("triage: rank summary is not ok: " + JSON.stringify(text.slice(0, 200)));
  }
  const counts = o.counts as Record<string, unknown> | undefined;
  if (
    typeof o.open !== "number" ||
    typeof counts !== "object" ||
    counts === null ||
    typeof counts.open !== "number" ||
    typeof counts.ready !== "number" ||
    typeof counts.gatedButSpeculable !== "number" ||
    typeof counts.blocked !== "number" ||
    typeof counts.parked !== "number" ||
    typeof counts.duplicates !== "number" ||
    typeof counts.wontFix !== "number" ||
    typeof o.driftCount !== "number" ||
    (o.driftTruncated !== undefined && typeof o.driftTruncated !== "number") ||
    !Array.isArray(o.drift) ||
    !Array.isArray(o.duplicates) ||
    typeof o.queuePath !== "string" ||
    typeof o.driftNotePath !== "string" ||
    typeof o.stableQueuePath !== "string" ||
    typeof o.bytesWritten !== "number" ||
    !Array.isArray(o.top)
  ) {
    throw new Error("triage: rank summary is missing fields: " + JSON.stringify(text.slice(0, 200)));
  }
  const drift: DriftEntry[] = [];
  for (const raw of o.drift as unknown[]) {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      throw new Error("triage: rank summary drift entry is not a JSON object");
    }
    const d = raw as Record<string, unknown>;
    if (
      typeof d.kind !== "string" ||
      !["unslotted", "priority-vs-position", "stale-state", "unknown-code-area", "uncertain-status"].includes(d.kind as string) ||
      typeof d.issueId !== "string" ||
      typeof d.detail !== "string"
    ) {
      throw new Error("triage: rank summary drift entry is malformed: " + JSON.stringify(raw).slice(0, 200));
    }
    drift.push({ kind: d.kind as DriftEntry["kind"], issueId: d.issueId as string, detail: d.detail as string });
  }
  if (drift.length !== (o.driftCount as number) && drift.length + (typeof o.driftTruncated === "number" ? (o.driftTruncated as number) : 0) !== (o.driftCount as number)) {
    throw new Error("triage: rank summary driftCount " + o.driftCount + " does not match drift length " + drift.length);
  }
  const duplicates: string[] = [];
  for (const raw of o.duplicates as unknown[]) {
    if (typeof raw !== "string") {
      throw new Error("triage: rank summary duplicate is not a string");
    }
    duplicates.push(raw);
  }
  return {
    ok: true,
    open: o.open as number,
    counts: {
      open: counts.open as number,
      ready: counts.ready as number,
      gatedButSpeculable: counts.gatedButSpeculable as number,
      blocked: counts.blocked as number,
      parked: counts.parked as number,
      duplicates: counts.duplicates as number,
      wontFix: counts.wontFix as number,
    },
    driftCount: o.driftCount as number,
    drift,
    driftTruncated: typeof o.driftTruncated === "number" ? (o.driftTruncated as number) : 0,
    duplicates,
    queuePath: o.queuePath as string,
    driftNotePath: o.driftNotePath as string,
    stableQueuePath: o.stableQueuePath as string,
    bytesWritten: o.bytesWritten as number,
    top: o.top as string[],
  };
}

/** Extract the message from a rank error payload
 * ({"error": ..., "message": ...}, one JSON line on stdout). Falls
 * back to the raw text, trimmed. Pure — unit-tested directly. */
export function rankErrorMessage(text: string): string {
  try {
    const parsed = JSON.parse(text.trim().split("\n")[0] ?? "") as Record<string, unknown>;
    if (typeof parsed === "object" && parsed !== null && typeof parsed.message === "string") {
      return parsed.message;
    }
  } catch {
    // Not JSON — fall through to the raw text.
  }
  return text.trim().slice(0, 200);
}

/** Parse the cancel trap's one-line status: `STATUS <status>`. Pure. */
export function parseRunStatus(text: string): string {
  const line = text.trim().split("\n")[0] ?? "";
  const m = line.match(/^STATUS (\S+)$/);
  if (!m) {
    throw new Error("triage: cancel status is not a STATUS line: " + JSON.stringify(line.slice(0, 200)));
  }
  return m[1];
}

// ---------------------------------------------------------------------------
// The untriaged step (checkUntriaged, step 3b — the PM triage step,
// BRA-210 amendment). Every loop pass checks BACKLOG.md for filings
// that arrived since the last pass and triages them — dependencies
// mapped, code areas assigned, priorities re-ranked with ripple
// effects — writing the marker on each triaged filing and a dated
// entry to the re-triage record. The step reads BACKLOG.md while
// the Linear limit holds; it reads the filing's record, never
// guesses a missing field; and it never claims a triage without
// the record (the script writes markers + record atomically or
// nothing — G0). The "untriaged" definition: a filing missing any
// of (a) a dependency mapping, (b) a code area, (c) a rank against
// the rest of the backlog. All three present = triaged. The
// re-triage record lives in BACKLOG.md, in the PM triage step
// filing's own section (the anchor), in the Nov 22 re-triage
// format. A missing BACKLOG.md skips the step with a note — the
// triage verdict is unaffected (the Linear ranking does not depend
// on it) — because the fixture goalDirs of the §D cases A–K have
// no BACKLOG.md and must keep passing.

/** The triage step's marker prefix, written on a filing's record
 * when it is triaged ("- **Marker:** pm-triage: <slug>/<date>.").
 * The marker is the idempotency read: a second pass skips every
 * marked filing (the tracker-outage marker pattern). */
export const TRIAGE_MARKER_PREFIX = "pm-triage: ";

/** The anchor: the re-triage record lives in the PM triage step
 * filing's own section — the section whose heading contains this
 * text. If the anchor is absent the step fails loudly (the record
 * has nowhere to go), never silently. */
export const TRIAGE_RECORD_ANCHOR = "PM triage step";

/** One BACKLOG.md filing ("## Unfiled:" heading + its body). */
export interface BacklogFiling {
  /** The full "## Unfiled: ..." heading line. */
  heading: string;
  /** The heading text after "## Unfiled: ". */
  title: string;
  /** 1-based line of the heading. */
  line: number;
  /** 1-based line of the section's last line (the line before the
   * next "## " heading, or the file's last line). */
  endLine: number;
  /** The body (lines line+1..endLine, joined). */
  body: string;
  /** Dependencies: the "- **Parent:**" / "- **Depends on:**" /
   * "- **Dependency:**" bullets plus dependency sentences
   * (classifyDependency) in the body, deduplicated in order. */
  dependencies: string[];
  /** The "- **Code area:**" bullet value (up to any parenthetical
   * note), null when the bullet is absent or empty. */
  codeArea: string | null;
  /** The rank signal: the heading's trailing priority parenthetical
   * ("(High)") or the "- **Priority:**" bullet, null when absent. */
  rank: string | null;
  /** The "- **Marker:** pm-triage: ..." line value, null when the
   * filing has not been triaged by this step. */
  marker: string | null;
}

/** One section of BACKLOG.md (a "## " heading + its body). */
export interface BacklogSection {
  heading: string;
  /** 1-based line of the heading. */
  startLine: number;
  /** 1-based line of the section's last line. */
  endLine: number;
  /** The body (lines startLine+1..endLine, joined). */
  body: string;
}

/** Split BACKLOG.md into its "## " sections. Pure — a file with
 * no "## " headings splits to zero sections, never a throw. */
export function splitBacklogSections(backlogText: string): BacklogSection[] {
  const lines = backlogText.split("\n");
  const sections: BacklogSection[] = [];
  let current: { heading: string; startLine: number; bodyLines: string[] } | null = null;
  const flush = (endLine: number): void => {
    if (current === null) return;
    sections.push({
      heading: current.heading,
      startLine: current.startLine,
      endLine,
      body: current.bodyLines.join("\n"),
    });
    current = null;
  };
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith("## ")) {
      flush(i);
      current = { heading: lines[i], startLine: i + 1, bodyLines: [] };
    } else if (current !== null) {
      current.bodyLines.push(lines[i]);
    }
  }
  flush(lines.length);
  return sections;
}

/** The priority vocabulary, in tier order. */
export const TRIAGE_PRIORITIES = ["P0", "Urgent", "High", "Medium", "Low"] as const;

/** Read a priority token out of a heading parenthetical or a
 * "- **Priority:**" bullet value: the first priority word present,
 * or null. Pure. */
export function parsePriorityToken(text: string): string | null {
  const m = text.match(/\b(P0|Urgent|High|Medium|Low)\b/);
  return m === null ? null : m[0];
}

/** Slugify a filing title for the marker (lowercase, runs of
 * non-alphanumerics become one "-", truncated to 48 chars). Pure. */
export function filingSlug(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug.slice(0, 48).replace(/-+$/, "");
}

/** Build one BacklogFiling from a heading + body. Pure. */
export function buildBacklogFiling(heading: string, line: number, endLine: number, body: string): BacklogFiling {
  const title = heading.slice("## Unfiled:".length).trim();
  const dependencies: string[] = [];
  const pushDep = (id: string): void => {
    if (!dependencies.includes(id)) dependencies.push(id);
  };
  for (const m of body.matchAll(/^-\s*\*\*(?:Parent|Depends on|Dependency):\*\*\s*(.*)$/gm)) {
    for (const id of expandIssueRefs(m[1])) pushDep(id);
  }
  for (const id of classifyDependency(body).dependencies) pushDep(id);
  const codeAreaMatch = body.match(/^-\s*\*\*Code area:\*\*\s*(.*)$/m);
  let codeArea: string | null = null;
  if (codeAreaMatch !== null) {
    // The value is the text up to any parenthetical; a trailing
    // sentence period is punctuation, not part of the area
    // ("Workflows/library." in the fixture parses to
    // "Workflows/library" — the same area must not appear both
    // with and without the period across filings).
    const value = codeAreaMatch[1].trim().split(" (")[0].trim().replace(/\.$/, "");
    codeArea = value === "" ? null : value;
  }
  const headingRank = ((): string | null => {
    const m = title.match(/\(([^)]*)\)\s*$/);
    return m === null ? null : parsePriorityToken(m[1]);
  })();
  const priorityMatch = body.match(/^-\s*\*\*Priority:\*\*\s*(.*)$/m);
  const rank = headingRank ?? (priorityMatch === null ? null : parsePriorityToken(priorityMatch[1]));
  const markerMatch = body.match(/^-\s*\*\*Marker:\*\*\s*(pm-triage:\s*[^\s.]+)/m);
  return {
    heading,
    title,
    line,
    endLine,
    body,
    dependencies,
    codeArea,
    rank,
    marker: markerMatch === null ? null : markerMatch[1],
  };
}

/** Parse BACKLOG.md into its "## Unfiled:" filings. Pure — a
 * filing is a section whose heading starts with "## Unfiled:";
 * the body runs to the next "## " heading or EOF. A file with no
 * such headings parses to zero filings, never a throw. */
export function parseBacklogFilings(backlogText: string): BacklogFiling[] {
  return splitBacklogSections(backlogText)
    .filter((s) => s.heading.startsWith("## Unfiled:"))
    .map((s) => buildBacklogFiling(s.heading, s.startLine, s.endLine, s.body));
}

// ---------------------------------------------------------------------------
// The BACKLOG.md open list (the rank path — review-push first batch,
// item 2). The open list is the filings themselves: headings +
// status, no Linear call anywhere on the path. The settled order is
// the file order. Status is fail-open by design, and the closure
// vocabulary below is the documented list — the M29 filing
// (BACKLOG.md line 3521) records that the file has no uniform
// status field, so this rule IS the uniform field until the M29
// work lands. Measured on the real file (Nov 29, 2026): 497
// filings, 478 open / 19 closed under this rule; 14 open filings
// mention CLOSED / LANDED / MERGED without matching a marker and
// are flagged uncertain-status for the PM to verify.

/** The closure markers: a filing is closed when its BODY matches
 * any of these. A bullet that names the closure (`- **CLOSED**`,
 * `- **LANDED**`, `- **MERGED**`, a `- **Closure**` bullet that
 * says CLOSED, a `- **Status:**` line naming CLOSED / LANDED /
 * FIXED, a `- **Resolved:**` line), or a "closed as Done in
 * Linear" sentence. Everything else is open — including a filing
 * whose body mentions CLOSED / LANDED / MERGED only in passing
 * (e.g. "update GOAL.md with the LANDED entry", or a closure note
 * about ANOTHER filing: "the cron-guard item is CLOSED as
 * not-a-gap" does not close this filing).
 *
 * Two shapes are DELIBERATELY not markers, measured on the real
 * file (Nov 29, 2026) — each one's only unique matches are
 * references to another item's closure, so including it would
 * false-close open filings:
 * - No dated-verb pattern ("LANDED Nov ..."): the genuine dated
 *   closures are already CLOSED bullets ("- **CLOSED Nov 23,
 *   ~03:16 PST:** ..."); the free-text form's only additional
 *   matches are prose citations — "rotation LANDED Nov 22",
 *   "BRA-124 CLOSED Nov 19" — about other items.
 * - No "CLOSED as accepted" pattern: it closes nothing the
 *   CLOSED-bullet pattern doesn't already close (defect 3's own
 *   closure line IS a "- **CLOSED as accepted" bullet), and the
 *   lowercase "closed as accepted" in three filings refers to
 *   defect 3, not to the filing itself.
 * All patterns are case-sensitive on purpose: lowercase "landed
 * Nov" (12 filings) and lowercase "closed as accepted" (3
 * filings) are prose about other items, never a closure marker
 * for the filing itself. Pure. */
export const BACKLOG_CLOSED_PATTERNS: RegExp[] = [
  /^- \*\*CLOSED\b/m,
  /^- \*\*(LANDED|MERGED)\b/m,
  /^- \*\*Closure\b.*\bCLOSED\b/m,
  /^- \*\*Status:\*\*.*\b(CLOSED|LANDED|FIXED)\b/m,
  /^- \*\*Resolved:\*\*/m,
  /\bclosed as Done in Linear\b/,
];

/** The status of one filing: "closed" when its body matches a
 * closure marker, "open" otherwise. Fail-open by design — see the
 * section comment. Pure. */
export function backlogFilingStatus(filing: BacklogFiling): "open" | "closed" {
  for (const re of BACKLOG_CLOSED_PATTERNS) {
    if (re.test(filing.body)) return "closed";
  }
  return "open";
}

/** Does this open filing's body mention a closure word without
 * matching a closure marker — the status the rule could not
 * determine, flagged uncertain-status in the drift note for the
 * PM to verify. Pure. */
export function backlogFilingStatusUncertain(filing: BacklogFiling): boolean {
  return (
    backlogFilingStatus(filing) === "open" && /\b(CLOSED|LANDED|MERGED)\b/.test(filing.body)
  );
}

/** The queue key for one filing: "backlog:" + the full slug of its
 * title. The slug is NOT truncated to 48 chars (filingSlug is):
 * four real filings share the 48-char prefix
 * "return-a-failed-report-instead-of-throwing-on-a" and would
 * collapse to one key. Pure. */
export function backlogFilingKey(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return "backlog:" + slug;
}

/** Priority value for sorting (lower = higher priority). None
 * sorts last. Pure. */
export function backlogPriorityValue(rank: string | null): number {
  if (rank === null) return 5;
  const order = ["P0", "Urgent", "High", "Medium", "Low"];
  const idx = order.indexOf(rank);
  return idx < 0 ? 5 : idx;
}

/** The BRA ids a filing carries as its subject: its heading plus
 * its Parent / Depends-on / Dependency bullets. A dependency is
 * open when another OPEN filing carries the id as its subject —
 * a passing mention in prose does not block. Pure. */
export function backlogFilingSubjectIds(filing: BacklogFiling): string[] {
  const ids: string[] = [];
  for (const id of expandIssueRefs(filing.heading)) {
    if (!ids.includes(id)) ids.push(id);
  }
  for (const m of filing.body.matchAll(/^-\s*\*\*(?:Parent|Depends on|Dependency):\*\*\s*(.*)$/gm)) {
    for (const id of expandIssueRefs(m[1])) {
      if (!ids.includes(id)) ids.push(id);
    }
  }
  return ids;
}

/** Is this dependency id open — does another open filing carry it
 * as its subject? Pure. */
export function backlogDependencyOpen(id: string, openFilings: BacklogFiling[], self: BacklogFiling): boolean {
  for (const f of openFilings) {
    if (f === self) continue;
    if (backlogFilingSubjectIds(f).includes(id)) return true;
  }
  return false;
}

/** The result of ranking the BACKLOG.md open list. Mirrors
 * rankIssues' return, plus the closed count (filings the status
 * rule excluded) so the report can state the open/closed split. */
export interface BacklogRank {
  items: RankedQueueItem[];
  drift: DriftEntry[];
  duplicates: string[];
  open: number;
  closed: number;
}

/** The most drift entries the rank summary carries
 * (TRIAGE_BACKLOG_DRIFT_MAX). The full list is in the drift-note
 * file; the summary carries the first N + the truncated total.
 * Measured on the real BACKLOG.md (Nov 29, 2026): the full drift
 * list is 266 entries / ~52KB — already close to the ~60KB trap
 * cap, and it grows with the file — while the first 50 are
 * ~10KB. */
export const TRIAGE_BACKLOG_DRIFT_MAX = 50;

/** Rank the BACKLOG.md open list. Pure — unit-tested directly.
 * Open = every "## Unfiled:" filing whose body matches no closure
 * marker. Bucket precedence: won't-fix → parked; out-of-r2 or
 * parallel-track (body markers) → parked; open dependency →
 * blocked; decision-gated → gated-but-speculable; otherwise
 * ready. Sort is (bucket, BACKLOG.md file position, priority,
 * key) — the settled order within each bucket. Drift:
 * unknown-code-area (no Code area bullet) and uncertain-status
 * (mentions CLOSED / LANDED / MERGED without matching a closure
 * marker). Priority-vs-position drift is deliberately NOT emitted
 * here: on BACKLOG.md scale it is noise (measured 457 of 478
 * open filings — filing order is chronological, not
 * priority-sorted); the PM re-orders through the re-triage
 * record. A filing's code area comes from its own Code area
 * bullet; files is always empty — BACKLOG filings carry no file
 * list, and the queue never invents one. */
export function rankBacklogIssues(args: {
  filings: BacklogFiling[];
  wontFix?: WontFixEntry[];
}): BacklogRank {
  const openFilings = args.filings.filter((f) => backlogFilingStatus(f) === "open");
  const closed = args.filings.length - openFilings.length;
  const open = openFilings.length;
  const wontFixById = new Map<string, string>();
  for (const w of args.wontFix ?? []) wontFixById.set(w.issueId, w.reason);
  const duplicates: string[] = [];
  const seen = new Set<string>();
  const deduped: BacklogFiling[] = [];
  for (const filing of openFilings) {
    const key = backlogFilingKey(filing.title);
    if (seen.has(key)) {
      if (!duplicates.includes(key)) duplicates.push(key);
      continue;
    }
    seen.add(key);
    deduped.push(filing);
  }
  const positionOf = (filing: BacklogFiling): number => openFilings.indexOf(filing);
  const items: RankedQueueItem[] = [];
  for (const filing of deduped) {
    const key = backlogFilingKey(filing.title);
    const cls = classifyDependency(filing.body);
    const codeArea = filing.codeArea ?? "unknown";
    const wontFixReason = wontFixById.get(key);
    const isOut = /out of r2/i.test(filing.body);
    const isParallel = /parallel track/i.test(filing.body);
    const openDeps = filing.dependencies.filter((d) => backlogDependencyOpen(d, openFilings, filing));
    let bucket: RankedQueueItem["bucket"];
    const notes: string[] = [];
    if (wontFixReason !== undefined) {
      bucket = "parked";
      notes.push("won't-fix: " + wontFixReason);
    } else if (isOut || isParallel) {
      bucket = "parked";
      notes.push(isOut ? "out of r2" : "parallel track — its own gate, not r2");
    } else if (openDeps.length > 0) {
      bucket = "blocked";
      notes.push("blocked by open: " + openDeps.join(", "));
    } else if (cls.decisionGated) {
      bucket = "gated-but-speculable";
      notes.push("decision-gated — flagged, not speculated");
    } else {
      bucket = "ready";
    }
    if (codeArea === "unknown") notes.push("unknown code area");
    if (backlogFilingStatusUncertain(filing)) {
      notes.push("status uncertain: body mentions CLOSED / LANDED / MERGED but matches no closure marker — verify");
    }
    items.push({
      issueId: key,
      title: filing.title,
      priority: filing.rank ?? "None",
      bucket,
      dependencies: filing.dependencies,
      codeArea,
      files: [],
      blocks: cls.blocks,
      decisionGated: cls.decisionGated,
      notes,
    });
  }
  const bucketOrder: Record<RankedQueueItem["bucket"], number> = {
    ready: 0,
    "gated-but-speculable": 1,
    blocked: 2,
    parked: 3,
  };
  items.sort((a, b) => {
    const byBucket = bucketOrder[a.bucket] - bucketOrder[b.bucket];
    if (byBucket !== 0) return byBucket;
    const fa = deduped.find((f) => backlogFilingKey(f.title) === a.issueId);
    const fb = deduped.find((f) => backlogFilingKey(f.title) === b.issueId);
    const pa = fa === undefined ? Number.POSITIVE_INFINITY : positionOf(fa);
    const pb = fb === undefined ? Number.POSITIVE_INFINITY : positionOf(fb);
    if (pa !== pb) return pa - pb;
    const prioA = backlogPriorityValue(fa === undefined ? null : fa.rank);
    const prioB = backlogPriorityValue(fb === undefined ? null : fb.rank);
    if (prioA !== prioB) return prioA - prioB;
    return a.issueId < b.issueId ? -1 : a.issueId > b.issueId ? 1 : 0;
  });
  const drift: DriftEntry[] = [];
  for (const filing of deduped) {
    const key = backlogFilingKey(filing.title);
    if (filing.codeArea === null) {
      drift.push({
        kind: "unknown-code-area",
        issueId: key,
        detail: "no code area in the BACKLOG filing",
      });
    }
    if (backlogFilingStatusUncertain(filing)) {
      const m = filing.body.match(/\b(CLOSED|LANDED|MERGED)\b/);
      drift.push({
        kind: "uncertain-status",
        issueId: key,
        detail: "body mentions " + (m === null ? "a closure word" : m[1]) + " but matches no closure marker — verify whether it is still open",
      });
    }
  }
  const kindOrder: Record<DriftEntry["kind"], number> = {
    unslotted: 0,
    "priority-vs-position": 1,
    "stale-state": 2,
    "unknown-code-area": 3,
    "uncertain-status": 4,
  };
  drift.sort((a, b) => {
    const byKind = kindOrder[a.kind] - kindOrder[b.kind];
    if (byKind !== 0) return byKind;
    return a.issueId < b.issueId ? -1 : a.issueId > b.issueId ? 1 : 0;
  });
  return { items, drift, duplicates, open, closed };
}

/** The three fields a triaged filing carries: a dependency
 * mapping, a code area, a rank against the rest of the backlog. */
export type UntriagedField = "dependencies" | "codeArea" | "rank";

/** Which of the three a filing is missing — the "untriaged"
 * definition. All three present = triaged (empty). Pure. */
export function untriagedMissing(filing: BacklogFiling): UntriagedField[] {
  const missing: UntriagedField[] = [];
  if (filing.dependencies.length === 0) missing.push("dependencies");
  if (filing.codeArea === null) missing.push("codeArea");
  if (filing.rank === null) missing.push("rank");
  return missing;
}

/** Does this filing dispute the settled order — the exception
 * path (H2c): it "disputes the settled order", "questions the
 * settled order", or asks to "re-triage the whole backlog". Pure. */
export function disputesSettledOrder(filing: BacklogFiling): boolean {
  return /disputes? the settled order|questions? the settled order|re-triage the whole backlog/i.test(filing.body);
}

/** The untriaged check: the filings a pass will triage, the ones
 * it skips, and whether the pass is a full re-triage (the order
 * is disputed — H2c). */
export interface UntriagedCheck {
  filings: BacklogFiling[];
  /** The filings this pass triages. In a full re-triage, every
   * filing — the marker is set aside for this pass. */
  untriaged: BacklogFiling[];
  /** Marked filings, skipped (a second pass skips every marked
   * filing). Empty in a full re-triage. */
  skippedMarked: BacklogFiling[];
  /** Filings with all three fields, skipped as triaged-as-filed
   * (H2a — the record says so). Empty in a full re-triage. */
  skippedTriaged: BacklogFiling[];
  /** True when an untriaged filing disputes the settled order. */
  fullRetriage: boolean;
  /** The untriaged filing that disputed the order, or null. */
  disputeFiling: BacklogFiling | null;
}

/** Check BACKLOG.md for filings that arrived since the last pass:
 * untriaged = unmarked filings missing any of the three fields.
 * A filing arriving with all three present is skipped as
 * triaged-as-filed. Pure. */
export function checkUntriaged(backlogText: string): UntriagedCheck {
  const filings = parseBacklogFilings(backlogText);
  const skippedMarked: BacklogFiling[] = [];
  const skippedTriaged: BacklogFiling[] = [];
  const untriaged: BacklogFiling[] = [];
  let disputeFiling: BacklogFiling | null = null;
  for (const f of filings) {
    if (f.marker !== null) {
      skippedMarked.push(f);
      continue;
    }
    if (untriagedMissing(f).length === 0) {
      skippedTriaged.push(f);
      continue;
    }
    if (disputeFiling === null && disputesSettledOrder(f)) disputeFiling = f;
    untriaged.push(f);
  }
  if (disputeFiling !== null) {
    // The exception path: the settled order is questioned, so this
    // pass re-triages the whole backlog — every filing gets a fresh
    // verdict, and the record says why.
    return {
      filings,
      untriaged: filings,
      skippedMarked: [],
      skippedTriaged: [],
      fullRetriage: true,
      disputeFiling,
    };
  }
  return { filings, untriaged, skippedMarked, skippedTriaged, fullRetriage: false, disputeFiling: null };
}

/** One triage verdict, as the record carries it. */
export interface UntriagedVerdict {
  heading: string;
  title: string;
  line: number;
  /** "triaged" (assigned this pass), "kept-as-filed" (already
   * triaged, verified in a full re-triage), "skipped-triaged"
   * (triaged as filed — recorded, not re-triaged). */
  verdict: "triaged" | "kept-as-filed" | "skipped-triaged";
  /** The fields missing when the pass found the filing. */
  missing: UntriagedField[];
  /** Dependencies mapped this pass (resolved to the backlog). */
  dependencies: string[];
  /** Dependencies that could not be resolved to a filing in the
   * backlog — unknown-with-reason (H2b), never invented. A filing
   * with no dependency mapping at all carries id "(none)". */
  unknownDependencies: { id: string; reason: string }[];
  /** The code area this pass (kept, or assigned from the record),
   * or null when unknown-with-reason. */
  codeArea: string | null;
  /** The reason the code area could not be assigned, or null. */
  codeAreaUnknownReason: string | null;
  /** The rank this pass (kept, or null when unknown-with-reason).
   * The step never invents a priority: a filing with no priority
   * signal in its record gets no rank, and the PM decides. */
  rank: string | null;
  /** The reason no rank could be assigned, or null. */
  rankUnknownReason: string | null;
  /** Whether this filing gets a marker written this pass (every
   * filing triaged, verified, or seen-as-triaged-as-filed this
   * pass that has none yet — a skipped-as-filed filing is marked
   * so later passes skip it silently as already marked, and the
   * record names it once, on the pass that first saw it). */
  writeMarker: boolean;
  /** The verdict's one-line note, as the record carries it. */
  note: string;
}

/** The result of triaging one pass's filings. */
export interface UntriagedPass {
  verdicts: UntriagedVerdict[];
  /** The settled order changed: any filing was placed in the
   * order this pass (triaged with a rank — the step never invents
   * one), or any ripple bump occurred. */
  orderChanged: boolean;
  /** Ripple bumps, recorded as proposed re-ranks — never applied
   * to the bumped filing's text (triage proposes order changes,
   * never makes them). E.g. "BRA-245 P0 → P1 (bumped by ...)". */
  bumps: string[];
  fullRetriage: boolean;
  disputeHeading: string | null;
}

/** Assign a code area from the filing's record: a backticked path
 * that a GOAL.md parallel-work map entry covers (file → area), or
 * a known area name mentioned in the body. Pure — the area comes
 * from the map's vocabulary or the record, never invented. The
 * map is keyed by issue id, so it is inverted (entry.files →
 * area) before matching. */
export function assignCodeArea(body: string, codeMap: Record<string, CodeAreaEntry>): string | null {
  const fileToArea = new Map<string, string>();
  for (const entry of Object.values(codeMap)) {
    for (const f of entry.files) fileToArea.set(f, entry.area);
  }
  for (const m of body.matchAll(/`([^`]+)`/g)) {
    const path = m[1];
    for (const [f, area] of fileToArea) {
      if (path === f || path.endsWith("/" + f) || f.endsWith("/" + path)) {
        return area;
      }
    }
  }
  const areas = [...new Set(Object.values(codeMap).map((e) => e.area))];
  for (const area of areas) {
    if (body.includes(area)) return area;
  }
  return null;
}

/** Is a dependency resolvable — does the BRA id appear in another
 * filing's section (heading or body) in BACKLOG.md? Pure. */
export function dependencyResolvable(id: string, filings: BacklogFiling[], self: BacklogFiling): boolean {
  for (const f of filings) {
    if (f === self) continue;
    if (f.heading.includes(id) || f.body.includes(id)) return true;
  }
  return false;
}

/** Triage one pass's filings: map each dependency (resolvable in
 * the backlog, else unknown-with-reason), assign each missing
 * code area from the GOAL.md parallel-work map, keep each rank
 * (never invented), and apply the ripple rule — a new P0 bumps
 * the most recently filed existing P0 (the last P0 in the file)
 * to P1, recorded as a proposed re-rank. Pure. */
export function triageUntriagedFilings(args: {
  check: UntriagedCheck;
  codeMap: Record<string, CodeAreaEntry>;
}): UntriagedPass {
  const { check, codeMap } = args;
  const verdicts: UntriagedVerdict[] = [];
  const bumps: string[] = [];
  let orderChanged = false;
  const triagedSet = new Set(check.untriaged);
  const newlyRankedP0: BacklogFiling[] = [];
  for (const f of check.untriaged) {
    const missing = untriagedMissing(f);
    const alreadyTriaged = missing.length === 0;
    const dependencies: string[] = [];
    const unknownDependencies: { id: string; reason: string }[] = [];
    if (f.dependencies.length === 0) {
      unknownDependencies.push({ id: "(none)", reason: "no dependency mapping in the record" });
    } else {
      for (const id of f.dependencies) {
        if (dependencyResolvable(id, check.filings, f)) {
          dependencies.push(id);
        } else {
          unknownDependencies.push({ id, reason: "not in the backlog (no filing names " + id + ")" });
        }
      }
    }
    let codeArea: string | null = f.codeArea;
    let codeAreaUnknownReason: string | null = null;
    if (codeArea === null) {
      codeArea = assignCodeArea(f.body, codeMap);
      if (codeArea === null) {
        codeAreaUnknownReason = "no known code area named in the record";
      }
    }
    const rank = f.rank;
    const rankUnknownReason = rank === null && missing.includes("rank") ? "no priority signal in the record" : null;
    const verdict: UntriagedVerdict["verdict"] = alreadyTriaged ? "kept-as-filed" : "triaged";
    // A filing is PLACED when it is triaged this pass with a rank
    // (kept from its record — the step never invents one). A placed
    // filing joins the settled order, so the order changed; a
    // newly placed P0 also triggers the ripple. A kept-as-filed
    // filing (full re-triage) was already in the order — it is not
    // placed again and never triggers a ripple.
    if (rank !== null && verdict === "triaged") {
      orderChanged = true;
      if (rank === "P0") newlyRankedP0.push(f);
    }
    const noteParts: string[] = [];
    noteParts.push(verdict === "kept-as-filed" ? "kept as filed" : "triaged");
    noteParts.push("dependencies " + (dependencies.length > 0 ? dependencies.join(", ") : "none"));
    for (const u of unknownDependencies) {
      noteParts.push("dependency " + u.id + " unknown (" + u.reason + ")");
    }
    noteParts.push(codeArea === null ? "code area unknown (" + codeAreaUnknownReason + ")" : "code area " + codeArea);
    noteParts.push(rank === null ? "rank unknown (" + rankUnknownReason + ")" : "rank " + rank);
    verdicts.push({
      heading: f.heading,
      title: f.title,
      line: f.line,
      verdict,
      missing,
      dependencies,
      unknownDependencies,
      codeArea,
      codeAreaUnknownReason,
      rank,
      rankUnknownReason,
      writeMarker: f.marker === null,
      note: noteParts.join(" — "),
    });
  }
  // The ripple rule: a new P0 bumps the most recently filed
  // existing P0 (the last P0 in the file) to P1. The bump is
  // RECORDED as a proposed re-rank, never applied to the bumped
  // filing's text.
  if (newlyRankedP0.length > 0) {
    const existingP0s = check.filings.filter((f) => !triagedSet.has(f) && f.rank === "P0");
    for (const newFiling of newlyRankedP0) {
      const bumped = existingP0s.pop();
      if (bumped === undefined) break;
      bumps.push(bumped.title + " P0 → P1 (bumped by " + newFiling.title + ")");
      orderChanged = true;
    }
  }
  // Skipped-as-filed verdicts are recorded, not re-triaged (H2a).
  // They are marked, too — the marker means the step has seen the
  // filing, so later passes skip it silently as already marked
  // and the record names it once, on the pass that first saw it.
  for (const f of check.skippedTriaged) {
    verdicts.push({
      heading: f.heading,
      title: f.title,
      line: f.line,
      verdict: "skipped-triaged",
      missing: [],
      dependencies: f.dependencies,
      unknownDependencies: [],
      codeArea: f.codeArea,
      codeAreaUnknownReason: null,
      rank: f.rank,
      rankUnknownReason: null,
      writeMarker: true,
      note:
        "skipped (triaged as filed) — dependencies " +
        (f.dependencies.length > 0 ? f.dependencies.join(", ") : "none") +
        " — code area " +
        (f.codeArea ?? "unknown") +
        " — rank " +
        (f.rank ?? "unknown"),
    });
  }
  verdicts.sort((a, b) => a.line - b.line);
  return {
    verdicts,
    orderChanged,
    bumps,
    fullRetriage: check.fullRetriage,
    disputeHeading: check.disputeFiling === null ? null : check.disputeFiling.heading,
  };
}

/** Render one re-triage record entry (the Nov 22 format): a dated
 * bullet with the triaged/skipped counts, one sub-bullet per
 * item's verdict, the ripple, and whether the settled order
 * changed. Pure. */
export function renderRetriageRecord(args: {
  triageId: string;
  generatedAt: string;
  pass: UntriagedPass;
  skippedMarkedCount: number;
}): string {
  const { triageId, generatedAt, pass, skippedMarkedCount } = args;
  const triagedCount = pass.verdicts.filter((v) => v.verdict === "triaged" || v.verdict === "kept-as-filed").length;
  const skippedTriagedCount = pass.verdicts.filter((v) => v.verdict === "skipped-triaged").length;
  const lines: string[] = [];
  lines.push(
    "- **Re-triage pass (" +
      generatedAt +
      " — checkUntriaged, " +
      triageId +
      ").** " +
      triagedCount +
      " triaged, " +
      skippedTriagedCount +
      " skipped as filed, " +
      skippedMarkedCount +
      " already marked; settled order " +
      (pass.orderChanged ? "changed" : "unchanged") +
      (pass.fullRetriage ? "; full re-triage — order disputed by " + (pass.disputeHeading ?? "(unknown)") : "") +
      ".",
  );
  for (const v of pass.verdicts) {
    lines.push("  - **" + v.title + ":** " + v.note + ".");
  }
  lines.push(
    "  - **Ripple:** " + (pass.bumps.length > 0 ? pass.bumps.join("; ") + "." : "none."),
  );
  lines.push(
    "  - **Settled order:** " +
      (pass.orderChanged ? "changed" : "unchanged") +
      " — " +
      (pass.orderChanged
        ? "a filing was placed in the order" + (pass.bumps.length > 0 ? " and a P0 was bumped to P1" : "")
        : "no filing was placed and no P0 was bumped") +
      ".",
  );
  return lines.join("\n");
}

/** Apply a pass's results to BACKLOG.md: insert the marker line
 * after each verdict filing's last non-blank body line (triaged,
 * kept-as-filed, and skipped-as-filed alike — the marker means
 * the step has seen the filing), and append the record entry at
 * the end of the anchor (PM triage step) section. Pure — returns
 * the new text; the caller writes it atomically. Throws when the
 * anchor section is absent. */
export function applyUntriagedResults(
  backlogText: string,
  args: { pass: UntriagedPass; recordEntry: string; generatedAt: string },
): string {
  const { pass, recordEntry, generatedAt } = args;
  const lines = backlogText.split("\n");
  const sections = splitBacklogSections(backlogText);
  const anchor = sections.find((s) => s.heading.includes(TRIAGE_RECORD_ANCHOR));
  if (anchor === undefined) {
    throw new Error("triage: BACKLOG.md has no PM triage step filing to anchor the re-triage record");
  }
  const filings = parseBacklogFilings(backlogText);
  const byLine = new Map(filings.map((f) => [f.line, f]));
  // Insertions, as (insert after this 1-based line, the lines to
  // insert). Applied bottom-to-top so no line number shifts.
  const insertions: { afterLine: number; text: string[]; order: number }[] = [];
  for (const v of pass.verdicts) {
    if (!v.writeMarker) continue;
    const f = byLine.get(v.line);
    if (f === undefined) continue;
    const markerLine =
      "- **Marker:** " +
      TRIAGE_MARKER_PREFIX +
      filingSlug(f.title) +
      "/" +
      generatedAt.slice(0, 10) +
      ".";
    let insertAfter = f.endLine;
    while (insertAfter > f.line && lines[insertAfter - 1].trim() === "") insertAfter--;
    insertions.push({ afterLine: insertAfter, text: [markerLine], order: 1 });
  }
  let recordAfter = anchor.endLine;
  while (recordAfter > anchor.startLine && lines[recordAfter - 1].trim() === "") recordAfter--;
  insertions.push({ afterLine: recordAfter, text: recordEntry.split("\n"), order: 0 });
  insertions.sort((a, b) => b.afterLine - a.afterLine || a.order - b.order);
  const out = [...lines];
  for (const ins of insertions) {
    out.splice(ins.afterLine, 0, ...ins.text);
  }
  return out.join("\n");
}

/** The untriaged step's one-line JSON summary, as printed by
 * scripts/triage-untriaged.ts. */
export interface UntriagedSummary {
  ok: boolean;
  /** False when the step skipped (no BACKLOG.md) — the triage
   * verdict is unaffected. */
  checked: boolean;
  reason?: string;
  found: number;
  triaged: number;
  skippedMarked: number;
  skippedTriaged: number;
  orderChanged: boolean;
  bumps: string[];
  recordPath: string;
}

/** Parse the untriaged step's one-line JSON summary. Pure —
 * throws loudly on malformation or a failed summary. */
export function parseUntriagedSummary(text: string): UntriagedSummary {
  const line = text.trim().split("\n")[0] ?? "";
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    throw new Error("triage: untriaged summary is not JSON: " + JSON.stringify(line.slice(0, 200)));
  }
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error("triage: untriaged summary is not an object");
  }
  const p = parsed as Record<string, unknown>;
  if (p.ok !== true) {
    throw new Error("triage: untriaged summary failed: " + JSON.stringify(line.slice(0, 200)));
  }
  if (
    typeof p.checked !== "boolean" ||
    typeof p.found !== "number" ||
    typeof p.triaged !== "number" ||
    typeof p.skippedMarked !== "number" ||
    typeof p.skippedTriaged !== "number" ||
    typeof p.orderChanged !== "boolean" ||
    !Array.isArray(p.bumps) ||
    typeof p.recordPath !== "string"
  ) {
    throw new Error("triage: untriaged summary is malformed: " + JSON.stringify(line.slice(0, 200)));
  }
  return {
    ok: true,
    checked: p.checked,
    reason: typeof p.reason === "string" ? p.reason : undefined,
    found: p.found,
    triaged: p.triaged,
    skippedMarked: p.skippedMarked,
    skippedTriaged: p.skippedTriaged,
    orderChanged: p.orderChanged,
    bumps: p.bumps.map(String),
    recordPath: p.recordPath,
  };
}

/** The fetch script: run the Linear CLI in-shell, its full JSON
 * output redirected to a file (never through a trap return — the
 * real list is ~100KB, over the ~60KB trap cap), then print one
 * FETCHED line with the issue count + byte size, counted by
 * python3 from the file. LEGACY — the workflow no longer calls it
 * (no Linear call on the triage path); kept because §C pins its
 * shape. Exit codes: 0 = fetched (FETCHED line on stdout),
 * 1 = the CLI failed (its stderr head on stdout),
 * 2 = the output is unparsable (PARSE-ERROR line on stdout).
 * Pure — the script's shape is unit-tested. */
export function linearListScript(args: {
  linearBin: string;
  project: string;
  limit: number;
  outFile: string;
  errFile: string;
}): string {
  const argsJson = JSON.stringify({ project: args.project, limit: args.limit });
  const py = [
    "import json, sys",
    "try:",
    "    env = json.load(open(sys.argv[1]))",
    "    inner = json.loads(env[\"result\"][\"content\"][0][\"text\"])",
    "    n = len(inner[\"issues\"])",
    "except Exception as e:",
    "    print(\"PARSE-ERROR linear output unparsable: \" + str(e)[:150])",
    "    raise SystemExit(2)",
    "import os",
    "print(\"FETCHED %d %d\" % (n, os.path.getsize(sys.argv[1])))",
  ];
  return [
    shellQuote(args.linearBin) +
      " call-tool --name list_issues --arguments-json " +
      shellQuote(argsJson) +
      " > " +
      shellQuote(args.outFile) +
      " 2> " +
      shellQuote(args.errFile) +
      "; rc=$?",
    "if [ $rc -ne 0 ]; then head -c 500 " + shellQuote(args.errFile) + " 2>/dev/null || true; echo; exit 1; fi",
    "python3 - " + shellQuote(args.outFile) + " <<'TRIAGE_FETCH_PY'\n" + py.join("\n") + "\nTRIAGE_FETCH_PY",
  ].join("\n");
}

/** The rank script invocation: run scripts/triage-rank.ts under bun.
 * The script reads BACKLOG.md from disk, ranks it with the pure
 * helpers in this file, renders the drift note, and writes the
 * outputs atomically (temp file + rename). Only a one-line JSON
 * summary returns — the drift list in it is capped at the first
 * TRIAGE_BACKLOG_DRIFT_MAX entries plus the truncated total; the
 * full list is in the drift-note file. Pure — the script's shape
 * is unit-tested; the §D cases drive it end to end. */
export function triageRankScript(args: {
  bunPath: string;
  scriptPath: string;
  backlogFile: string;
  queuePath: string;
  driftNotePath: string;
  stableQueuePath: string;
  triageId: string;
  source: string;
  wontFixJson: string;
  dryRun: boolean;
}): string {
  const parts = [
    shellQuote(args.bunPath),
    shellQuote(args.scriptPath),
    "--backlog",
    shellQuote(args.backlogFile),
    "--queue",
    shellQuote(args.queuePath),
    "--drift",
    shellQuote(args.driftNotePath),
    "--stable",
    shellQuote(args.stableQueuePath),
    "--triage-id",
    shellQuote(args.triageId),
    "--source",
    shellQuote(args.source),
    "--wont-fix",
    shellQuote(args.wontFixJson),
  ];
  if (args.dryRun) parts.push("--dry-run");
  return parts.join(" ");
}

/** The untriaged script: run scripts/triage-untriaged.ts in-shell
 * against BACKLOG.md + GOAL.md from the goal dir, its markers +
 * record entry written atomically, then print one one-line JSON
 * summary. Exit codes: 0 = done (summary on stdout — checked
 * true, or checked false when BACKLOG.md is missing, which skips
 * the step with a note), 1 = the script failed (its stderr head
 * on stdout), 3 = GOAL.md missing or unparsable. Pure — the
 * script's shape is unit-tested; the §D cases L–Q drive it end
 * to end. */
export function triageUntriagedScript(args: {
  bunPath: string;
  scriptPath: string;
  backlogFile: string;
  goalFile: string;
  triageId: string;
  dryRun: boolean;
}): string {
  const parts = [
    shellQuote(args.bunPath),
    shellQuote(args.scriptPath),
    "--backlog",
    shellQuote(args.backlogFile),
    "--goal",
    shellQuote(args.goalFile),
    "--triage-id",
    shellQuote(args.triageId),
  ];
  if (args.dryRun) parts.push("--dry-run");
  return parts.join(" ");
}

/** The cancel-check script: read stateDir/queue.json in-shell and
 * print one STATUS line for the run id. Exit codes: 0 = found
 * (STATUS line on stdout), 2 = no queue entry for the run,
 * 3 = queue.json missing or unparsable. Pure — the script's shape
 * is unit-tested; the §D case H drives it end to end. */
export function cancelCheckScript(stateDir: string, runId: string): string {
  const py = [
    "import json, sys",
    "try:",
    "    q = json.load(open(sys.argv[1]))",
    "except FileNotFoundError:",
    "    print(\"STATUS-ERROR queue.json not found: \" + sys.argv[1])",
    "    raise SystemExit(3)",
    "except ValueError as e:",
    "    print(\"STATUS-ERROR queue.json is not valid JSON: \" + str(e)[:150])",
    "    raise SystemExit(3)",
    "for e in q:",
    "    if isinstance(e, dict) and e.get(\"runId\") == sys.argv[2]:",
    "        print(\"STATUS \" + str(e.get(\"status\", \"\")))",
    "        raise SystemExit(0)",
    "print(\"STATUS-ERROR no queue entry for run \" + sys.argv[2])",
    "raise SystemExit(2)",
  ];
  return (
    "python3 - " +
    shellQuote(stateDir + "/queue.json") +
    " " +
    shellQuote(runId) +
    " <<'TRIAGE_CANCEL_PY'\n" +
    py.join("\n") +
    "\nTRIAGE_CANCEL_PY"
  );
}

/** Assemble the report and its verdict from the step results. Pure —
 * unit-tested directly. The verdict is "triaged" only when the
 * queue + drift note were written (or planned, in dry-run mode) and
 * every check passes; "dry-run" when the plan is clean and nothing
 * was written; "failed" otherwise. Every failure is named in notes
 * with its counts. */
export function buildTriageReport(args: {
  triageId: string;
  verdict: "triaged" | "failed" | "dry-run";
  dryRun: boolean;
  owner: string;
  launchedBy?: string;
  cancelChecked: boolean;
  cancelled: boolean;
  open: number;
  counts: RankedQueue["counts"];
  queuePath: string;
  driftNotePath: string;
  stableQueuePath: string;
  drift: DriftEntry[];
  /** Drift entries past the summary cap that this report does not
   * carry (0 when it carries the whole list). */
  driftTruncated?: number;
  duplicates: string[];
  wontFix: WontFixEntry[];
  /** Refusal reasons — carried verbatim at the head of notes. */
  extraNotes?: string[];
  /** The untriaged step's result (step 3b). Optional — a run that
   * refused before the step, or one that skipped it (no
   * BACKLOG.md), reports the step as not run. */
  untriagedChecked?: boolean;
  untriagedFound?: number;
  untriagedTriaged?: number;
  untriagedSkipped?: number;
  untriagedOrderChanged?: boolean;
  untriagedBumps?: string[];
  untriagedRecordPath?: string;
  untriagedNote?: string;
}): TriageReport {
  const notes: string[] = [...(args.extraNotes ?? [])];
  const driftTruncated = args.driftTruncated ?? 0;
  if (driftTruncated > 0) {
    notes.push(
      "drift truncated: the report carries the first " +
        args.drift.length +
        " of " +
        (args.drift.length + driftTruncated) +
        " drift entries — the full list is in the drift note",
    );
  }
  if (args.cancelled) {
    notes.push("run cancelled — triage refused, nothing was written");
  }
  const untriagedChecked = args.untriagedChecked ?? false;
  const untriagedFound = args.untriagedFound ?? 0;
  const untriagedTriaged = args.untriagedTriaged ?? 0;
  const untriagedSkipped = args.untriagedSkipped ?? 0;
  const untriagedOrderChanged = args.untriagedOrderChanged ?? false;
  const untriagedBumps = args.untriagedBumps ?? [];
  const untriagedRecordPath = args.untriagedRecordPath ?? "";
  const untriagedNote =
    args.untriagedNote ?? (untriagedChecked ? "untriaged step ran" : "untriaged step did not run");
  if (untriagedChecked) {
    notes.push(
      "untriaged: " +
        untriagedFound +
        " found, " +
        untriagedTriaged +
        " triaged, " +
        untriagedSkipped +
        " skipped; settled order " +
        (untriagedOrderChanged ? "changed" : "unchanged") +
        (untriagedBumps.length > 0 ? "; ripple: " + untriagedBumps.join("; ") : ""),
    );
  }
  return {
    triageId: args.triageId,
    verdict: args.verdict,
    dryRun: args.dryRun,
    owner: args.owner,
    launchedBy: args.launchedBy,
    cancelChecked: args.cancelChecked,
    cancelled: args.cancelled,
    open: args.open,
    counts: args.counts,
    queuePath: args.queuePath,
    driftNotePath: args.driftNotePath,
    stableQueuePath: args.stableQueuePath,
    drift: args.drift,
    driftTruncated,
    duplicates: args.duplicates,
    wontFix: args.wontFix,
    knownLimit: TRIAGE_KNOWN_LIMIT,
    notes,
    untriagedChecked,
    untriagedFound,
    untriagedTriaged,
    untriagedSkipped,
    untriagedOrderChanged,
    untriagedBumps,
    untriagedRecordPath,
    untriagedNote,
  };
}

const EMPTY_COUNTS: RankedQueue["counts"] = {
  open: 0,
  ready: 0,
  gatedButSpeculable: 0,
  blocked: 0,
  parked: 0,
  duplicates: 0,
  wontFix: 0,
};

export default function triageBacklog(input: TriageInput): TriageReport {
  // The null-run guard (brief §C): a null or absent run yields a
  // failed report, never a throw — the lead-loop / dispatch
  // pattern. The guard sits before the first input.run read
  // (bunPath), which today throws a TypeError on a null run
  // before validation can refuse it. Through the CLI the schema
  // may refuse a null run first; this is defense-in-depth for
  // programmatic callers.
  if (typeof input !== "object" || input === null || typeof input.run !== "object" || input.run === null) {
    return buildTriageReport({
      triageId: "",
      verdict: "failed",
      dryRun: false,
      owner: typeof input === "object" && input !== null && typeof input.owner === "string" ? input.owner : "",
      cancelChecked: false,
      cancelled: false,
      open: 0,
      counts: EMPTY_COUNTS,
      queuePath: "",
      driftNotePath: "",
      stableQueuePath: "",
      drift: [],
      duplicates: [],
      wontFix: [],
      extraNotes: ["triage: input has no run object"],
    });
  }
  const bun = input.run.bunPath ?? TRIAGE_BUN_PATH;
  // No Linear call on this path: input.run.linearBin / input.run.limit
  // are retained for input-contract stability and never read, and
  // project.linearProject is validated below but never used to fetch.
  const dryRun = input.run.dryRun ?? false;
  const wontFix = input.run.wontFix ?? [];

  // 0. Scratch dir for the fetch output.
  const mk = exec({ cmd: "mkdir", args: ["-p", input.run.workDir, input.run.workDir + "/tmp"] });
  if (mk.exitCode !== 0) {
    throw new Error("triage: cannot create workDir " + input.run.workDir + " (rc " + mk.exitCode + ")");
  }
  // Whether the cancel check ran (set true by step 2 when a runId is
  // present). Declared here so the `refused` helper reports it live.
  let cancelChecked = false;
  const refused = (extraNotes: string[]): TriageReport =>
    buildTriageReport({
      triageId: input.run.triageId,
      verdict: "failed",
      dryRun,
      owner: input.owner,
      launchedBy: input.launchedBy,
      // The cancel flag is read live: a refusal after the cancel
      // check ran (e.g. a rank failure) reports cancelChecked true.
      // Early refusals (validation) run before the check and
      // report false.
      cancelChecked,
      cancelled: false,
      open: 0,
      counts: EMPTY_COUNTS,
      queuePath: input.run.queuePath,
      driftNotePath: input.run.driftNotePath,
      stableQueuePath: input.run.stableQueuePath,
      drift: [],
      duplicates: [],
      wontFix,
      extraNotes,
    });

  // 0b. Validate the input (pure): every field the workflow needs
  // must be present before any trap runs. The owner is required —
  // never assume launcher == owner.
  if (typeof input.project !== "object" || input.project === null) {
    return refused(["triage: input has no project object"]);
  }
  if (typeof input.run !== "object" || input.run === null) {
    return refused(["triage: input has no run object"]);
  }
  if (typeof input.run.triageId !== "string" || input.run.triageId === "") {
    return refused(["triage: run has no triageId string"]);
  }
  if (typeof input.owner !== "string" || input.owner === "") {
    return refused(["triage: input has no owner string — the owner is the driving session, never assumed from the launcher"]);
  }
  if (typeof input.project.linearProject !== "string" || input.project.linearProject === "") {
    return refused(["triage: project has no linearProject string"]);
  }
  if (typeof input.project.repo !== "string" || input.project.repo === "") {
    return refused(["triage: project has no repo string"]);
  }
  if (typeof input.project.stateDir !== "string" || input.project.stateDir === "") {
    return refused(["triage: project has no stateDir string"]);
  }
  for (const field of ["goalDir", "queuePath", "driftNotePath", "stableQueuePath", "workDir"] as const) {
    if (typeof input.run[field] !== "string" || (input.run[field] as string) === "") {
      return refused(["triage: run has no " + field + " string"]);
    }
  }

  // 1. No fetch step: there is no Linear call on the triage path.
  // The open list is BACKLOG.md in the goal dir, read from disk by
  // the rank script in step 3 — it never crosses a trap boundary
  // as a listing (only counts + the capped drift list return).

  // 2. Cancel check (when runId is present): read the run's status
  // from queue.json in-shell and refuse, writing nothing, when it
  // is cancelled. Check-then-act before the write step.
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
        "triage: cancel check failed unexpectedly (rc " +
          check.exitCode +
          "): " +
          ((check.stderr ?? "") + (check.stdout ?? "")).slice(0, 200),
      );
    }
    let status: string;
    try {
      status = parseRunStatus(check.stdout);
    } catch (e) {
      throw new Error("triage: cancel status is malformed: " + (e as Error).message);
    }
    cancelChecked = true;
    if (status === "cancelled") {
      const r = buildTriageReport({
        triageId: input.run.triageId,
        verdict: "failed",
        dryRun,
        owner: input.owner,
        launchedBy: input.launchedBy,
        cancelChecked: true,
        cancelled: true,
        open: 0,
        counts: EMPTY_COUNTS,
        queuePath: input.run.queuePath,
        driftNotePath: input.run.driftNotePath,
        stableQueuePath: input.run.stableQueuePath,
        drift: [],
        duplicates: [],
        wontFix,
      });
      return r;
    }
  }

  // 3. Rank + write: the bun script reads BACKLOG.md from disk,
  // ranks it with the pure helpers, renders the drift note, and
  // writes the outputs atomically. Only a one-line JSON summary
  // returns — counts + top 5 keys + the first 50 drift entries +
  // the truncated total. In dry-run mode it computes but writes
  // nothing. Exit 2 = BACKLOG.md missing or no open filings —
  // both refuse the run, writing nothing.
  const rank = exec({
    cmd: "/bin/sh",
    args: [
      "-c",
      triageRankScript({
        bunPath: bun,
        scriptPath: input.project.repo + "/apps/agentts/scripts/triage-rank.ts",
        backlogFile: input.run.goalDir + "/BACKLOG.md",
        queuePath: input.run.queuePath,
        driftNotePath: input.run.driftNotePath,
        stableQueuePath: input.run.stableQueuePath,
        triageId: input.run.triageId,
        source: "backlog:" + input.run.goalDir + "/BACKLOG.md",
        wontFixJson: JSON.stringify(wontFix),
        dryRun,
      }),
    ],
  });
  if (rank.exitCode === 2) {
    return refused(["rank: BACKLOG.md problem: " + rankErrorMessage(rank.stdout)]);
  }
  if (rank.exitCode !== 0) {
    return refused(["rank failed: " + rankErrorMessage(rank.stdout) + " " + (rank.stderr ?? "").slice(0, 200)]);
  }
  let summary: RankSummary;
  try {
    summary = parseRankSummary(rank.stdout);
  } catch (e) {
    throw new Error("triage: rank summary is malformed: " + (e as Error).message);
  }

  // 3b. checkUntriaged: the standing step — every loop pass
  // checks BACKLOG.md for filings that arrived since the last pass
  // and triages them (dependencies mapped, code areas assigned,
  // priorities re-ranked with ripple effects), writing the marker
  // on each triaged filing and a dated entry to the re-triage
  // record. A missing BACKLOG.md skips the step with a note — the
  // triage verdict is unaffected (the BACKLOG rank does not depend
  // on it). In practice the rank step already refused a missing
  // BACKLOG.md before this step runs, so the skip is reachable
  // only when the step is driven on its own. In dry-run mode the
  // script computes but writes nothing. A step failure refuses the
  // run — the step never claims a triage without the record. Runs
  // after the step-2 cancel check, so a cancelled run returns
  // before it.
  const backlogFile = input.run.goalDir + "/BACKLOG.md";
  let untriaged: {
    checked: boolean;
    found: number;
    triaged: number;
    skipped: number;
    orderChanged: boolean;
    bumps: string[];
    recordPath: string;
    note: string;
  } = {
    checked: false,
    found: 0,
    triaged: 0,
    skipped: 0,
    orderChanged: false,
    bumps: [],
    recordPath: backlogFile,
    note: "untriaged step did not run",
  };
  const un = exec({
    cmd: "/bin/sh",
    args: [
      "-c",
      triageUntriagedScript({
        bunPath: bun,
        scriptPath: input.project.repo + "/apps/agentts/scripts/triage-untriaged.ts",
        backlogFile,
        goalFile: input.run.goalDir + "/GOAL.md",
        triageId: input.run.triageId,
        dryRun,
      }),
    ],
  });
  if (un.exitCode === 3) {
    return refused(["untriaged: GOAL.md problem: " + rankErrorMessage(un.stdout)]);
  }
  if (un.exitCode !== 0) {
    return refused(["untriaged failed: " + rankErrorMessage(un.stdout) + " " + (un.stderr ?? "").slice(0, 200)]);
  }
  let unSummary: UntriagedSummary;
  try {
    unSummary = parseUntriagedSummary(un.stdout);
  } catch (e) {
    throw new Error("triage: untriaged summary is malformed: " + (e as Error).message);
  }
  untriaged = {
    checked: unSummary.checked,
    found: unSummary.found,
    triaged: unSummary.triaged,
    skipped: unSummary.skippedMarked + unSummary.skippedTriaged,
    orderChanged: unSummary.orderChanged,
    bumps: unSummary.bumps,
    recordPath: unSummary.recordPath,
    note: unSummary.checked
      ? "untriaged: " +
        unSummary.found +
        " found, " +
        unSummary.triaged +
        " triaged, " +
        (unSummary.skippedMarked + unSummary.skippedTriaged) +
        " skipped; settled order " +
        (unSummary.orderChanged ? "changed" : "unchanged")
      : "untriaged skipped: " + (unSummary.reason ?? "no BACKLOG.md in the goal dir"),
  };

  // 4. Report. The verdict is evidence, NOT acceptance: the PM
  // reviews the queue + drift note and decides order changes.
  // The drift list in the rank summary is capped at the first 50
  // entries — the full list is in the drift-note file, and the
  // report notes the truncation — so the report carries the
  // decisions' counts plus the first entries, not the whole list.
  return buildTriageReport({
    triageId: input.run.triageId,
    verdict: dryRun ? "dry-run" : "triaged",
    dryRun,
    owner: input.owner,
    launchedBy: input.launchedBy,
    cancelChecked,
    cancelled: false,
    open: summary.open,
    counts: summary.counts,
    queuePath: summary.queuePath,
    driftNotePath: summary.driftNotePath,
    stableQueuePath: summary.stableQueuePath,
    drift: summary.drift,
    driftTruncated: summary.driftTruncated,
    duplicates: summary.duplicates,
    wontFix,
    untriagedChecked: untriaged.checked,
    untriagedFound: untriaged.found,
    untriagedTriaged: untriaged.triaged,
    untriagedSkipped: untriaged.skipped,
    untriagedOrderChanged: untriaged.orderChanged,
    untriagedBumps: untriaged.bumps,
    untriagedRecordPath: untriaged.recordPath,
    untriagedNote: untriaged.note,
  });
}
