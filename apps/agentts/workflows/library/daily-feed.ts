// daily-feed — publish the daily queue feed (BRA-252).
//
// Triage (BRA-210) sorts the backlog into a ranked queue; dependency
// mapping (BRA-251) persists that queue into a dependency graph. This
// workflow is the third leg of the pipeline (sort → persist → publish):
// it publishes the prioritized queue the fleet works from each day,
// derived from the triage output + the graph + the release plan. The
// scheduler (BRA-160) and the leads read the feed; they do not
// re-derive it.
//
// What the workflow does:
//
// 1. Validate the input (pure): project + run fields present, owner
//    present (never assume launcher == owner — the Director launches
//    with owner set to the PM lead and never owns). Any failure
//    refuses the run, writing nothing.
// 2. Cancel check (when runId is present): read the run's status
//    from the queue.json in stateDir in-shell and refuse, writing
//    nothing, when it is cancelled — check-then-act before the write
//    step. When runId is absent the check is skipped (cancelChecked
//    false).
// 3. Publish: a bun script (scripts/daily-feed-publish.ts) reads the
//    ranked queue JSON + the dependency graph JSON + GOAL.md from
//    disk, builds the feed with the pure helpers in this file, and
//    writes the dated feed + the stable daily-feed.json atomically
//    (temp file + rename — a failure never leaves a partial output).
//    Only a one-line JSON summary returns. In dry-run mode it
//    computes but writes nothing.
// 4. Produce a daily-feed report. The verdict is evidence, NOT
//    acceptance: the PM reviews the feed and decides order changes.
//    (No lead workflow ever closes, merges, or decides acceptance —
//    that rule holds everywhere in the set.)
//
// The feed (the BRA-160 handoff — fixed here, see the impl brief):
//
// - Items are the ready + gated-but-speculable queue items, in queue
//   rank order (rank = the item's index in the queue, 0-based).
//   Blocked and parked items are excluded from the feed and counted,
//   never silently dropped — their counts are in `counts`.
// - Each item carries `conflictsWith` from the graph's conflict
//   edges (both directions: an edge from A to B puts B in A's list
//   and A in B's), ordered by the other item's queue rank. Only feed
//   items appear in a conflictsWith list — a feed item cannot
//   conflict with an item that is not in the feed.
// - No cap: the feed publishes the prioritized list; the scheduler
//   applies quotas, not the feed.
// - Feed items whose GOAL.md position disagrees with their rank
//   carry a drift note, in triage's categories, feed items only:
//   unslotted (no GOAL.md position), priority-vs-position (a
//   higher-priority item sits below a lower-priority one in the
//   GOAL.md order), stale-state (GOAL.md marks the item landed/done
//   but it is still in the ranked queue), unknown-code-area (no
//   entry in the parallel-work map). A raw rank-vs-position
//   inversion between two feed items is NOT drift on its own: the
//   queue sorts (bucket, GOAL.md position, priority, id), so an
//   inversion is the bucket sort working as designed (a gated item
//   sits after ready items it precedes in GOAL.md) — the categories
//   above flag the cases that actually need a decision.
//
// Guards, in order, before any write (fail-closed):
//
// 1. Input validation (pure) — missing project/run/owner/paths.
// 2. Cancel check (when runId is present) — cancelled refuses.
// 3. Queue present + parsable + non-empty — a missing queue file,
//    unparsable queue JSON, or a zero-item queue refuses loudly.
// 4. Graph present + parsable — a missing graph file refuses loudly
//    (the pipeline order is triage → 251 → 252, so the graph exists
//    when 252 runs).
// 5. Graph/queue agreement — the graph's triageId must match the
//    queue's triageId; a graph from a different triage run refuses
//    loudly rather than publishing a feed from a stale graph. (A
//    judgment call beyond the brief's named refusals — same class
//    as the missing-graph refusal, flagged in the build report.)
// 6. GOAL.md present + parsable — a GOAL.md rewrite that moves the
//    r2 priority order section breaks the parse loudly instead of
//    mispublishing silently.
//
// Trap-stdout budget: the same ~60KB cap as merge/triage (Quality probe:
// 59,561 B passes, 64,111 B crashes). The full queue/graph/feed JSON
// never crosses a trap boundary — the script reads them from disk
// and writes the outputs to disk; only a one-line JSON summary
// returns (counts + first-5 ids + first-3 sample items + the drift
// list, which is a few KB for the real tree). The size-regression
// case (~1,200-issue fixture queue) is constructed with zero drift
// so its summary stays small by the same rule.
//
// Known v0 limits, carried verbatim in every report:
//
// - The feed derives only from the triage queue + the dependency
//   graph + GOAL.md: code areas and dependencies not recorded there
//   are unknown, never inferred.
// - GOAL.md parsing is textual; a GOAL.md rewrite that moves the r2
//   priority order section breaks the parse loudly (the run
//   refuses) instead of mispublishing silently.
// - The graph is trusted as the pipeline input: a graph from a
//   different triage run (triageId mismatch) refuses loudly, but a
//   graph with wrong edges for the same triage run is published
//   as-is — the feed never re-derives the graph.
// - Cancellation is check-then-act before the write step only; the
//   driver also checks before each drive step, and a cancel landing
//   mid-slice still finishes that slice's publish (the write is
//   atomic).
// - A false pass — a test that passes for the wrong reason — is NOT
//   diagnosed by this workflow (same limit as BRA-126/verify-fix).

