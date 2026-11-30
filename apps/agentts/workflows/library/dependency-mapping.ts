// dependency-mapping — encode the dependency mapping as a workflow (BRA-251).
//
// Triage (BRA-210) sorts the backlog per cycle and records, per item,
// its dependencies, what it blocks, its code area, and its bucket in
// the ranked queue JSON. This workflow persists that into the
// dependency graph the scheduler (BRA-160) reads as its reservation
// stations. It is related to triage, not duplicative: triage sorts
// dependencies at triage time; 251 persists them into the graph. The
// graph never invents a dependency — every edge comes from the queue
// or from the one stated derivation rule (conflict, below).
//
// The workflow's steps (exec traps, direct adapter):
//
// 0. Validate the input (pure): project + run fields present, owner
//    present (never assume launcher == owner — the Director launches
//    with owner set to the PM lead and never owns). Any failure
//    refuses the run, writing nothing.
// 1. Cancel check (when runId is present): read the run's status
//    from the queue.json in stateDir in-shell and refuse, writing
//    nothing, when it is cancelled — check-then-act before the
//    write step. When runId is absent the check is skipped
//    (cancelChecked false).
// 2. Graph + write: a bun script (scripts/dependency-graph.ts)
//    reads the ranked queue JSON + the GOAL.md release plan from
//    disk, builds the graph with the pure helpers in this file, and
//    writes the outputs atomically (temp file + rename — a failure
//    never leaves a partial output), then self-verifies by
//    re-reading the graph and parsing it back. Only a one-line JSON
//    summary returns — the graph itself never crosses a trap
//    boundary (exec-trap stdout caps at ~60KB; the real graph is
//    ~70KB and a 1,200-item queue's graph is far larger). In
//    dry-run mode the script computes but writes nothing.
// 3. Produce a mapping report. The verdict is evidence, NOT
//    acceptance: the PM reviews the graph and decides order changes.
//    (No lead workflow ever closes, merges, or decides acceptance —
//    that rule holds everywhere in the set.)
//
// The graph (the BRA-160 handoff — fixed here):
//
//   { generatedAt, source: { triageId, queuePath, queueGeneratedAt },
//     counts: { nodes, edges, ready, gatedButSpeculable, blocked, parked },
//     nodes: [{ issueId, title, priority, bucket, rank, codeArea,
//               decisionGated, dependencies, blocks }],
//     edges: [{ from, to, kind }] }
//
// `rank` is the item's index in the queue (0-based). Edge kinds, and
// only these: `dependsOn` (from a queue item's `dependencies[]`),
// `blocks` (from a queue item's `blocks[]`), `conflict` (derived:
// two nodes in the ready or gated-but-speculable buckets with the
// same non-`unknown` codeArea — they cannot run in parallel;
// `unknown` areas never conflict, because that would be guessing).
// An edge joins only nodes present in the queue: a dependency or
// block naming an issue outside the queue produces no edge (counted
// in `droppedEdges`), and a self-dependency produces no edge.
//
// Design decisions:
//
// 1. v0 rebuilds the whole graph deterministically from the latest
//    queue (idempotent rebuild, never an incremental merge). The
//    graph is a pure function of the queue: `generatedAt` IS the
//    queue's `generatedAt`, so the same queue always yields the
//    byte-identical graph. A graph whose timestamp were the run
//    time could never be byte-identical across runs, and the
//    scheduler needs a stable artifact to diff.
// 2. If a previous graph path is supplied, the report notes which
//    edges were added/removed vs it (counts + first 3 of each); if
//    absent, that note is empty. Nodes are not diffed — the edge
//    set is the scheduler's input, and it is what the report
//    carries.
// 3. GOAL.md is a presence guard in v0: the workflow verifies the
//    release-plan file exists (a graph without the release plan it
//    serves would be unanchored) but does not parse the r2 order —
//    triage owns the order, and 251 must not re-derive it. The
//    goal path is recorded in the report.
// 4. Edge order is deterministic: dependsOn + blocks edges first
//    (queue order, then listed order), then conflict edges (rank
//    pairs in order, earlier rank first). Duplicate (from, to,
//    kind) triples are collapsed.
// 5. Trap-stdout budget: the same ~60KB cap as merge/triage. The
//    graph trap returns one JSON summary line (counts, edges by
//    kind, dropped count, edge-change counts + first-3 samples,
//    first-3 nodes/edges). The graph file itself, the queue file,
//    and any edge list never cross a trap boundary.
//
// Known v0 limits, carried verbatim in every report:
//
// - v0 rebuilds the whole graph deterministically from the latest
//   queue — the graph is a pure function of the queue (generatedAt
//   is the queue's generatedAt, so the same queue yields the
//   byte-identical graph); there is no incremental merge, and a
//   stale graph is replaced wholesale, never patched.
// - The graph never invents a dependency: every edge comes from
//   the queue's dependencies/blocks or the conflict derivation
//   (same non-unknown codeArea among ready/gated items); unknown
//   areas never conflict, because that would be guessing.
// - Edges join only nodes present in the queue; a dependency or
//   block naming an issue outside the queue produces no edge
//   (counted in droppedEdges), and a self-dependency produces no
//   edge.
// - GOAL.md is a presence guard in v0: the workflow verifies the
//   release-plan file exists but does not parse the r2 order —
//   triage owns the order.
// - Cancellation is check-then-act before the write step only; the
//   driver also checks before each drive step. A cancel landing
//   mid-slice still finishes that slice's computation (read-only).
// - A false pass — a test that passes for the wrong reason — is NOT
//   diagnosed by this workflow (same limit as BRA-126/verify-fix).

