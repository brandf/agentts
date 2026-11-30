#!/usr/bin/env bun
/**
 * daily-feed-publish — the in-shell publish step of the daily-feed
 * workflow (workflows/library/daily-feed.ts, BRA-252).
 *
 * The workflow's exec traps cannot return large data (the ~60KB
 * trap-stdout cap), so this script does the file I/O around the
 * workflow's pure helpers: it reads the ranked queue JSON + the
 * dependency graph JSON + GOAL.md from disk, builds the feed with
 * buildFeed, and writes the outputs atomically (temp file + rename —
 * a failure never leaves a partial output). Only a one-line JSON
 * summary is printed on stdout.
 *
 * Usage:
 *   bun scripts/daily-feed-publish.ts --queue <ranked-queue.json>
 *     --graph <dependency-graph.json> --goal <GOAL.md>
 *     --feed <daily-feed.json> --dated <daily-feed-YYYY-MM-DD.json>
 *     --feed-id <id> [--dry-run]
 *
 * Exit codes: 0 = published (and written, unless --dry-run); 2 = the
 * queue file is missing, unparsable, or has zero items; 3 = the graph
 * file is missing or unparsable, or its triageId does not match the
 * queue's; 4 = GOAL.md is missing or unparsable; 1 = any other
 * failure. On failure one JSON line {"error": ..., "message": ...}
 * is printed on stdout.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import {
  buildFeed,
  parseGraph,
  parseQueue,
  type DailyFeed,
  type DependencyGraph,
  type RankedQueue,
} from "../workflows/library/daily-feed";
import { parseGoalOrder, type GoalOrder } from "../workflows/library/triage";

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
  const graphPath = arg("--graph", argv);
  const goalPath = arg("--goal", argv);
  const feedPath = arg("--feed", argv);
  const datedFeedPath = arg("--dated", argv);
  const feedId = arg("--feed-id", argv);
  const dryRun = argv.includes("--dry-run");
  for (const [name, value] of [
    ["--queue", queuePath],
    ["--graph", graphPath],
    ["--goal", goalPath],
    ["--feed", feedPath],
    ["--dated", datedFeedPath],
    ["--feed-id", feedId],
  ] as const) {
    if (value === null || value === "") fail("bad-args", "missing required argument " + name, 1);
  }

  let queueText: string;
  try {
    queueText = fs.readFileSync(queuePath as string, "utf8");
  } catch (e) {
    fail("queue-missing", "queue file not found: " + queuePath + " (" + (e as Error).message + ")", 2);
  }
  let queue: RankedQueue;
  try {
    queue = parseQueue(queueText as string);
  } catch (e) {
    fail("queue-unparsable", (e as Error).message, 2);
  }
  if (queue.items.length === 0) {
    fail("queue-empty", "daily-feed: queue has zero items — refusing rather than publishing an empty feed", 2);
  }

  let graphText: string;
  try {
    graphText = fs.readFileSync(graphPath as string, "utf8");
  } catch (e) {
    fail("graph-missing", "graph file not found: " + graphPath + " (" + (e as Error).message + ")", 3);
  }
  let graph: DependencyGraph;
  try {
    graph = parseGraph(graphText as string);
  } catch (e) {
    fail("graph-unparsable", (e as Error).message, 3);
  }

  let goalText: string;
  try {
    goalText = fs.readFileSync(goalPath as string, "utf8");
  } catch (e) {
    fail("goal-missing", "GOAL.md not found: " + goalPath + " (" + (e as Error).message + ")", 4);
  }
  let goal: GoalOrder;
  try {
    goal = parseGoalOrder(goalText as string);
  } catch (e) {
    fail("goal-unparsable", (e as Error).message, 4);
  }

  const generatedAt = new Date().toISOString();
  let feed: DailyFeed;
  let drift;
  try {
    ({ feed, drift } = buildFeed({ queue, graph, goal, generatedAt }));
  } catch (e) {
    // buildFeed's throws are pipeline-integrity refusals (zero items
    // is caught above; the triageId mismatch is a graph problem).
    fail("graph-mismatch", (e as Error).message, 3);
  }
  const feedJson = JSON.stringify(feed, null, 2) + "\n";

  let bytesWritten = 0;
  if (!dryRun) {
    try {
      writeAtomic(datedFeedPath as string, feedJson);
      writeAtomic(feedPath as string, feedJson);
      bytesWritten =
        fs.statSync(datedFeedPath as string).size + fs.statSync(feedPath as string).size;
      // Verify: re-read the stable feed and confirm it parses with
      // the same item count — a write that cannot be read back is a
      // failure, not a success. (fail() exits directly.)
      const back = JSON.parse(fs.readFileSync(feedPath as string, "utf8")) as { items?: unknown[] };
      if (!Array.isArray(back.items) || back.items.length !== feed.items.length) {
        fail("verify-failed", "written feed does not read back with " + feed.items.length + " items", 1);
      }
    } catch (e) {
      fail("write-failed", "writing outputs failed: " + (e as Error).message, 1);
    }
  }

  console.log(
    JSON.stringify({
      ok: true,
      feedId,
      counts: feed.counts,
      driftCount: drift.length,
      drift,
      top: feed.items.slice(0, 5).map((i) => i.issueId),
      sample: feed.items.slice(0, 3),
      feedPath,
      datedFeedPath,
      bytesWritten,
    }),
  );
  return 0;
}

process.exit(main());