import { exec } from "../../src/agentts";
import {
  cancelCheckScript,
  parseGoalOrder,
  parseRunStatus,
  shellQuote,
  type DriftEntry,
  type GoalOrder,
  type RankedQueue,
  type RankedQueueItem,
} from "./triage";

/** Default bun binary. */
export const DAILY_FEED_BUN_PATH = "/opt/hatch-image/bin/bun";

/** One graph node (the BRA-160 handoff — fixed in the impl brief).
 * This interface duplicates the one in dependency-mapping.ts
 * (BRA-251, built in parallel): the lead confirms the two match at
 * combine; a shared type module is a follow-up, not this build. */
export interface GraphNode {
  issueId: string;
  title: string;
  priority: string;
  bucket: RankedQueueItem["bucket"];
  rank: number;
  codeArea: string;
  decisionGated: boolean;
  dependencies: string[];
  blocks: string[];
}

/** One graph edge. Kinds, and only these: dependsOn (from a queue
 * item's dependencies[]), blocks (from a queue item's blocks[]),
 * conflict (derived: two ready/gated nodes, same non-unknown
 * codeArea). */
export interface GraphEdge {
  from: string;
  to: string;
  kind: "dependsOn" | "blocks" | "conflict";
}

/** The dependency graph JSON (BRA-251's output, this workflow's
 * input — the pipeline is real, not decoration). */
export interface DependencyGraph {
  generatedAt: string;
  source: { triageId: string; queuePath: string; queueGeneratedAt: string };
  counts: { nodes: number; edges: number; ready: number; gatedButSpeculable: number; blocked: number; parked: number };
  nodes: GraphNode[];
  edges: GraphEdge[];
}

/** One daily-feed item (the BRA-160 handoff — fixed here). */
export interface DailyFeedItem {
  issueId: string;
  title: string;
  priority: string;
  bucket: "ready" | "gated-but-speculable";
  codeArea: string;
  decisionGated: boolean;
  /** The item's index in the queue, 0-based. */
  rank: number;
  /** Feed items this item cannot run in parallel with, ordered by
   * the other item's queue rank. */
  conflictsWith: string[];
}

/** The daily feed JSON. */
export interface DailyFeed {
  generatedAt: string;
  source: { triageId: string; graphGeneratedAt: string; releasePlan: string };
  counts: { ready: number; gatedButSpeculable: number; blocked: number; parked: number; items: number };
  items: DailyFeedItem[];
}

/** Per-project config (mechanics §3 — the same shape for every lead
 * workflow). The workflow never reads agentts.project.json itself;
 * the launcher inlines it here. workDir/resumeDir are carried for
 * the set (this workflow needs no scratch of its own — the publish
 * script reads inputs and writes outputs directly). */
export interface DailyFeedProjectConfig {
  /** Linear project id/key (e.g. "P-BRA-2"). */
  linearProject: string;
  /** Absolute path of the project's repo (the live tree). */
  repo: string;
  /** Absolute path of the project's AgentTS state dir. */
  stateDir: string;
  /** Lead roster: role -> chat/session id. Carried for future
   * per-lead routing; the feed does not dispatch. */
  roster: Record<string, string>;
  /** Numeric thresholds the workflow enforces (unused by the feed
   * v0 — carried for the set). */
  thresholds?: Record<string, number>;
  /** Per-run scratch dirs, supplied by the launcher (fresh per run). */
  workDir?: string;
  resumeDir?: string;
}

/** Per-run daily-feed input (the workflow's own contract). */
export interface DailyFeedRunInput {
  /** e.g. "BRA-252-FEED-2026-11-21". */
  feedId: string;
  /** Ranked queue JSON input path (triage's output). */
  queuePath: string;
  /** Dependency graph JSON input path (251's output). */
  graphPath: string;
  /** GOAL.md file path (input — the r2 order source). */
  goalPath: string;
  /** Stable daily-feed.json output path (same content, overwritten). */
  feedPath: string;
  /** Dated daily-feed-YYYY-MM-DD.json output path. */
  datedFeedPath: string;
  /** Plan the feed but write nothing (default false). */
  dryRun?: boolean;
  /** bun binary (default /opt/hatch-image/bin/bun). */
  bunPath?: string;
  /** The run's own id — when present, the workflow checks the run's
   * cancelled flag in stateDir/queue.json before writing. */
  runId?: string;
}

/** Input to the daily-feed workflow (two layers, mechanics §3). */
export interface DailyFeedInput {
  project: DailyFeedProjectConfig;
  run: DailyFeedRunInput;
  /** Launching session (provenance). */
  launchedBy?: string;
  /** Owning session — the session that executes and drives the run
   * (the PM lead). Required: never assume launcher == owner. */
  owner: string;
}