import { exec } from "../../src/agentts";

/** Default bun binary. */
export const MAPPING_BUN_PATH = "/opt/hatch-image/bin/bun";

/** One ranked queue item (the triage handoff — the fields the graph
 * reads; `files`/`notes` are accepted when present and ignored). */
export interface RankedQueueItem {
  issueId: string;
  title: string;
  priority: string;
  bucket: "ready" | "gated-but-speculable" | "blocked" | "parked";
  dependencies: string[];
  codeArea: string;
  files?: string[];
  blocks: string[];
  decisionGated: boolean;
  notes?: string[];
}

/** The ranked queue JSON (the triage handoff). */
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

/** One graph node — a queue item, persisted with its rank. */
export interface GraphNode {
  issueId: string;
  title: string;
  priority: string;
  bucket: RankedQueueItem["bucket"];
  /** The item's index in the queue (0-based). */
  rank: number;
  codeArea: string;
  decisionGated: boolean;
  dependencies: string[];
  blocks: string[];
}

/** One graph edge. Kinds, and only these: `dependsOn` (from a queue
 * item's `dependencies[]`), `blocks` (from a queue item's
 * `blocks[]`), `conflict` (derived: same non-unknown codeArea among
 * ready/gated nodes). */
export interface GraphEdge {
  from: string;
  to: string;
  kind: "dependsOn" | "blocks" | "conflict";
}

/** The dependency graph JSON (the BRA-160 handoff — fixed here). */
export interface DependencyGraph {
  /** The queue's generatedAt — the graph is a pure function of the
   * queue, so the same queue yields the byte-identical graph. */
  generatedAt: string;
  source: {
    triageId: string;
    queuePath: string;
    queueGeneratedAt: string;
  };
  counts: {
    nodes: number;
    edges: number;
    ready: number;
    gatedButSpeculable: number;
    blocked: number;
    parked: number;
  };
  nodes: GraphNode[];
  edges: GraphEdge[];
}

/** Per-project config (mechanics §3 — the same shape for every lead
 * workflow). The workflow never reads agentts.project.json itself;
 * the launcher inlines it here. */
export interface MappingProjectConfig {
  /** Linear project id/key (e.g. "P-BRA-2"). */
  linearProject: string;
  /** Absolute path of the project's repo (the live tree). */
  repo: string;
  /** Absolute path of the project's AgentTS state dir. */
  stateDir: string;
  /** Lead roster: role -> chat/session id. Carried for future
   * per-lead routing; mapping does not dispatch. */
  roster: Record<string, string>;
  /** Numeric thresholds the workflow enforces (unused by mapping
   * v0 — carried for the set). */
  thresholds?: Record<string, number>;
  /** Per-run scratch dir, supplied by the launcher. */
  workDir: string;
  /** Per-run resume dir, supplied by the launcher. */
  resumeDir: string;
}

/** Per-run mapping input (the workflow's own contract). */
export interface MappingRunInput {
  /** e.g. "BRA-251-MAP-2026-11-21". */
  mappingId: string;
  /** Ranked queue JSON input path (triage's output). */
  queuePath: string;
  /** GOAL.md path (the release plan — presence-guarded, not parsed). */
  goalPath: string;
  /** Stable graph JSON output path (same content as the dated one,
   * overwritten). */
  graphPath: string;
  /** Dated graph JSON output path. */
  datedGraphPath: string;
  /** Previous graph JSON path (optional): when supplied, the report
   * notes which edges were added/removed vs it. */
  previousGraphPath?: string;
  /** bun binary (default /opt/hatch-image/bin/bun). */
  bunPath?: string;
  /** Plan the mapping but write nothing (default false). */
  dryRun?: boolean;
  /** The run's own id — when present, the workflow checks the run's
   * cancelled flag in stateDir/queue.json before writing. */
  runId?: string;
}

/** Input to the dependency-mapping workflow (two layers, mechanics §3). */
export interface DependencyMappingInput {
  project: MappingProjectConfig;
  run: MappingRunInput;
  /** Launching session (provenance). */
  launchedBy?: string;
  /** Owning session — the session that executes and drives the run
   * (the PM lead). Required: never assume launcher == owner. */
  owner: string;
}

/** The edge changes vs a previous graph (counts + first-3 samples —
 * the full edge lists never cross a trap boundary). */
export interface EdgeChanges {
  added: number;
  removed: number;
  addedSample: GraphEdge[];
  removedSample: GraphEdge[];
}

