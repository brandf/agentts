#!/usr/bin/env bun
/**
 * triage-rank — the in-shell rank step of the triage workflow
 * (workflows/library/triage.ts, BRA-210).
 *
 * The workflow's exec traps cannot return large data (the ~60KB
 * trap-stdout cap), so this script does the file I/O around the
 * workflow's pure helpers: it reads BACKLOG.md from disk, ranks
 * its open list with rankBacklogIssues, renders the drift note,
 * and writes the outputs atomically (temp file + rename — a
 * failure never leaves a partial output). Only a one-line JSON
 * summary is printed on stdout — counts + top 5 keys + the first
 * TRIAGE_BACKLOG_DRIFT_MAX drift entries + the truncated total.
 * The full drift list is in the drift-note file: on the real
 * BACKLOG.md it is ~140KB, far over the trap cap, so the summary
 * never carries it whole. There is no Linear call on this path
 * and GOAL.md is not read here at all.
 *
 * Usage:
 *   bun scripts/triage-rank.ts --backlog <BACKLOG.md>
 *     --queue <ranked-queue-YYYY-MM-DD.json>
 *     --drift <drift-note-YYYY-MM-DD.md>
 *     --stable <ranked-queue.json>
 *     --triage-id <id> --source <source> --wont-fix '<json>' [--dry-run]
 *
 * Exit codes: 0 = ranked (and written, unless --dry-run); 2 =
 * BACKLOG.md is missing or has no open filings; 1 = any other
 * failure. On failure one JSON line {"error": ..., "message": ...}
 * is printed on stdout.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import {
  parseBacklogFilings,
  rankBacklogIssues,
  renderDriftNote,
  TRIAGE_BACKLOG_DRIFT_MAX,
  type RankedQueue,
  type WontFixEntry,
} from "../workflows/library/triage";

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
  const backlogFile = arg("--backlog", argv);
  const queuePath = arg("--queue", argv);
  const driftNotePath = arg("--drift", argv);
  const stableQueuePath = arg("--stable", argv);
  const triageId = arg("--triage-id", argv);
  const source = arg("--source", argv);
  const wontFixJson = arg("--wont-fix", argv) ?? "[]";
  const dryRun = argv.includes("--dry-run");
  for (const [name, value] of [
    ["--backlog", backlogFile],
    ["--queue", queuePath],
    ["--drift", driftNotePath],
    ["--stable", stableQueuePath],
    ["--triage-id", triageId],
    ["--source", source],
  ] as const) {
    if (value === null || value === "") fail("bad-args", "missing required argument " + name, 1);
  }
  let wontFix: WontFixEntry[];
  try {
    const parsed: unknown = JSON.parse(wontFixJson);
    if (!Array.isArray(parsed)) throw new Error("wont-fix is not an array");
    wontFix = parsed as WontFixEntry[];
  } catch (e) {
    fail("bad-args", "wont-fix is not valid JSON: " + (e as Error).message, 1);
  }

  let backlogText: string;
  try {
    backlogText = fs.readFileSync(backlogFile as string, "utf8");
  } catch (e) {
    fail("backlog-missing", "BACKLOG.md not found: " + backlogFile + " (" + (e as Error).message + ")", 2);
  }
  const filings = parseBacklogFilings(backlogText as string);
  const ranked = rankBacklogIssues({ filings, wontFix });
  if (ranked.open === 0) {
    fail(
      "empty-open-list",
      "BACKLOG.md has no open filings (" + ranked.closed + " closed, " + filings.length + " total) — refusing rather than ranking an empty backlog",
      2,
    );
  }
  const counts = {
    open: ranked.open,
    ready: ranked.items.filter((i) => i.bucket === "ready").length,
    gatedButSpeculable: ranked.items.filter((i) => i.bucket === "gated-but-speculable").length,
    blocked: ranked.items.filter((i) => i.bucket === "blocked").length,
    parked: ranked.items.filter((i) => i.bucket === "parked").length,
    duplicates: ranked.duplicates.length,
    wontFix: wontFix.length,
  };
  const generatedAt = new Date().toISOString();
  const queue: RankedQueue = {
    generatedAt,
    source: source as string,
    triageId: triageId as string,
    counts,
    items: ranked.items,
  };
  const queueJson = JSON.stringify(queue, null, 2) + "\n";
  const driftNote = renderDriftNote({
    triageId: triageId as string,
    generatedAt,
    drift: ranked.drift,
    counts,
    orderLabel: "the BACKLOG.md order",
  });

  let bytesWritten = 0;
  if (!dryRun) {
    try {
      writeAtomic(queuePath as string, queueJson);
      writeAtomic(driftNotePath as string, driftNote);
      writeAtomic(stableQueuePath as string, queueJson);
      bytesWritten =
        fs.statSync(queuePath as string).size +
        fs.statSync(driftNotePath as string).size +
        fs.statSync(stableQueuePath as string).size;
      // Verify: re-read the queue and confirm it parses with the
      // same item count — a write that cannot be read back is a
      // failure, not a success. (fail() exits directly.)
      const back = JSON.parse(fs.readFileSync(queuePath as string, "utf8")) as { items?: unknown[] };
      if (!Array.isArray(back.items) || back.items.length !== ranked.items.length) {
        fail("verify-failed", "written queue does not read back with " + ranked.items.length + " items", 1);
      }
    } catch (e) {
      fail("write-failed", "writing outputs failed: " + (e as Error).message, 1);
    }
  }

  // The summary carries at most the first TRIAGE_BACKLOG_DRIFT_MAX
  // drift entries plus the truncated total — the full list is in
  // the drift-note file. driftCount is the full total, so the
  // reader can tell a prefix from the whole list.
  const driftTruncated = Math.max(0, ranked.drift.length - TRIAGE_BACKLOG_DRIFT_MAX);
  console.log(
    JSON.stringify({
      ok: true,
      open: ranked.open,
      counts,
      driftCount: ranked.drift.length,
      drift: ranked.drift.slice(0, TRIAGE_BACKLOG_DRIFT_MAX),
      driftTruncated,
      duplicates: ranked.duplicates,
      queuePath,
      driftNotePath,
      stableQueuePath,
      bytesWritten,
      top: ranked.items.slice(0, 5).map((i) => i.issueId),
    }),
  );
  return 0;
}

process.exit(main());