/** The daily-feed report — the workflow's output, for the PM's review. */
export interface DailyFeedReport {
  feedId: string;
  /** "published" means the feed was written and the counts check
   * out. "dry-run" means the plan is clean and nothing was written.
   * "failed" means the feed did not happen. None of these is
   * acceptance: the PM reviews the feed and decides order changes. */
  verdict: string;
  dryRun: boolean;
  owner: string;
  launchedBy?: string;
  /** The cancelled flag was checked before the write step. */
  cancelChecked: boolean;
  /** The run was cancelled when checked. */
  cancelled: boolean;
  counts: DailyFeed["counts"];
  feedPath: string;
  datedFeedPath: string;
  /** Feed-item drift vs GOAL.md (feed items only). */
  drift: DriftEntry[];
  /** First 5 feed item ids, in feed order. */
  top: string[];
  /** First 3 feed items, as published. */
  sample: DailyFeedItem[];
  /** The known v0 limits, carried verbatim in every report. */
  knownLimit: string;
  /** Every discrepancy, named with its counts. Empty when published. */
  notes: string[];
}

/** The publish script's one-line JSON summary (returned by the
 * publish trap). The drift list rides in the summary: for the real
 * tree it is a few KB (tens of entries at most), far under the
 * ~60KB trap cap — and the report is the auditable record, so it
 * carries the decisions, not just their count. */
export interface PublishSummary {
  ok: boolean;
  feedId: string;
  counts: DailyFeed["counts"];
  driftCount: number;
  drift: DriftEntry[];
  top: string[];
  sample: DailyFeedItem[];
  feedPath: string;
  datedFeedPath: string;
  bytesWritten: number;
}

export const DAILY_FEED_KNOWN_LIMIT =
  "v0 limit: the feed derives only from the triage queue + the dependency graph + GOAL.md - code areas and dependencies not recorded there are unknown, never inferred; GOAL.md parsing is textual - a GOAL.md rewrite that moves the r2 priority order section breaks the parse loudly (the run refuses) instead of mispublishing silently; the graph is trusted as the pipeline input - a graph from a different triage run (triageId mismatch) refuses loudly, but a graph with wrong edges for the same triage run is published as-is - the feed never re-derives the graph; cancellation is check-then-act before the write step only - the driver also checks before each drive step, and a cancel landing mid-slice still finishes that slice's publish (the write is atomic); a false pass - a test that passes for the wrong reason - is NOT diagnosed by this workflow (same limit as BRA-126/verify-fix).";

/** Linear priority value for a priority NAME (lower = higher
 * priority). The queue carries names, not values. Pure. */
export function priorityNameToValue(name: string): number {
  switch (name) {
    case "Urgent":
      return 1;
    case "High":
      return 2;
    case "Medium":
      return 3;
    case "Low":
      return 4;
    default:
      return 5;
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function stringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === "string");
}

/** Parse + validate a ranked queue JSON. Pure — unit-tested directly.
 * Throws loudly on any malformation: a feed from a misparsed queue
 * would publish the wrong backlog. */
export function parseQueue(text: string): RankedQueue {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    throw new Error("daily-feed: queue JSON is not valid JSON: " + (e as Error).message);
  }
  if (!isRecord(parsed)) {
    throw new Error("daily-feed: queue JSON is not a JSON object");
  }
  if (typeof parsed.generatedAt !== "string" || parsed.generatedAt === "") {
    throw new Error("daily-feed: queue has no generatedAt string");
  }
  if (typeof parsed.triageId !== "string" || parsed.triageId === "") {
    throw new Error("daily-feed: queue has no triageId string");
  }
  if (!isRecord(parsed.counts)) {
    throw new Error("daily-feed: queue has no counts object");
  }
  for (const f of ["open", "ready", "gatedButSpeculable", "blocked", "parked", "duplicates", "wontFix"] as const) {
    if (typeof parsed.counts[f] !== "number") {
      throw new Error("daily-feed: queue counts has no " + f + " number");
    }
  }
  if (!Array.isArray(parsed.items)) {
    throw new Error("daily-feed: queue has no items array");
  }
  const items: RankedQueueItem[] = [];
  for (const raw of parsed.items as unknown[]) {
    if (!isRecord(raw)) {
      throw new Error("daily-feed: queue item is not a JSON object");
    }
    if (typeof raw.issueId !== "string" || raw.issueId === "") {
      throw new Error("daily-feed: queue item has no issueId string");
    }
    if (typeof raw.title !== "string") {
      throw new Error("daily-feed: queue item " + JSON.stringify(raw.issueId) + " has no title string");
    }
    if (typeof raw.priority !== "string") {
      throw new Error("daily-feed: queue item " + JSON.stringify(raw.issueId) + " has no priority string");
    }
    if (raw.bucket !== "ready" && raw.bucket !== "gated-but-speculable" && raw.bucket !== "blocked" && raw.bucket !== "parked") {
      throw new Error("daily-feed: queue item " + JSON.stringify(raw.issueId) + " has an unknown bucket: " + JSON.stringify(raw.bucket));
    }
    if (!stringArray(raw.dependencies)) {
      throw new Error("daily-feed: queue item " + JSON.stringify(raw.issueId) + " has no dependencies string array");
    }
    if (typeof raw.codeArea !== "string") {
      throw new Error("daily-feed: queue item " + JSON.stringify(raw.issueId) + " has no codeArea string");
    }
    if (!stringArray(raw.files)) {
      throw new Error("daily-feed: queue item " + JSON.stringify(raw.issueId) + " has no files string array");
    }
    if (!stringArray(raw.blocks)) {
      throw new Error("daily-feed: queue item " + JSON.stringify(raw.issueId) + " has no blocks string array");
    }
    if (typeof raw.decisionGated !== "boolean") {
      throw new Error("daily-feed: queue item " + JSON.stringify(raw.issueId) + " has no decisionGated boolean");
    }
    if (!stringArray(raw.notes)) {
      throw new Error("daily-feed: queue item " + JSON.stringify(raw.issueId) + " has no notes string array");
    }
    items.push({
      issueId: raw.issueId as string,
      title: raw.title as string,
      priority: raw.priority as string,
      bucket: raw.bucket as RankedQueueItem["bucket"],
      dependencies: raw.dependencies as string[],
      codeArea: raw.codeArea as string,
      files: raw.files as string[],
      blocks: raw.blocks as string[],
      decisionGated: raw.decisionGated as boolean,
      notes: raw.notes as string[],
    });
  }
  return {
    generatedAt: parsed.generatedAt as string,
    source: typeof parsed.source === "string" ? parsed.source : JSON.stringify(parsed.source ?? ""),
    triageId: parsed.triageId as string,
    counts: {
      open: parsed.counts.open as number,
      ready: parsed.counts.ready as number,
      gatedButSpeculable: parsed.counts.gatedButSpeculable as number,
      blocked: parsed.counts.blocked as number,
      parked: parsed.counts.parked as number,
      duplicates: parsed.counts.duplicates as number,
      wontFix: parsed.counts.wontFix as number,
    },
    items,
  };
}