/** The mapping report — the workflow's output, for the PM's review. */
export interface DependencyMappingReport {
  mappingId: string;
  /** "mapped" means the graph was written and the counts reconcile.
   * "dry-run" means the plan is clean and nothing was written.
   * "failed" means the mapping did not happen. None of these is
   * acceptance: the PM reviews the graph and decides order changes. */
  verdict: string;
  dryRun: boolean;
  owner: string;
  launchedBy?: string;
  /** The cancelled flag was checked before the write step. */
  cancelChecked: boolean;
  /** The run was cancelled when checked. */
  cancelled: boolean;
  graphPath: string;
  datedGraphPath: string;
  goalPath: string;
  counts: DependencyGraph["counts"];
  edgesByKind: {
    dependsOn: number;
    blocks: number;
    conflict: number;
  };
  /** Dependencies/blocks naming issues outside the queue (or a
   * self-dependency) — produced no edge. */
  droppedEdges: number;
  /** Edges added/removed vs the previous graph (empty when no
   * previous graph was supplied). */
  edgeChanges: EdgeChanges;
  /** First 3 nodes (rank order) — a sample, never the full list. */
  sampleNodes: GraphNode[];
  /** First 3 edges — a sample, never the full list. */
  sampleEdges: GraphEdge[];
  /** The known v0 limits, carried verbatim in every report. */
  knownLimit: string;
  /** Every discrepancy, named with its counts. Empty when mapped. */
  notes: string[];
}

/** The graph script's one-line JSON summary (returned by the graph
 * trap). Counts + first-3 samples only: the graph itself never
 * crosses a trap boundary. */
export interface GraphSummary {
  ok: boolean;
  mappingId: string;
  counts: DependencyGraph["counts"];
  edgesByKind: {
    dependsOn: number;
    blocks: number;
    conflict: number;
  };
  droppedEdges: number;
  edgeChanges: EdgeChanges;
  graphPath: string;
  datedGraphPath: string;
  stableGraphPath: string;
  bytesWritten: number;
  top: string[];
  sampleNodes: GraphNode[];
  sampleEdges: GraphEdge[];
}

export const MAPPING_KNOWN_LIMIT =
  "v0 limit: v0 rebuilds the whole graph deterministically from the latest queue - the graph is a pure function of the queue (generatedAt is the queue's generatedAt, so the same queue yields the byte-identical graph); there is no incremental merge, and a stale graph is replaced wholesale, never patched; the graph never invents a dependency - every edge comes from the queue's dependencies/blocks or the conflict derivation (same non-unknown codeArea among ready/gated items); unknown areas never conflict, because that would be guessing; edges join only nodes present in the queue - a dependency or block naming an issue outside the queue produces no edge (counted in droppedEdges), and a self-dependency produces no edge; GOAL.md is a presence guard in v0 - the workflow verifies the release-plan file exists but does not parse the r2 order (triage owns the order); cancellation is check-then-act before the write step only - the driver also checks before each drive step, and a cancel landing mid-slice still finishes that slice's computation (read-only); a false pass - a test that passes for the wrong reason - is NOT diagnosed by this workflow (same limit as BRA-126/verify-fix).";

/** Single-quote a string for /bin/sh. Pure. */
export function shellQuote(s: string): string {
  return "'" + s.replace(/'/g, "'\\''") + "'";
}

/** Parse a ranked queue JSON text into a RankedQueue. Pure —
 * unit-tested directly. Throws loudly on any malformation: a graph
 * built from a misparsed queue would mislead the scheduler. A queue
 * with zero items refuses with its own message — mapping an empty
 * backlog is a refusal, not an empty graph. */
export function parseRankedQueue(text: string): RankedQueue {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    throw new Error("dependency-mapping: queue JSON is not valid JSON: " + (e as Error).message);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("dependency-mapping: queue JSON is not a JSON object");
  }
  const o = parsed as Record<string, unknown>;
  if (typeof o.generatedAt !== "string" || o.generatedAt === "") {
    throw new Error("dependency-mapping: queue JSON has no generatedAt string");
  }
  if (typeof o.triageId !== "string" || o.triageId === "") {
    throw new Error("dependency-mapping: queue JSON has no triageId string");
  }
  if (typeof o.source !== "string" || o.source === "") {
    throw new Error("dependency-mapping: queue JSON has no source string");
  }
  const counts = o.counts as Record<string, unknown> | undefined;
  if (
    typeof counts !== "object" ||
    counts === null ||
    typeof counts.open !== "number" ||
    typeof counts.ready !== "number" ||
    typeof counts.gatedButSpeculable !== "number" ||
    typeof counts.blocked !== "number" ||
    typeof counts.parked !== "number" ||
    typeof counts.duplicates !== "number" ||
    typeof counts.wontFix !== "number"
  ) {
    throw new Error("dependency-mapping: queue JSON has no counts object with open/ready/gatedButSpeculable/blocked/parked/duplicates/wontFix numbers");
  }
  if (!Array.isArray(o.items)) {
    throw new Error("dependency-mapping: queue JSON has no items array");
  }
  if (o.items.length === 0) {
    throw new Error("dependency-mapping: queue has zero items — refusing rather than mapping an empty backlog");
  }
  const items: RankedQueueItem[] = [];
  for (const raw of o.items as unknown[]) {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      throw new Error("dependency-mapping: queue item is not a JSON object");
    }
    const it = raw as Record<string, unknown>;
    if (typeof it.issueId !== "string" || it.issueId === "") {
      throw new Error("dependency-mapping: queue item has no issueId string");
    }
    if (typeof it.title !== "string") {
      throw new Error("dependency-mapping: queue item " + JSON.stringify(it.issueId) + " has no title string");
    }
    if (typeof it.priority !== "string") {
      throw new Error("dependency-mapping: queue item " + JSON.stringify(it.issueId) + " has no priority string");
    }
    if (
      typeof it.bucket !== "string" ||
      !["ready", "gated-but-speculable", "blocked", "parked"].includes(it.bucket as string)
    ) {
      throw new Error("dependency-mapping: queue item " + JSON.stringify(it.issueId) + " has no valid bucket string");
    }
    if (!Array.isArray(it.dependencies) || !it.dependencies.every((d) => typeof d === "string")) {
      throw new Error("dependency-mapping: queue item " + JSON.stringify(it.issueId) + " has no dependencies string array");
    }
    if (typeof it.codeArea !== "string" || it.codeArea === "") {
      throw new Error("dependency-mapping: queue item " + JSON.stringify(it.issueId) + " has no codeArea string");
    }
    if (!Array.isArray(it.blocks) || !it.blocks.every((d) => typeof d === "string")) {
      throw new Error("dependency-mapping: queue item " + JSON.stringify(it.issueId) + " has no blocks string array");
    }
    if (typeof it.decisionGated !== "boolean") {
      throw new Error("dependency-mapping: queue item " + JSON.stringify(it.issueId) + " has no decisionGated boolean");
    }
    items.push({
      issueId: it.issueId as string,
      title: it.title as string,
      priority: it.priority as string,
      bucket: it.bucket as RankedQueueItem["bucket"],
      dependencies: it.dependencies as string[],
      codeArea: it.codeArea as string,
      blocks: it.blocks as string[],
      decisionGated: it.decisionGated as boolean,
    });
  }
  return {
    generatedAt: o.generatedAt as string,
    source: o.source as string,
    triageId: o.triageId as string,
    counts: {
      open: counts.open as number,
      ready: counts.ready as number,
      gatedButSpeculable: counts.gatedButSpeculable as number,
      blocked: counts.blocked as number,
      parked: counts.parked as number,
      duplicates: counts.duplicates as number,
      wontFix: counts.wontFix as number,
    },
    items,
  };
}

