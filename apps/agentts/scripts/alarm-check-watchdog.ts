#!/usr/bin/env bun
/**
 * alarm-check-watchdog — the per-run-file watchdog for the fleet-health
 * alarm check (defect 12, parent Fleet Ops / BRA-137).
 *
 * The fleet-health alarm check (cron `fleet-health-alarm-check`, every
 * 30 min) writes its verdict to a per-run file in the goal's
 * hidden_files dir. That file is the fallback — its promise is that a
 * file is written for every check run. Six checks ran and wrote
 * nothing (17:22, 18:52, 20:52, 22:52, 23:22 Nov 23; 19:22 Nov 24),
 * and a missing file was only caught if someone looked for it.
 *
 * This script is the detector: given the runs that fired (from the
 * cron run history — a run is missing ONLY when the history says it
 * fired and no file exists for it; an empty 30-min slot where no run
 * fired is not a miss), it reports for each run whether its per-run
 * file exists. It checks BOTH filename patterns the writer uses —
 * `alarm-check-YYYY-MM-DD-HHMM.md` (current) and
 * `fleet-ops-alarm-check-YYYY-MM-DD-HHMM.md` (Nov 23) — and a run
 * counts as present when EITHER exists. (The Nov 24 lesson: a "no
 * file" claim must be checked against all patterns the writer uses —
 * the 05:22/05:52 checks were wrongly filed as missing because the
 * report searched only `fleet-ops-alarm-check-*`; their files exist
 * under `alarm-check-*`.) A file under any other pattern does not
 * count — the writer never uses it.
 *
 * Pure and deterministic: it reads the dir, never writes to it, and
 * never touches the real goal workspace except when the caller points
 * it there. Exit 0 when every fired run has a file, 1 when any fired
 * run is missing (fails loudly, naming the missing runs), 2 on a
 * usage or validation error (a malformed timestamp, a missing dir).
 *
 * Usage (from the cron job body — the previous run's timestamp):
 *   bun apps/agentts/scripts/alarm-check-watchdog.ts \
 *     --dir ~/workspace/goals/agentts-r2-milestone/hidden_files \
 *     --runs 2026-11-24-1922
 *   bun apps/agentts/scripts/alarm-check-watchdog.ts \
 *     --dir <dir> --runs-file <one YYYY-MM-DD-HHMM timestamp per line>
 *
 * Run by bun; not in the tsconfig include, so it is verified at
 * runtime by its test (tests/test-alarm-check-watchdog.ts), not by
 * tsc. The test file is the tier-1 section `alarm-check-watchdog`.
 */

import * as fs from "node:fs";
import * as path from "node:path";

/** A run timestamp: `YYYY-MM-DD-HHMM` (e.g. `2026-11-23-1722`). */
export type AlarmCheckRunTs = string;

/** The two filename patterns the writer uses, in current-first order. */
export const ALARM_CHECK_PATTERNS = [
  "alarm-check-",
  "fleet-ops-alarm-check-",
] as const;

/** The expected per-run filenames for one run, current pattern first. */
export function expectedAlarmCheckFiles(runTs: AlarmCheckRunTs): string[] {
  return ALARM_CHECK_PATTERNS.map((p) => `${p}${runTs}.md`);
}

/** True when `ts` is a well-formed `YYYY-MM-DD-HHMM` timestamp. */
export function isValidRunTs(ts: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})-(\d{2})(\d{2})$/.exec(ts);
  if (!m) return false;
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  return (
    month >= 1 && month <= 12 &&
    day >= 1 && day <= 31 &&
    hour >= 0 && hour <= 23 &&
    minute >= 0 && minute <= 59
  );
}

/**
 * For each fired run, whether its per-run file exists in `dir`.
 * `found[run]` is the filename that exists (the current pattern when
 * both exist) or null. Throws on a malformed timestamp or a missing
 * dir — a run the watchdog cannot check is a loud failure, never a
 * silent present. Reads only; never writes.
 */
export function checkAlarmCheckFiles(args: {
  runs: AlarmCheckRunTs[];
  dir: string;
}): {
  runs: AlarmCheckRunTs[];
  present: AlarmCheckRunTs[];
  missing: AlarmCheckRunTs[];
  found: Record<AlarmCheckRunTs, string | null>;
} {
  for (const run of args.runs) {
    if (!isValidRunTs(run)) {
      throw new Error(`alarm-check-watchdog: malformed run timestamp ${JSON.stringify(run)} (expected YYYY-MM-DD-HHMM)`);
    }
  }
  if (!fs.existsSync(args.dir) || !fs.statSync(args.dir).isDirectory()) {
    throw new Error(`alarm-check-watchdog: dir does not exist or is not a directory: ${args.dir}`);
  }
  const present: AlarmCheckRunTs[] = [];
  const missing: AlarmCheckRunTs[] = [];
  const found: Record<AlarmCheckRunTs, string | null> = {};
  for (const run of args.runs) {
    const candidates = expectedAlarmCheckFiles(run);
    const hit = candidates.find((f) => fs.existsSync(path.join(args.dir, f))) ?? null;
    found[run] = hit;
    if (hit) present.push(run);
    else missing.push(run);
  }
  return { runs: [...args.runs], present, missing, found };
}

function usageError(msg: string): never {
  console.error(`alarm-check-watchdog: ${msg}`);
  console.error(
    "usage: bun scripts/alarm-check-watchdog.ts --dir <hidden_files dir> --runs <YYYY-MM-DD-HHMM,...> [--runs-file <path>]",
  );
  process.exit(2);
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  let dir = "";
  const runs: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dir") {
      dir = argv[++i] ?? "";
    } else if (a === "--runs") {
      const v = argv[++i] ?? "";
      runs.push(...v.split(",").map((s) => s.trim()).filter(Boolean));
    } else if (a === "--runs-file") {
      const f = argv[++i] ?? "";
      if (!fs.existsSync(f)) usageError(`runs file does not exist: ${f}`);
      runs.push(
        ...fs.readFileSync(f, "utf8").split("\n").map((s) => s.trim()).filter(Boolean),
      );
    } else {
      usageError(`unknown argument: ${a}`);
    }
  }
  if (!dir) usageError("--dir is required");
  if (runs.length === 0) usageError("at least one run is required (--runs or --runs-file)");
  let result;
  try {
    result = checkAlarmCheckFiles({ runs, dir });
  } catch (e) {
    console.error(`alarm-check-watchdog: ${(e as Error).message}`);
    process.exit(2);
  }
  for (const run of result.runs) {
    const hit = result.found[run];
    if (hit) console.log(`PRESENT ${run} (${hit})`);
    else console.log(`MISSING ${run} (checked ${expectedAlarmCheckFiles(run).join(", ")})`);
  }
  if (result.missing.length) {
    console.log(
      `alarm-check-watchdog: ${result.missing.length} of ${result.runs.length} fired run(s) wrote no per-run file: ${result.missing.join(", ")}`,
    );
    process.exit(1);
  }
  console.log(`alarm-check-watchdog: all ${result.runs.length} fired run(s) have a per-run file`);
  process.exit(0);
}