/** Parse + validate a dependency graph JSON. Pure — unit-tested
 * directly. Throws loudly on any malformation: a feed from a
 * misparsed graph would publish the wrong conflicts. */
export function parseGraph(text: string): DependencyGraph {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    throw new Error("daily-feed: graph JSON is not valid JSON: " + (e as Error).message);
  }
  if (!isRecord(parsed)) {
    throw new Error("daily-feed: graph JSON is not a JSON object");
  }
  if (typeof parsed.generatedAt !== "string" || parsed.generatedAt === "") {
    throw new Error("daily-feed: graph has no generatedAt string");
  }
  if (!isRecord(parsed.source)) {
    throw new Error("daily-feed: graph has no source object");
  }
  for (const f of ["triageId", "queuePath", "queueGeneratedAt"] as const) {
    if (typeof parsed.source[f] !== "string" || (parsed.source[f] as string) === "") {
      throw new Error("daily-feed: graph source has no " + f + " string");
    }
  }
  if (!isRecord(parsed.counts)) {
    throw new Error("daily-feed: graph has no counts object");
  }
  for (const f of ["nodes", "edges", "ready", "gatedButSpeculable", "blocked", "parked"] as const) {
    if (typeof parsed.counts[f] !== "number") {
      throw new Error("daily-feed: graph counts has no " + f + " number");
    }
  }
  if (!Array.isArray(parsed.nodes)) {
    throw new Error("daily-feed: graph has no nodes array");
  }
  if (!Array.isArray(parsed.edges)) {
    throw new Error("daily-feed: graph has no edges array");
  }
  const nodes: GraphNode[] = [];
  for (const raw of parsed.nodes as unknown[]) {
    if (!isRecord(raw)) {
      throw new Error("daily-feed: graph node is not a JSON object");
    }
    if (typeof raw.issueId !== "string" || raw.issueId === "") {
      throw new Error("daily-feed: graph node has no issueId string");
    }
    if (typeof raw.title !== "string") {
      throw new Error("daily-feed: graph node " + JSON.stringify(raw.issueId) + " has no title string");
    }
    if (typeof raw.priority !== "string") {
      throw new Error("daily-feed: graph node " + JSON.stringify(raw.issueId) + " has no priority string");
    }
    if (raw.bucket !== "ready" && raw.bucket !== "gated-but-speculable" && raw.bucket !== "blocked" && raw.bucket !== "parked") {
      throw new Error("daily-feed: graph node " + JSON.stringify(raw.issueId) + " has an unknown bucket: " + JSON.stringify(raw.bucket));
    }
    if (typeof raw.rank !== "number") {
      throw new Error("daily-feed: graph node " + JSON.stringify(raw.issueId) + " has no rank number");
    }
    if (typeof raw.codeArea !== "string") {
      throw new Error("daily-feed: graph node " + JSON.stringify(raw.issueId) + " has no codeArea string");
    }
    if (typeof raw.decisionGated !== "boolean") {
      throw new Error("daily-feed: graph node " + JSON.stringify(raw.issueId) + " has no decisionGated boolean");
    }
    if (!stringArray(raw.dependencies) || !stringArray(raw.blocks)) {
      throw new Error("daily-feed: graph node " + JSON.stringify(raw.issueId) + " has no dependencies/blocks string arrays");
    }
    nodes.push({
      issueId: raw.issueId as string,
      title: raw.title as string,
      priority: raw.priority as string,
      bucket: raw.bucket as GraphNode["bucket"],
      rank: raw.rank as number,
      codeArea: raw.codeArea as string,
      decisionGated: raw.decisionGated as boolean,
      dependencies: raw.dependencies as string[],
      blocks: raw.blocks as string[],
    });
  }
  const edges: GraphEdge[] = [];
  for (const raw of parsed.edges as unknown[]) {
    if (!isRecord(raw)) {
      throw new Error("daily-feed: graph edge is not a JSON object");
    }
    if (typeof raw.from !== "string" || raw.from === "" || typeof raw.to !== "string" || raw.to === "") {
      throw new Error("daily-feed: graph edge has no from/to strings");
    }
    if (raw.kind !== "dependsOn" && raw.kind !== "blocks" && raw.kind !== "conflict") {
      throw new Error("daily-feed: graph edge has an unknown kind: " + JSON.stringify(raw.kind));
    }
    edges.push({ from: raw.from as string, to: raw.to as string, kind: raw.kind as GraphEdge["kind"] });
  }
  return {
    generatedAt: parsed.generatedAt as string,
    source: {
      triageId: parsed.source.triageId as string,
      queuePath: parsed.source.queuePath as string,
      queueGeneratedAt: parsed.source.queueGeneratedAt as string,
    },
    counts: {
      nodes: parsed.counts.nodes as number,
      edges: parsed.counts.edges as number,
      ready: parsed.counts.ready as number,
      gatedButSpeculable: parsed.counts.gatedButSpeculable as number,
      blocked: parsed.counts.blocked as number,
      parked: parsed.counts.parked as number,
    },
    nodes,
    edges,
  };
}