/** Parse a dependency graph JSON text into a DependencyGraph. Pure —
 * unit-tested directly. The same strictness as parseRankedQueue:
 * the previous-graph diff and the write-back verification both
 * trust this parser, so a malformed graph throws loudly instead
 * of diffing the wrong graph. */
export function parseDependencyGraph(text: string): DependencyGraph {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    throw new Error("dependency-mapping: graph JSON is not valid JSON: " + (e as Error).message);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("dependency-mapping: graph JSON is not a JSON object");
  }
  const o = parsed as Record<string, unknown>;
  if (typeof o.generatedAt !== "string" || o.generatedAt === "") {
    throw new Error("dependency-mapping: graph JSON has no generatedAt string");
  }
  const source = o.source as Record<string, unknown> | undefined;
  if (
    typeof source !== "object" ||
    source === null ||
    typeof source.triageId !== "string" ||
    typeof source.queuePath !== "string" ||
    typeof source.queueGeneratedAt !== "string"
  ) {
    throw new Error("dependency-mapping: graph JSON has no source object with triageId/queuePath/queueGeneratedAt strings");
  }
  const counts = o.counts as Record<string, unknown> | undefined;
  if (
    typeof counts !== "object" ||
    counts === null ||
    typeof counts.nodes !== "number" ||
    typeof counts.edges !== "number" ||
    typeof counts.ready !== "number" ||
    typeof counts.gatedButSpeculable !== "number" ||
    typeof counts.blocked !== "number" ||
    typeof counts.parked !== "number"
  ) {
    throw new Error("dependency-mapping: graph JSON has no counts object with nodes/edges/ready/gatedButSpeculable/blocked/parked numbers");
  }
  if (!Array.isArray(o.nodes) || !Array.isArray(o.edges)) {
    throw new Error("dependency-mapping: graph JSON has no nodes/edges arrays");
  }
  const nodes: GraphNode[] = [];
  for (const raw of o.nodes as unknown[]) {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      throw new Error("dependency-mapping: graph node is not a JSON object");
    }
    const n = raw as Record<string, unknown>;
    if (
      typeof n.issueId !== "string" ||
      typeof n.title !== "string" ||
      typeof n.priority !== "string" ||
      typeof n.bucket !== "string" ||
      !["ready", "gated-but-speculable", "blocked", "parked"].includes(n.bucket as string) ||
      typeof n.rank !== "number" ||
      typeof n.codeArea !== "string" ||
      typeof n.decisionGated !== "boolean" ||
      !Array.isArray(n.dependencies) ||
      !Array.isArray(n.blocks)
    ) {
      throw new Error("dependency-mapping: graph node is malformed: " + JSON.stringify(raw).slice(0, 200));
    }
    nodes.push({
      issueId: n.issueId as string,
      title: n.title as string,
      priority: n.priority as string,
      bucket: n.bucket as GraphNode["bucket"],
      rank: n.rank as number,
      codeArea: n.codeArea as string,
      decisionGated: n.decisionGated as boolean,
      dependencies: n.dependencies as string[],
      blocks: n.blocks as string[],
    });
  }
  const edges: GraphEdge[] = [];
  for (const raw of o.edges as unknown[]) {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      throw new Error("dependency-mapping: graph edge is not a JSON object");
    }
    const e = raw as Record<string, unknown>;
    if (
      typeof e.from !== "string" ||
      typeof e.to !== "string" ||
      typeof e.kind !== "string" ||
      !["dependsOn", "blocks", "conflict"].includes(e.kind as string)
    ) {
      throw new Error("dependency-mapping: graph edge is malformed: " + JSON.stringify(raw).slice(0, 200));
    }
    edges.push({ from: e.from as string, to: e.to as string, kind: e.kind as GraphEdge["kind"] });
  }
  return {
    generatedAt: o.generatedAt as string,
    source: {
      triageId: source.triageId as string,
      queuePath: source.queuePath as string,
      queueGeneratedAt: source.queueGeneratedAt as string,
    },
    counts: {
      nodes: counts.nodes as number,
      edges: counts.edges as number,
      ready: counts.ready as number,
      gatedButSpeculable: counts.gatedButSpeculable as number,
      blocked: counts.blocked as number,
      parked: counts.parked as number,
    },
    nodes,
    edges,
  };
}

