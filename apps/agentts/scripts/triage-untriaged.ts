#!/usr/bin/env bun
/**
 * triage-untriaged — the in-shell untriaged step of the triage
 * workflow (workflows/library/triage.ts, BRA-210 amendment — the
 * PM triage step).
 *
 * The workflow's exec traps cannot return large data (the ~60KB
 * trap-stdout cap), so this script does the file I/O around the
 * workflow's pure helpers: it reads BACKLOG.md + GOAL.md from
 * disk, checks for filings that arrived since the last pass,
 * triages them with triageUntriagedFilings (dependencies mapped,
 * code areas assigned from the GOAL.md parallel-work map,
 * priorities re-ranked with ripple effects), and writes the
 * markers + re-triage record atomically (temp file + rename — a
 * failure never leaves a partial BACKLOG.md). Only a one-line
 * JSON summary is printed on stdout. A pass with nothing to
 * decide (no untriaged filings, no triaged-as-filed filings
 * seen for the first time) writes nothing — no record entry, no
 * markers.
 *
 * Usage:
 *   bun scripts/triage-untriaged.ts --backlog <BACKLOG.md>
 *     --goal <GOAL.md> --triage-id <id> [--dry-run]
 *
 * Exit codes: 0 = done (summary on stdout — checked true, or
 * checked false when BACKLOG.md is missing, which skips the step
 * with a note and leaves the triage verdict unaffected); 3 =
 * GOAL.md missing or unparsable; 1 = any other failure. On
 * failure one JSON line {"error": ..., "message": ...} is
 * printed on stdout.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import {
  checkUntriaged,
  triageUntriagedFilings,
  renderRetriageRecord,
  applyUntriagedResults,
  parseParallelWorkMap,
  filingSlug,
  type CodeAreaEntry,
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
  const goalFile = arg("--goal", argv);
  const triageId = arg("--triage-id", argv);
  const dryRun = argv.includes("--dry-run");
  for (const [name, value] of [
    ["--backlog", backlogFile],
    ["--goal", goalFile],
    ["--triage-id", triageId],
  ] as const) {
    if (value === null || value === "") fail("bad-args", "missing required argument " + name, 1);
  }

  // A missing BACKLOG.md skips the step with a note — the triage
  // verdict is unaffected (the Linear ranking does not depend on
  // it). Exit 0, checked false.
  let backlogText: string;
  try {
    backlogText = fs.readFileSync(backlogFile as string, "utf8");
  } catch {
    console.log(
      JSON.stringify({
        ok: true,
        checked: false,
        reason: "BACKLOG.md not found: " + backlogFile,
        found: 0,
        triaged: 0,
        skippedMarked: 0,
        skippedTriaged: 0,
        orderChanged: false,
        bumps: [],
        recordPath: backlogFile,
      }),
    );
    return 0;
  }
  let goalText: string;
  try {
    goalText = fs.readFileSync(goalFile as string, "utf8");
  } catch (e) {
    fail("goal-missing", "GOAL.md not found: " + goalFile + " (" + (e as Error).message + ")", 3);
  }
  let codeMap: Record<string, CodeAreaEntry>;
  try {
    codeMap = parseParallelWorkMap(goalText as string);
  } catch (e) {
    fail("goal-unparsable", (e as Error).message, 3);
  }

  const generatedAt = new Date().toISOString();
  const check = checkUntriaged(backlogText);
  const pass = triageUntriagedFilings({ check, codeMap });
  const triagedCount = pass.verdicts.filter((v) => v.verdict === "triaged" || v.verdict === "kept-as-filed").length;

  // A pass with nothing to decide writes nothing — no record
  // entry, no markers. The summary still reports what it found.
  if (pass.verdicts.length > 0) {
    const recordEntry = renderRetriageRecord({
      triageId: triageId as string,
      generatedAt,
      pass,
      skippedMarkedCount: check.skippedMarked.length,
    });
    let newText: string;
    try {
      newText = applyUntriagedResults(backlogText, { pass, recordEntry, generatedAt });
    } catch (e) {
      fail("apply-failed", (e as Error).message, 1);
    }
    if (!dryRun) {
      try {
        writeAtomic(backlogFile as string, newText);
        // Verify: re-read and confirm the record entry + every
        // new marker are present — a write that cannot be read
        // back is a failure, not a success. (fail() exits
        // directly.)
        const back = fs.readFileSync(backlogFile as string, "utf8");
        if (!back.includes(recordEntry.split("\n")[0])) {
          fail("verify-failed", "written BACKLOG.md does not contain the re-triage record entry", 1);
        }
        for (const v of pass.verdicts) {
          if (!v.writeMarker) continue;
          const markerLine =
            "- **Marker:** pm-triage: " + filingSlug(v.title) + "/" + generatedAt.slice(0, 10) + ".";
          if (!back.includes(markerLine)) {
            fail("verify-failed", "written BACKLOG.md is missing the marker for " + v.title, 1);
          }
        }
      } catch (e) {
        fail("write-failed", "writing BACKLOG.md failed: " + (e as Error).message, 1);
      }
    }
  }

  console.log(
    JSON.stringify({
      ok: true,
      checked: true,
      found: check.untriaged.length,
      triaged: triagedCount,
      skippedMarked: check.skippedMarked.length,
      skippedTriaged: check.skippedTriaged.length,
      orderChanged: pass.orderChanged,
      bumps: pass.bumps,
      recordPath: backlogFile,
    }),
  );
  return 0;
}

process.exit(main());