/** Build the daily feed from the ranked queue + the dependency
 * graph + the parsed GOAL.md order. Pure — unit-tested directly.
 * Throws loudly on a zero-item queue or a graph from a different
 * triage run: either would publish a feed that is not the fleet's
 * queue. Blocked/parked items are counted, never fed. */
export function buildFeed(args: {
  queue: RankedQueue;
  graph: DependencyGraph;
  goal: GoalOrder;
  generatedAt: string;
}): { feed: DailyFeed; drift: DriftEntry[] } {
  if (args.queue.items.length === 0) {
    throw new Error("daily-feed: queue has zero items — refusing rather than publishing an empty feed");
  }
  if (args.graph.source.triageId !== args.queue.triageId) {
    throw new Error(
      "daily-feed: graph triageId " +
        JSON.stringify(args.graph.source.triageId) +
        " does not match queue triageId " +
        JSON.stringify(args.queue.triageId) +
        " — refusing rather than publishing a feed from a stale graph",
    );
  }
  // Rank is the item's index in the queue, 0-based.
  const rankOf = new Map<string, number>();
  args.queue.items.forEach((item, i) => rankOf.set(item.issueId, i));
  const feedItems: DailyFeedItem[] = [];
  for (let i = 0; i < args.queue.items.length; i++) {
    const item = args.queue.items[i];
    if (item.bucket !== "ready" && item.bucket !== "gated-but-speculable") continue;
    feedItems.push({
      issueId: item.issueId,
      title: item.title,
      priority: item.priority,
      bucket: item.bucket,
      codeArea: item.codeArea,
      decisionGated: item.decisionGated,
      rank: i,
      conflictsWith: [],
    });
  }
  // Conflict edges, both directions, feed items only, ordered by
  // the other item's queue rank.
  const feedSet = new Set(feedItems.map((i) => i.issueId));
  const conflicts = new Map<string, Set<string>>();
  for (const edge of args.graph.edges) {
    if (edge.kind !== "conflict") continue;
    if (!feedSet.has(edge.from) || !feedSet.has(edge.to)) continue;
    if (edge.from === edge.to) continue;
    if (!conflicts.has(edge.from)) conflicts.set(edge.from, new Set());
    if (!conflicts.has(edge.to)) conflicts.set(edge.to, new Set());
    conflicts.get(edge.from)!.add(edge.to);
    conflicts.get(edge.to)!.add(edge.from);
  }
  for (const item of feedItems) {
    const others = conflicts.get(item.issueId);
    if (others === undefined) continue;
    item.conflictsWith = [...others].sort((a, b) => (rankOf.get(a) ?? 0) - (rankOf.get(b) ?? 0));
  }
  const counts: DailyFeed["counts"] = {
    ready: args.queue.items.filter((i) => i.bucket === "ready").length,
    gatedButSpeculable: args.queue.items.filter((i) => i.bucket === "gated-but-speculable").length,
    blocked: args.queue.items.filter((i) => i.bucket === "blocked").length,
    parked: args.queue.items.filter((i) => i.bucket === "parked").length,
    items: feedItems.length,
  };
  const feed: DailyFeed = {
    generatedAt: args.generatedAt,
    source: {
      triageId: args.queue.triageId,
      graphGeneratedAt: args.graph.generatedAt,
      releasePlan: "GOAL.md r2 order",
    },
    counts,
    items: feedItems,
  };
  // Drift, feed items only, triage's categories: unslotted,
  // priority-vs-position, stale-state, unknown-code-area.
  const positionOf = (id: string): number => {
    for (let i = 0; i < args.goal.ordered.length; i++) {
      if (args.goal.ordered[i].ids.includes(id)) return i;
    }
    const sIdx = args.goal.supporting.indexOf(id);
    if (sIdx >= 0) return 1000 + sIdx;
    return Number.POSITIVE_INFINITY;
  };
  const doneInGoal = (id: string): boolean => {
    for (const entry of args.goal.ordered) {
      if (entry.ids.includes(id)) return entry.done;
    }
    return false;
  };
  const drift: DriftEntry[] = [];
  for (const item of feedItems) {
    const pos = positionOf(item.issueId);
    if (
      pos === Number.POSITIVE_INFINITY &&
      !args.goal.outOfR2.includes(item.issueId) &&
      !args.goal.parallelTrack.includes(item.issueId)
    ) {
      drift.push({
        kind: "unslotted",
        issueId: item.issueId,
        detail: "not in the GOAL.md r2 order (no chain position, not a supporting fix, not out of r2)",
      });
    }
    if (pos !== Number.POSITIVE_INFINITY) {
      const myPrio = priorityNameToValue(item.priority);
      let firstLower: string | null = null;
      let firstLowerPrio = "";
      for (const other of feedItems) {
        if (other.issueId === item.issueId) continue;
        const oPos = positionOf(other.issueId);
        if (oPos === Number.POSITIVE_INFINITY || oPos >= pos) continue;
        const oPrio = priorityNameToValue(other.priority);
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
          detail: item.priority + " but sits after " + firstLower + " (" + firstLowerPrio + ") in the GOAL.md order",
        });
      }
    }
    if (doneInGoal(item.issueId)) {
      drift.push({
        kind: "stale-state",
        issueId: item.issueId,
        detail: "GOAL.md marks it landed/done but it is still in the ranked queue",
      });
    }
    if (item.codeArea === "unknown") {
      drift.push({
        kind: "unknown-code-area",
        issueId: item.issueId,
        detail: "no code area in the GOAL.md parallel-work map",
      });
    }
  }
  const kindOrder: Record<DriftEntry["kind"], number> = {
    unslotted: 0,
    "priority-vs-position": 1,
    "stale-state": 2,
    "unknown-code-area": 3,
    // uncertain-status is a filing-level drift triage emits (BACKLOG path);
    // the feed never computes it, but the shared DriftEntry type includes
    // it, so the order must cover it (triage.ts orders it 4 as well).
    "uncertain-status": 4,
  };
  drift.sort((a, b) => {
    const byKind = kindOrder[a.kind] - kindOrder[b.kind];
    if (byKind !== 0) return byKind;
    return a.issueId < b.issueId ? -1 : a.issueId > b.issueId ? 1 : 0;
  });
  return { feed, drift };
}