/** Build the dependency graph from a ranked queue. Pure —
 * unit-tested directly. Deterministic: the same queue always yields
 * the same graph (generatedAt is the queue's generatedAt). Nodes
 * are the queue items in queue order (rank = index). Edges:
 * dependsOn + blocks from the items' lists (both endpoints must be
 * nodes in the graph; a dependency/block naming an issue outside
 * the queue, or the item itself, produces no edge and is counted
 * in droppedEdges), then conflict edges for every rank-ordered pair
 * of ready/gated-but-speculable nodes sharing a non-"unknown"
 * codeArea. Duplicate (from, to, kind) triples collapse. */
export function buildGraph(args: { queue: RankedQueue; queuePath: string }): { graph: DependencyGraph; droppedEdges: number } {
  const nodes: GraphNode[] = args.queue.items.map((item, rank) => ({
    issueId: item.issueId,
    title: item.title,
    priority: item.priority,
    bucket: item.bucket,
    rank,
    codeArea: item.codeArea,
    decisionGated: item.decisionGated,
    dependencies: [...item.dependencies],
    blocks: [...item.blocks],
  }));
  const nodeIds = new Set(nodes.map((n) => n.issueId));
  const edges: GraphEdge[] = [];
  const seen = new Set<string>();
  let droppedEdges = 0;
  const pushEdge = (from: string, to: string, kind: GraphEdge["kind"]): void => {
    if (from === to) {
      droppedEdges++;
      return;
    }
    if (!nodeIds.has(from) || !nodeIds.has(to)) {
      droppedEdges++;
      return;
    }
    const key = from + "\n" + to + "\n" + kind;
    if (seen.has(key)) return;
    seen.add(key);
    edges.push({ from, to, kind });
  };
  for (const item of args.queue.items) {
    for (const dep of item.dependencies) pushEdge(item.issueId, dep, "dependsOn");
    for (const blocked of item.blocks) pushEdge(item.issueId, blocked, "blocks");
  }
  const schedulable = nodes.filter((n) => n.bucket === "ready" || n.bucket === "gated-but-speculable");
  for (let i = 0; i < schedulable.length; i++) {
    for (let j = i + 1; j < schedulable.length; j++) {
      const a = schedulable[i];
      const b = schedulable[j];
      if (a.codeArea === "unknown" || b.codeArea === "unknown") continue;
      if (a.codeArea !== b.codeArea) continue;
      pushEdge(a.issueId, b.issueId, "conflict");
    }
  }
  const counts = {
    nodes: nodes.length,
    edges: edges.length,
    ready: nodes.filter((n) => n.bucket === "ready").length,
    gatedButSpeculable: nodes.filter((n) => n.bucket === "gated-but-speculable").length,
    blocked: nodes.filter((n) => n.bucket === "blocked").length,
    parked: nodes.filter((n) => n.bucket === "parked").length,
  };
  return {
    graph: {
      generatedAt: args.queue.generatedAt,
      source: {
        triageId: args.queue.triageId,
        queuePath: args.queuePath,
        queueGeneratedAt: args.queue.generatedAt,
      },
      counts,
      nodes,
      edges,
    },
    droppedEdges,
  };
}

/** Diff two graphs' edge sets: which edges were added/removed.
 * Pure — unit-tested directly. Counts + first-3 samples only: the
 * full lists never cross a trap boundary, so the caller carries
 * the samples, not the lists. */
export function compareGraphs(previous: DependencyGraph, current: DependencyGraph): EdgeChanges {
  const key = (e: GraphEdge): string => e.from + "\n" + e.to + "\n" + e.kind;
  const prevKeys = new Set(previous.edges.map(key));
  const curKeys = new Set(current.edges.map(key));
  const added = current.edges.filter((e) => !prevKeys.has(key(e)));
  const removed = previous.edges.filter((e) => !curKeys.has(key(e)));
  return {
    added: added.length,
    removed: removed.length,
    addedSample: added.slice(0, 3),
    removedSample: removed.slice(0, 3),
  };
}

/** Render the graph JSON deterministically (2-space indent +
 * trailing newline). Pure. The node/edge order is the build order,
 * so the same queue renders byte-identically. */
export function renderGraph(graph: DependencyGraph): string {
  return JSON.stringify(graph, null, 2) + "\n";
}

/** The graph trap's one-line JSON summary. Pure — unit-tested
 * directly. Throws loudly on any malformation: a graph that cannot
 * be trusted is worse than no graph at all. The counts must
 * reconcile (edges == the kind counts' sum, nodes == the bucket
 * counts' sum) or the summary is refused. */
