#!/usr/bin/env bun
/**
 * dependency-graph — the in-shell graph step of the dependency-mapping
 * workflow (workflows/library/dependency-mapping.ts, BRA-251).
 *
 * The workflow's exec traps cannot return large data (the ~60KB
 * trap-stdout cap), so this script does the file I/O around the
 * workflow's pure helpers: it reads the ranked queue JSON from disk,
 * verifies the GOAL.md release plan exists, builds the graph with
 * buildGraph, diffs it against the previous graph when one is
 * supplied, and writes the outputs atomically (temp file + rename —
 * a failure never leaves a partial output). Only a one-line JSON
 * summary is printed on stdout.
 *
 * Usage:
 *   bun scripts/dependency-graph.ts --queue <ranked-queue.json>
 *     --goal <GOAL.md> --graph <dependency-graph.json>
 *     --dated <dependency-graph-YYYY-MM-DD.json>
 *     --mapping-id <id> [--previous <dependency-graph.json>]
 *     [--dry-run]
 *
 * Exit codes: 0 = mapped (and written, unless --dry-run); 2 = the
 * queue file is missing, unparsable, or has zero items; 3 = GOAL.md
 * is missing; 4 = the previous graph is missing or unparsable;
 * 1 = any other failure. On failure one JSON line
 * {"error": ..., "message": ...} is printed on stdout.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import {
  parseRankedQueue,
  parseDependencyGraph,
  buildGraph,
  compareGraphs,
  renderGraph,
  type DependencyGraph,
} from "../workflows/library/dependency-mapping";

function fail(kind: string, message: string, code: number): never {
  console.log(JSON.stringify({ error: kind, message }));
  process.exit(code);
}

function arg(name: string, argv: string[]): string | null {
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : null;
}

function writeAtomic(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = filePath + ".tmp-" + process.pid;
  fs.writeFileSync(tmp, content);
  fs.renameSync(tmp, filePath);
}

function main(): number {
  const argv = process.argv.slice(2);
  const queuePath = arg("--queue", argv);
  const goalPath = arg("--goal", argv);
  const graphPath = arg("--graph", argv);
  const datedGraphPath = arg("--dated", argv);
  const mappingId = arg("--mapping-id", argv);
  const previousGraphPath = arg("--previous", argv);
  const dryRun = argv.includes("--dry-run");
  for (const [name, value] of [
    ["--queue", queuePath],
    ["--goal", goalPath],
    ["--graph", graphPath],
    ["--dated", datedGraphPath],
    ["--mapping-id", mappingId],
  ] as const) {
    if (value === null || value === "") fail("bad-args", "missing required argument " + name, 1);
  }

  let queueText: string;
  try {
    queueText = fs.readFileSync(queuePath as string, "utf8");
  } catch (e) {
    fail("queue-missing", "queue file not found: " + queuePath + " (" + (e as Error).message + ")", 2);
  }
  let queue;
  try {
    queue = parseRankedQueue(queueText as string);
  } catch (e) {
    fail("queue-unparsable", (e as Error).message, 2);
  }

  // GOAL.md is a presence guard in v0: the release plan must exist
  // for the graph to be anchored. It is not parsed — triage owns
  // the order.
  try {
    fs.statSync(goalPath as string);
  } catch (e) {
    fail("goal-missing", "GOAL.md not found: " + goalPath + " (" + (e as Error).message + ")", 3);
  }

  const { graph, droppedEdges } = buildGraph({ queue, queuePath: queuePath as string });

  let edgeChanges = { added: 0, removed: 0, addedSample: [], removedSample: [] } as ReturnType<typeof compareGraphs>;
  if (previousGraphPath !== null && previousGraphPath !== "") {
    let previousText: string;
    try {
      previousText = fs.readFileSync(previousGraphPath as string, "utf8");
    } catch (e) {
      fail("previous-missing", "previous graph file not found: " + previousGraphPath + " (" + (e as Error).message + ")", 4);
    }
    let previous: DependencyGraph;
    try {
      previous = parseDependencyGraph(previousText as string);
    } catch (e) {
      fail("previous-unparsable", (e as Error).message, 4);
    }
    edgeChanges = compareGraphs(previous, graph);
  }

  const graphJson = renderGraph(graph);
  const edgesByKind = {
    dependsOn: graph.edges.filter((e) => e.kind === "dependsOn").length,
    blocks: graph.edges.filter((e) => e.kind === "blocks").length,
    conflict: graph.edges.filter((e) => e.kind === "conflict").length,
  };

  let bytesWritten = 0;
  if (!dryRun) {
    try {
      writeAtomic(graphPath as string, graphJson);
      writeAtomic(datedGraphPath as string, graphJson);
      bytesWritten = fs.statSync(graphPath as string).size + fs.statSync(datedGraphPath as string).size;
      // Verify: re-read the graph and confirm it parses back with
      // the same node/edge counts — a write that cannot be read
      // back is a failure, not a success. (fail() exits directly.)
      const back = parseDependencyGraph(fs.readFileSync(graphPath as string, "utf8"));
      if (back.nodes.length !== graph.nodes.length || back.edges.length !== graph.edges.length) {
        fail(
          "verify-failed",
          "written graph does not read back with " + graph.nodes.length + " nodes / " + graph.edges.length + " edges",
          1,
        );
      }
    } catch (e) {
      // fail() above exits directly, so any error reaching here is a
      // write failure, not a verification failure.
      fail("write-failed", "writing outputs failed: " + (e as Error).message, 1);
    }
  }

  console.log(
    JSON.stringify({
      ok: true,
      mappingId,
      counts: graph.counts,
      edgesByKind,
      droppedEdges,
      edgeChanges,
      graphPath,
      datedGraphPath,
      stableGraphPath: graphPath,
      bytesWritten,
      top: graph.nodes.slice(0, 3).map((n) => n.issueId),
      sampleNodes: graph.nodes.slice(0, 3),
      sampleEdges: graph.edges.slice(0, 3),
    }),
  );
  return 0;
}

process.exit(main());