/** The publish script's one-line JSON summary. Pure — unit-tested
 * directly. Throws loudly on any malformation: a publish that
 * cannot be trusted is worse than no publish at all. */
export function parsePublishSummary(text: string): PublishSummary {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.trim().split("\n")[0] ?? "");
  } catch (e) {
    throw new Error("daily-feed: publish summary is not valid JSON: " + (e as Error).message);
  }
  if (!isRecord(parsed)) {
    throw new Error("daily-feed: publish summary is not a JSON object");
  }
  if (parsed.ok !== true) {
    throw new Error("daily-feed: publish summary is not ok: " + JSON.stringify(text.slice(0, 200)));
  }
  if (!isRecord(parsed.counts)) {
    throw new Error("daily-feed: publish summary has no counts object");
  }
  for (const f of ["ready", "gatedButSpeculable", "blocked", "parked", "items"] as const) {
    if (typeof parsed.counts[f] !== "number") {
      throw new Error("daily-feed: publish summary counts has no " + f + " number");
    }
  }
  if (
    typeof parsed.feedId !== "string" ||
    typeof parsed.driftCount !== "number" ||
    !Array.isArray(parsed.drift) ||
    !Array.isArray(parsed.top) ||
    !Array.isArray(parsed.sample) ||
    typeof parsed.feedPath !== "string" ||
    typeof parsed.datedFeedPath !== "string" ||
    typeof parsed.bytesWritten !== "number"
  ) {
    throw new Error("daily-feed: publish summary is missing fields: " + JSON.stringify(text.slice(0, 200)));
  }
  const drift: DriftEntry[] = [];
  for (const raw of parsed.drift as unknown[]) {
    if (!isRecord(raw)) {
      throw new Error("daily-feed: publish summary drift entry is not a JSON object");
    }
    if (
      typeof raw.kind !== "string" ||
      !["unslotted", "priority-vs-position", "stale-state", "unknown-code-area", "uncertain-status"].includes(raw.kind as string) ||
      typeof raw.issueId !== "string" ||
      typeof raw.detail !== "string"
    ) {
      throw new Error("daily-feed: publish summary drift entry is malformed: " + JSON.stringify(raw).slice(0, 200));
    }
    drift.push({ kind: raw.kind as DriftEntry["kind"], issueId: raw.issueId as string, detail: raw.detail as string });
  }
  if (drift.length !== (parsed.driftCount as number)) {
    throw new Error(
      "daily-feed: publish summary driftCount " + parsed.driftCount + " does not match drift length " + drift.length,
    );
  }
  const top: string[] = [];
  for (const raw of parsed.top as unknown[]) {
    if (typeof raw !== "string") {
      throw new Error("daily-feed: publish summary top entry is not a string");
    }
    top.push(raw);
  }
  const sample: DailyFeedItem[] = [];
  for (const raw of parsed.sample as unknown[]) {
    if (!isRecord(raw)) {
      throw new Error("daily-feed: publish summary sample item is not a JSON object");
    }
    if (
      typeof raw.issueId !== "string" ||
      typeof raw.title !== "string" ||
      typeof raw.priority !== "string" ||
      (raw.bucket !== "ready" && raw.bucket !== "gated-but-speculable") ||
      typeof raw.codeArea !== "string" ||
      typeof raw.decisionGated !== "boolean" ||
      typeof raw.rank !== "number" ||
      !stringArray(raw.conflictsWith)
    ) {
      throw new Error("daily-feed: publish summary sample item is malformed: " + JSON.stringify(raw).slice(0, 200));
    }
    sample.push({
      issueId: raw.issueId as string,
      title: raw.title as string,
      priority: raw.priority as string,
      bucket: raw.bucket as "ready" | "gated-but-speculable",
      codeArea: raw.codeArea as string,
      decisionGated: raw.decisionGated as boolean,
      rank: raw.rank as number,
      conflictsWith: raw.conflictsWith as string[],
    });
  }
  return {
    ok: true,
    feedId: parsed.feedId as string,
    counts: {
      ready: parsed.counts.ready as number,
      gatedButSpeculable: parsed.counts.gatedButSpeculable as number,
      blocked: parsed.counts.blocked as number,
      parked: parsed.counts.parked as number,
      items: parsed.counts.items as number,
    },
    driftCount: parsed.driftCount as number,
    drift,
    top,
    sample,
    feedPath: parsed.feedPath as string,
    datedFeedPath: parsed.datedFeedPath as string,
    bytesWritten: parsed.bytesWritten as number,
  };
}