export function parseGraphSummary(text: string): GraphSummary {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.trim().split("\n")[0] ?? "");
  } catch (e) {
    throw new Error("dependency-mapping: graph summary is not valid JSON: " + (e as Error).message);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("dependency-mapping: graph summary is not a JSON object");
  }
  const o = parsed as Record<string, unknown>;
  if (o.ok !== true) {
    throw new Error("dependency-mapping: graph summary is not ok: " + JSON.stringify(text.slice(0, 200)));
  }
  const counts = o.counts as Record<string, unknown> | undefined;
  const kinds = o.edgesByKind as Record<string, unknown> | undefined;
  const changes = o.edgeChanges as Record<string, unknown> | undefined;
  if (
    typeof o.mappingId !== "string" ||
    typeof counts !== "object" ||
    counts === null ||
    typeof counts.nodes !== "number" ||
    typeof counts.edges !== "number" ||
    typeof counts.ready !== "number" ||
    typeof counts.gatedButSpeculable !== "number" ||
    typeof counts.blocked !== "number" ||
    typeof counts.parked !== "number" ||
    typeof kinds !== "object" ||
    kinds === null ||
    typeof kinds.dependsOn !== "number" ||
    typeof kinds.blocks !== "number" ||
    typeof kinds.conflict !== "number" ||
    typeof o.droppedEdges !== "number" ||
    typeof changes !== "object" ||
    changes === null ||
    typeof changes.added !== "number" ||
    typeof changes.removed !== "number" ||
    !Array.isArray(changes.addedSample) ||
    !Array.isArray(changes.removedSample) ||
    typeof o.graphPath !== "string" ||
    typeof o.datedGraphPath !== "string" ||
    typeof o.stableGraphPath !== "string" ||
    typeof o.bytesWritten !== "number" ||
    !Array.isArray(o.top) ||
    !Array.isArray(o.sampleNodes) ||
    !Array.isArray(o.sampleEdges)
  ) {
    throw new Error("dependency-mapping: graph summary is missing fields: " + JSON.stringify(text.slice(0, 200)));
  }
  if ((counts.edges as number) !== (kinds.dependsOn as number) + (kinds.blocks as number) + (kinds.conflict as number)) {
    throw new Error(
      "dependency-mapping: graph summary edges " +
        counts.edges +
        " does not match the kind counts' sum " +
        ((kinds.dependsOn as number) + (kinds.blocks as number) + (kinds.conflict as number)),
    );
  }
  if (
    (counts.nodes as number) !==
    (counts.ready as number) + (counts.gatedButSpeculable as number) + (counts.blocked as number) + (counts.parked as number)
  ) {
    throw new Error(
      "dependency-mapping: graph summary nodes " +
        counts.nodes +
        " does not match the bucket counts' sum " +
        ((counts.ready as number) + (counts.gatedButSpeculable as number) + (counts.blocked as number) + (counts.parked as number)),
    );
  }
  const sampleEdge = (raw: unknown): GraphEdge => {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      throw new Error("dependency-mapping: graph summary edge sample is not a JSON object");
    }
    const e = raw as Record<string, unknown>;
    if (
      typeof e.from !== "string" ||
      typeof e.to !== "string" ||
      typeof e.kind !== "string" ||
      !["dependsOn", "blocks", "conflict"].includes(e.kind as string)
    ) {
      throw new Error("dependency-mapping: graph summary edge sample is malformed: " + JSON.stringify(raw).slice(0, 200));
    }
    return { from: e.from as string, to: e.to as string, kind: e.kind as GraphEdge["kind"] };
  };
  return {
    ok: true,
    mappingId: o.mappingId as string,
    counts: {
      nodes: counts.nodes as number,
      edges: counts.edges as number,
      ready: counts.ready as number,
      gatedButSpeculable: counts.gatedButSpeculable as number,
      blocked: counts.blocked as number,
      parked: counts.parked as number,
    },
    edgesByKind: {
      dependsOn: kinds.dependsOn as number,
      blocks: kinds.blocks as number,
      conflict: kinds.conflict as number,
    },
    droppedEdges: o.droppedEdges as number,
    edgeChanges: {
      added: changes.added as number,
      removed: changes.removed as number,
      addedSample: (changes.addedSample as unknown[]).map(sampleEdge),
      removedSample: (changes.removedSample as unknown[]).map(sampleEdge),
    },
    graphPath: o.graphPath as string,
    datedGraphPath: o.datedGraphPath as string,
    stableGraphPath: o.stableGraphPath as string,
    bytesWritten: o.bytesWritten as number,
    top: o.top as string[],
    sampleNodes: o.sampleNodes as GraphNode[],
    sampleEdges: (o.sampleEdges as unknown[]).map(sampleEdge),
  };
}

/** Extract the message from a graph error payload
 * ({"error": ..., "message": ...}, one JSON line on stdout). Falls
 * back to the raw text, trimmed. Pure — unit-tested directly. */
export function graphErrorMessage(text: string): string {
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
    throw new Error("dependency-mapping: cancel status is not a STATUS line: " + JSON.stringify(line.slice(0, 200)));
  }
  return m[1];
}

/** The graph script invocation: run scripts/dependency-graph.ts
 * under bun. The script reads the ranked queue JSON + the GOAL.md
 * release plan from disk, builds the graph with the pure helpers
 * in this file, and writes the outputs atomically (temp file +
 * rename). Only a one-line JSON summary returns. Pure — the
 * script's shape is unit-tested; the §D cases drive it end to
 * end. */