/** Extract the message from a publish error payload
 * ({"error": ..., "message": ...}, one JSON line on stdout). Falls
 * back to the raw text, trimmed. Pure — unit-tested directly. */
export function publishErrorMessage(text: string): string {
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

/** The publish script invocation: run scripts/daily-feed-publish.ts
 * under bun. The script reads the queue + graph + GOAL.md from disk,
 * builds the feed with the pure helpers in this file, and writes the
 * outputs atomically (temp file + rename). Only a one-line JSON
 * summary returns. Pure — the script's shape is unit-tested; the §D
 * cases drive it end to end. */
export function feedPublishScript(args: {
  bunPath: string;
  scriptPath: string;
  queuePath: string;
  graphPath: string;
  goalPath: string;
  feedPath: string;
  datedFeedPath: string;
  feedId: string;
  dryRun: boolean;
}): string {
  const parts = [
    shellQuote(args.bunPath),
    shellQuote(args.scriptPath),
    "--queue",
    shellQuote(args.queuePath),
    "--graph",
    shellQuote(args.graphPath),
    "--goal",
    shellQuote(args.goalPath),
    "--feed",
    shellQuote(args.feedPath),
    "--dated",
    shellQuote(args.datedFeedPath),
    "--feed-id",
    shellQuote(args.feedId),
  ];
  if (args.dryRun) parts.push("--dry-run");
  return parts.join(" ");
}

/** Assemble the report and its verdict from the step results. Pure —
 * unit-tested directly. The verdict is "published" only when the
 * feed was written (or planned, in dry-run mode) and every check
 * passes; "dry-run" when the plan is clean and nothing was written;
 * "failed" otherwise. Every failure is named in notes with its
 * counts. */
export function buildDailyFeedReport(args: {
  feedId: string;
  verdict: "published" | "failed" | "dry-run";
  dryRun: boolean;
  owner: string;
  launchedBy?: string;
  cancelChecked: boolean;
  cancelled: boolean;
  counts: DailyFeed["counts"];
  feedPath: string;
  datedFeedPath: string;
  drift: DriftEntry[];
  top: string[];
  sample: DailyFeedItem[];
  /** Refusal reasons — carried verbatim at the head of notes. */
  extraNotes?: string[];
}): DailyFeedReport {
  const notes: string[] = [...(args.extraNotes ?? [])];
  if (args.cancelled) {
    notes.push("run cancelled — feed refused, nothing was written");
  }
  return {
    feedId: args.feedId,
    verdict: args.verdict,
    dryRun: args.dryRun,
    owner: args.owner,
    launchedBy: args.launchedBy,
    cancelChecked: args.cancelChecked,
    cancelled: args.cancelled,
    counts: args.counts,
    feedPath: args.feedPath,
    datedFeedPath: args.datedFeedPath,
    drift: args.drift,
    top: args.top,
    sample: args.sample,
    knownLimit: DAILY_FEED_KNOWN_LIMIT,
    notes,
  };
}

const EMPTY_COUNTS: DailyFeed["counts"] = {
  ready: 0,
  gatedButSpeculable: 0,
  blocked: 0,
  parked: 0,
  items: 0,
};

export default function publishDailyFeed(input: DailyFeedInput): DailyFeedReport {
  const bun = input.run.bunPath ?? DAILY_FEED_BUN_PATH;
  const dryRun = input.run.dryRun ?? false;

  // Whether the cancel check ran (set true by step 2 when a runId is
  // present). Declared here so the `refused` helper reports it live.
  let cancelChecked = false;
  const refused = (extraNotes: string[]): DailyFeedReport =>
    buildDailyFeedReport({
      feedId: input.run.feedId,
      verdict: "failed",
      dryRun,
      owner: input.owner,
      launchedBy: input.launchedBy,
      // The cancel flag is read live: a refusal after the cancel
      // check ran (e.g. a publish failure) reports cancelChecked
      // true. Early refusals (validation) run before the check and
      // report false.
      cancelChecked,
      cancelled: false,
      counts: EMPTY_COUNTS,
      feedPath: input.run.feedPath,
      datedFeedPath: input.run.datedFeedPath,
      drift: [],
      top: [],
      sample: [],
      extraNotes,
    });

  // 0. Validate the input (pure): every field the workflow needs
  // must be present before any trap runs. The owner is required —
  // never assume launcher == owner.
  if (typeof input.project !== "object" || input.project === null) {
    return refused(["daily-feed: input has no project object"]);
  }
  if (typeof input.run !== "object" || input.run === null) {
    return refused(["daily-feed: input has no run object"]);
  }
  if (typeof input.run.feedId !== "string" || input.run.feedId === "") {
    return refused(["daily-feed: run has no feedId string"]);
  }
  if (typeof input.owner !== "string" || input.owner === "") {
    return refused(["daily-feed: input has no owner string — the owner is the driving session, never assumed from the launcher"]);
  }
  if (typeof input.project.linearProject !== "string" || input.project.linearProject === "") {
    return refused(["daily-feed: project has no linearProject string"]);
  }
  if (typeof input.project.repo !== "string" || input.project.repo === "") {
    return refused(["daily-feed: project has no repo string"]);
  }
  if (typeof input.project.stateDir !== "string" || input.project.stateDir === "") {
    return refused(["daily-feed: project has no stateDir string"]);
  }
  for (const field of ["queuePath", "graphPath", "goalPath", "feedPath", "datedFeedPath"] as const) {
    if (typeof input.run[field] !== "string" || (input.run[field] as string) === "") {
      return refused(["daily-feed: run has no " + field + " string"]);
    }
  }

  // 1. Cancel check (when runId is present): read the run's status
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
        "daily-feed: cancel check failed unexpectedly (rc " +
          check.exitCode +
          "): " +
          ((check.stderr ?? "") + (check.stdout ?? "")).slice(0, 200),
      );
    }
    let status: string;
    try {
      status = parseRunStatus(check.stdout);
    } catch (e) {
      throw new Error("daily-feed: cancel status is malformed: " + (e as Error).message);
    }
    cancelChecked = true;
    if (status === "cancelled") {
      const r = buildDailyFeedReport({
        feedId: input.run.feedId,
        verdict: "failed",
        dryRun,
        owner: input.owner,
        launchedBy: input.launchedBy,
        cancelChecked: true,
        cancelled: true,
        counts: EMPTY_COUNTS,
        feedPath: input.run.feedPath,
        datedFeedPath: input.run.datedFeedPath,
        drift: [],
        top: [],
        sample: [],
      });
      return r;
    }
  }

  // 2. Publish: the bun script reads the queue + graph + GOAL.md
  // from disk, builds the feed with the pure helpers, and writes
  // the outputs atomically. Only a one-line JSON summary returns.
  // In dry-run mode it computes but writes nothing. Exit 2 =
  // queue problem, 3 = graph problem, 4 = GOAL.md problem — all
  // refuse the run, writing nothing.
  const publish = exec({
    cmd: "/bin/sh",
    args: [
      "-c",
      feedPublishScript({
        bunPath: bun,
        scriptPath: input.project.repo + "/apps/agentts/scripts/daily-feed-publish.ts",
        queuePath: input.run.queuePath,
        graphPath: input.run.graphPath,
        goalPath: input.run.goalPath,
        feedPath: input.run.feedPath,
        datedFeedPath: input.run.datedFeedPath,
        feedId: input.run.feedId,
        dryRun,
      }),
    ],
  });
  if (publish.exitCode === 2) {
    return refused(["queue: " + publishErrorMessage(publish.stdout)]);
  }
  if (publish.exitCode === 3) {
    return refused(["graph: " + publishErrorMessage(publish.stdout)]);
  }
  if (publish.exitCode === 4) {
    return refused(["GOAL.md: " + publishErrorMessage(publish.stdout)]);
  }
  if (publish.exitCode !== 0) {
    return refused(["publish failed: " + publishErrorMessage(publish.stdout) + " " + (publish.stderr ?? "").slice(0, 200)]);
  }
  let summary: PublishSummary;
  try {
    summary = parsePublishSummary(publish.stdout);
  } catch (e) {
    throw new Error("daily-feed: publish summary is malformed: " + (e as Error).message);
  }

  // 3. Report. The verdict is evidence, NOT acceptance: the PM
  // reviews the feed and decides order changes.
  return buildDailyFeedReport({
    feedId: input.run.feedId,
    verdict: dryRun ? "dry-run" : "published",
    dryRun,
    owner: input.owner,
    launchedBy: input.launchedBy,
    cancelChecked,
    cancelled: false,
    counts: summary.counts,
    feedPath: summary.feedPath,
    datedFeedPath: summary.datedFeedPath,
    drift: summary.drift,
    top: summary.top,
    sample: summary.sample,
  });
}