export function graphScript(args: {
  bunPath: string;
  scriptPath: string;
  queuePath: string;
  goalPath: string;
  graphPath: string;
  datedGraphPath: string;
  previousGraphPath?: string;
  mappingId: string;
  dryRun: boolean;
}): string {
  const parts = [
    shellQuote(args.bunPath),
    shellQuote(args.scriptPath),
    "--queue",
    shellQuote(args.queuePath),
    "--goal",
    shellQuote(args.goalPath),
    "--graph",
    shellQuote(args.graphPath),
    "--dated",
    shellQuote(args.datedGraphPath),
    "--mapping-id",
    shellQuote(args.mappingId),
  ];
  if (args.previousGraphPath !== undefined && args.previousGraphPath !== "") {
    parts.push("--previous", shellQuote(args.previousGraphPath));
  }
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
    " <<'MAPPING_CANCEL_PY'\n" +
    py.join("\n") +
    "\nMAPPING_CANCEL_PY"
  );
}

/** Assemble the report and its verdict from the step results. Pure —
 * unit-tested directly. The verdict is "mapped" only when the graph
 * was written (or planned, in dry-run mode) and every check passes;
 * "dry-run" when the plan is clean and nothing was written;
 * "failed" otherwise. Every failure is named in notes with its
 * counts. */
export function buildMappingReport(args: {
  mappingId: string;
  verdict: "mapped" | "failed" | "dry-run";
  dryRun: boolean;
  owner: string;
  launchedBy?: string;
  cancelChecked: boolean;
  cancelled: boolean;
  graphPath: string;
  datedGraphPath: string;
  goalPath: string;
  counts: DependencyGraph["counts"];
  edgesByKind: { dependsOn: number; blocks: number; conflict: number };
  droppedEdges: number;
  edgeChanges: EdgeChanges;
  sampleNodes: GraphNode[];
  sampleEdges: GraphEdge[];
  /** Refusal reasons — carried verbatim at the head of notes. */
  extraNotes?: string[];
}): DependencyMappingReport {
  const notes: string[] = [...(args.extraNotes ?? [])];
  if (args.cancelled) {
    notes.push("run cancelled — mapping refused, nothing was written");
  }
  if (args.droppedEdges > 0) {
    notes.push(
      args.droppedEdges +
        " dependencies/blocks named issues outside the queue (or the item itself) and produced no edge",
    );
  }
  return {
    mappingId: args.mappingId,
    verdict: args.verdict,
    dryRun: args.dryRun,
    owner: args.owner,
    launchedBy: args.launchedBy,
    cancelChecked: args.cancelChecked,
    cancelled: args.cancelled,
    graphPath: args.graphPath,
    datedGraphPath: args.datedGraphPath,
    goalPath: args.goalPath,
    counts: args.counts,
    edgesByKind: args.edgesByKind,
    droppedEdges: args.droppedEdges,
    edgeChanges: args.edgeChanges,
    sampleNodes: args.sampleNodes,
    sampleEdges: args.sampleEdges,
    knownLimit: MAPPING_KNOWN_LIMIT,
    notes,
  };
}

const EMPTY_COUNTS: DependencyGraph["counts"] = {
  nodes: 0,
  edges: 0,
  ready: 0,
  gatedButSpeculable: 0,
  blocked: 0,
  parked: 0,
};

const EMPTY_EDGES_BY_KIND = { dependsOn: 0, blocks: 0, conflict: 0 };
const EMPTY_EDGE_CHANGES: EdgeChanges = { added: 0, removed: 0, addedSample: [], removedSample: [] };

export default function mapDependencies(input: DependencyMappingInput): DependencyMappingReport {
  const bun = input.run.bunPath ?? MAPPING_BUN_PATH;
  const dryRun = input.run.dryRun ?? false;

  // 0. Scratch dir for the run. Created by the workflow.
  const mk = exec({ cmd: "mkdir", args: ["-p", input.project.workDir, input.project.workDir + "/tmp"] });
  if (mk.exitCode !== 0) {
    throw new Error("dependency-mapping: cannot create workDir " + input.project.workDir + " (rc " + mk.exitCode + ")");
  }
  // Whether the cancel check ran (set true by step 1 when a runId is
  // present). Declared here so the `refused` helper reports it live.
  let cancelChecked = false;
  const refused = (extraNotes: string[]): DependencyMappingReport =>
    buildMappingReport({
      mappingId: input.run.mappingId,
      verdict: "failed",
      dryRun,
      owner: input.owner,
      launchedBy: input.launchedBy,
      // The cancel flag is read live: a refusal after the cancel
      // check ran (e.g. a graph failure) reports cancelChecked true.
      // Early refusals (validation) run before the check and report
      // false.
      cancelChecked,
      cancelled: false,
      graphPath: input.run.graphPath,
      datedGraphPath: input.run.datedGraphPath,
      goalPath: input.run.goalPath,
      counts: EMPTY_COUNTS,
      edgesByKind: EMPTY_EDGES_BY_KIND,
      droppedEdges: 0,
      edgeChanges: EMPTY_EDGE_CHANGES,
      sampleNodes: [],
      sampleEdges: [],
      extraNotes,
    });

  // 0b. Validate the input (pure): every field the workflow needs
  // must be present before any trap runs. The owner is required —
  // never assume launcher == owner.
  if (typeof input.project !== "object" || input.project === null) {
    return refused(["dependency-mapping: input has no project object"]);
  }
  if (typeof input.run !== "object" || input.run === null) {
    return refused(["dependency-mapping: input has no run object"]);
  }
  if (typeof input.run.mappingId !== "string" || input.run.mappingId === "") {
    return refused(["dependency-mapping: run has no mappingId string"]);
  }
  if (typeof input.owner !== "string" || input.owner === "") {
    return refused(["dependency-mapping: input has no owner string — the owner is the driving session, never assumed from the launcher"]);
  }
  if (typeof input.project.linearProject !== "string" || input.project.linearProject === "") {
    return refused(["dependency-mapping: project has no linearProject string"]);
  }
  if (typeof input.project.repo !== "string" || input.project.repo === "") {
    return refused(["dependency-mapping: project has no repo string"]);
  }
  if (typeof input.project.stateDir !== "string" || input.project.stateDir === "") {
    return refused(["dependency-mapping: project has no stateDir string"]);
  }
  if (typeof input.project.workDir !== "string" || input.project.workDir === "") {
    return refused(["dependency-mapping: project has no workDir string"]);
  }
  if (typeof input.project.resumeDir !== "string" || input.project.resumeDir === "") {
    return refused(["dependency-mapping: project has no resumeDir string"]);
  }
  for (const field of ["queuePath", "goalPath", "graphPath", "datedGraphPath"] as const) {
    if (typeof input.run[field] !== "string" || (input.run[field] as string) === "") {
      return refused(["dependency-mapping: run has no " + field + " string"]);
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
        "dependency-mapping: cancel check failed unexpectedly (rc " +
          check.exitCode +
          "): " +
          ((check.stderr ?? "") + (check.stdout ?? "")).slice(0, 200),
      );
    }
    let status: string;
    try {
      status = parseRunStatus(check.stdout);
    } catch (e) {
      throw new Error("dependency-mapping: cancel status is malformed: " + (e as Error).message);
    }
    cancelChecked = true;
    if (status === "cancelled") {
      return buildMappingReport({
        mappingId: input.run.mappingId,
        verdict: "failed",
        dryRun,
        owner: input.owner,
        launchedBy: input.launchedBy,
        cancelChecked: true,
        cancelled: true,
        graphPath: input.run.graphPath,
        datedGraphPath: input.run.datedGraphPath,
        goalPath: input.run.goalPath,
        counts: EMPTY_COUNTS,
        edgesByKind: EMPTY_EDGES_BY_KIND,
        droppedEdges: 0,
        edgeChanges: EMPTY_EDGE_CHANGES,
        sampleNodes: [],
        sampleEdges: [],
      });
    }
  }

  // 2. Graph + write: the bun script reads the ranked queue JSON +
  // GOAL.md from disk, builds the graph with the pure helpers, and
  // writes the outputs atomically. Only a one-line JSON summary
  // returns. In dry-run mode it computes but writes nothing.
  // Exit 2 = queue missing/unparsable/zero items, 3 = GOAL.md
  // missing, 4 = previous graph missing/unparsable — all refuse the
  // run, writing nothing.
  const graph = exec({
    cmd: "/bin/sh",
    args: [
      "-c",
      graphScript({
        bunPath: bun,
        scriptPath: input.project.repo + "/apps/agentts/scripts/dependency-graph.ts",
        queuePath: input.run.queuePath,
        goalPath: input.run.goalPath,
        graphPath: input.run.graphPath,
        datedGraphPath: input.run.datedGraphPath,
        previousGraphPath: input.run.previousGraphPath,
        mappingId: input.run.mappingId,
        dryRun,
      }),
    ],
  });
  if (graph.exitCode === 2) {
    return refused(["graph: queue problem: " + graphErrorMessage(graph.stdout)]);
  }
  if (graph.exitCode === 3) {
    return refused(["graph: GOAL.md problem: " + graphErrorMessage(graph.stdout)]);
  }
  if (graph.exitCode === 4) {
    return refused(["graph: previous graph problem: " + graphErrorMessage(graph.stdout)]);
  }
  if (graph.exitCode !== 0) {
    return refused(["graph failed: " + graphErrorMessage(graph.stdout) + " " + (graph.stderr ?? "").slice(0, 200)]);
  }
  let summary: GraphSummary;
  try {
    summary = parseGraphSummary(graph.stdout);
  } catch (e) {
    throw new Error("dependency-mapping: graph summary is malformed: " + (e as Error).message);
  }

  // 3. Report. The verdict is evidence, NOT acceptance: the PM
  // reviews the graph and decides order changes. The counts +
  // first-3 samples ride in the summary (a few KB, far under the
  // trap cap); the graph file itself is the record.
  return buildMappingReport({
    mappingId: input.run.mappingId,
    verdict: dryRun ? "dry-run" : "mapped",
    dryRun,
    owner: input.owner,
    launchedBy: input.launchedBy,
    cancelChecked,
    cancelled: false,
    graphPath: summary.graphPath,
    datedGraphPath: summary.datedGraphPath,
    goalPath: input.run.goalPath,
    counts: summary.counts,
    edgesByKind: summary.edgesByKind,
    droppedEdges: summary.droppedEdges,
    edgeChanges: summary.edgeChanges,
    sampleNodes: summary.sampleNodes,
    sampleEdges: summary.sampleEdges,
  });
}
