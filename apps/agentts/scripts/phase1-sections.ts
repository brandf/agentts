#!/usr/bin/env bun
/**
 * phase1-sections — compute the Phase 1 section list for a merge's
 * two-phase tier-1 (D3).
 *
 * Phase 1 = the union of three sources, ordered preflight-first then
 * inventory order, deduplicated:
 *   1. change-selected set — `suite-inventory.ts sections
 *      --change-files <planned files>` (D3(a): the sections whose
 *      tests are selected by the batch's changed files; alwaysRun
 *      sections are included by the selection itself);
 *   2. overlap readers — `preflight.ts overlap --batch --json`
 *      (D3(b): the tier-1 sections that read a file two or more
 *      batch items modify);
 *   3. recently-failed set — `bench/recent-failures.json` (D3(c):
 *      tier-1 sections that failed in a merge tier-1 within the
 *      last RECENT_FAILURES_WINDOW_DAYS days).
 * Plus `preflight` first (D3(d)) whenever it is a tier-1 section.
 *
 * Usage:
 *   bun scripts/phase1-sections.ts --batch <batch.json>
 *     [--planned-files f,g] [--tree <dir>]
 *     [--recent-failures <path>] [--inventory <path>]
 *     [--reads <path>]
 * The batch file is the same shape the pre-flight takes:
 * {batch, tree?, liveRoot?, items: [{key, files, reports?,
 * readyReport?}]}. --planned-files overrides the batch's files for
 * the change-selected computation. --batch is required for the
 * overlap part: without it the overlap readers are [] (a single
 * file list has no item structure, so no file can be shared).
 *
 * Output: one JSON object on stdout —
 *   {phase1, changeSelected, overlapReaders, recentFailed}
 * Diagnostics (unmapped files, stale or non-tier-1 recent failures,
 * a missing recent-failures file) go to stderr. Exit 1 on any
 * failure: a missing batch/inventory file, malformed JSON, a
 * subprocess that fails, or a slug that is not a tier-1 section.
 *
 * The merge driver calls this once per merge and passes the
 * phase1 list to the merge workflow as `tier1Phase1`.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { spawnSync } from "node:child_process";

export const RECENT_FAILURES_WINDOW_DAYS = 7;

const BUN = "/opt/hatch-image/bin/bun";
const SCRIPTS_DIR = path.dirname(new URL(import.meta.url).pathname);
function defaultTree(): string {
  return path.resolve(SCRIPTS_DIR, "..", "..");
}
function appsDir(tree: string): string {
  return path.join(tree, "apps", "agentts");
}

function flag(args: string[], name: string): string | null {
  for (let i = 0; i < args.length; i++) {
    if (args[i] === name && i + 1 < args.length) return args[i + 1] as string;
    if (args[i]?.startsWith(name + "=")) return args[i]!.slice(name.length + 1);
  }
  return null;
}
function normRel(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\.\//, "");
}

export type RecentFailures = {
  version?: number;
  updatedAt?: string;
  runId?: string;
  failures: Record<string, { failedAt: string; runId?: string }>;
};

/** D3(c): the recently-failed slugs whose failure is inside the
 * window (default 7 days) and that are tier-1 sections. Stale slugs
 * and non-tier-1 slugs are dropped with a stderr note. */
export function recentFailuresWithinWindow(
  failures: RecentFailures,
  tier1Slugs: Set<string>,
  nowMs: number = Date.now(),
  windowDays: number = RECENT_FAILURES_WINDOW_DAYS,
): string[] {
  const cutoff = nowMs - windowDays * 24 * 60 * 60 * 1000;
  const out: string[] = [];
  for (const [slug, rec] of Object.entries(failures.failures ?? {})) {
    const failedAt = Date.parse(rec.failedAt);
    if (Number.isNaN(failedAt)) {
      console.error(`phase1-sections: recent-failures entry ${slug} has an unparsable failedAt ${rec.failedAt} — dropping it`);
      continue;
    }
    if (failedAt < cutoff) {
      console.error(`phase1-sections: recent-failures entry ${slug} is older than ${windowDays} days — dropping it`);
      continue;
    }
    if (!tier1Slugs.has(slug)) {
      console.error(`phase1-sections: recent-failures entry ${slug} is not a tier-1 section — dropping it`);
      continue;
    }
    out.push(slug);
  }
  return out;
}

/** D2/D3(d): order the Phase 1 set preflight-first, then inventory
 * order. `inventoryOrder` is the full tier-1 list in inventory
 * order; `set` is the Phase 1 set. */
export function orderPhase1(inventoryOrder: string[], set: Set<string>): string[] {
  const out: string[] = [];
  if (set.has("preflight") && inventoryOrder.includes("preflight")) out.push("preflight");
  for (const slug of inventoryOrder) {
    if (slug === "preflight") continue;
    if (set.has(slug)) out.push(slug);
  }
  return out;
}

/** Run a subprocess that prints one JSON object on stdout and
 * return the parsed object. The spawn is inlined at each call
 * site with the script path as a const, so the reads scanner can
 * follow it (a script path hidden behind a helper parameter is
 * invisible to the static scan, and the overlap map would miss
 * the transitive read). The subprocess's stderr is diagnostics
 * for the caller (notes about unmapped files etc.) — passed
 * through. Exit 1 on any failure. */
function runJson(r: { status: number | null; stdout: string; stderr: string }, what: string): unknown {
  if (r.stderr) process.stderr.write(r.stderr);
  if (r.status !== 0) {
    console.error(`phase1-sections: ${what} failed (exit ${r.status ?? "?"})`);
    process.exit(1);
  }
  try {
    return JSON.parse(r.stdout) as unknown;
  } catch {
    console.error(`phase1-sections: ${what} printed unparsable JSON: ${r.stdout.slice(0, 200)}`);
    process.exit(1);
  }
}

function main(): number {
  const args = process.argv.slice(2);
  const batchPath = flag(args, "--batch");
  const plannedFilesRaw = flag(args, "--planned-files");
  const tree = flag(args, "--tree") ?? defaultTree();
  const recentFailuresPath = flag(args, "--recent-failures") ?? path.join(appsDir(tree), "bench", "recent-failures.json");
  const inventoryPath = flag(args, "--inventory") ?? path.join(appsDir(tree), "suite-inventory.json");
  const readsPath = flag(args, "--reads");

  let inventory: { sections: Array<{ slug: string; tier: number }> };
  try {
    inventory = JSON.parse(fs.readFileSync(inventoryPath, "utf8")) as typeof inventory;
  } catch (e) {
    console.error(`phase1-sections: cannot read inventory ${inventoryPath}: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
  const tier1Order = inventory.sections.filter((s) => s.tier === 1).map((s) => s.slug);
  const tier1 = new Set(tier1Order);

  // Planned files: explicit flag, else the union of the batch items'
  // files (the batch file is the same shape the pre-flight takes).
  let plannedFiles: string[] = [];
  if (plannedFilesRaw) {
    plannedFiles = plannedFilesRaw.split(",").map((s) => normRel(s.trim())).filter(Boolean);
  } else if (batchPath) {
    let batch: { items?: Array<{ files?: string[] }> };
    try {
      batch = JSON.parse(fs.readFileSync(batchPath, "utf8")) as typeof batch;
    } catch (e) {
      console.error(`phase1-sections: cannot read batch ${batchPath}: ${e instanceof Error ? e.message : String(e)}`);
      return 1;
    }
    plannedFiles = [...new Set((batch.items ?? []).flatMap((it) => (it.files ?? []).map(normRel)))];
  }

  // 1. Change-selected set.
  let changeSelected: string[] = [];
  if (plannedFiles.length > 0) {
    const inventoryScript = path.join(appsDir(tree), "scripts", "suite-inventory.ts");
    const picked = runJson(
      spawnSync(BUN, [inventoryScript, "sections", "--change-files", plannedFiles.join(",")], { encoding: "utf8" }),
      "suite-inventory.ts sections --change-files",
    ) as Array<{ slug: string }>;
    changeSelected = picked.map((s) => s.slug);
    for (const slug of changeSelected) {
      if (!tier1.has(slug)) {
        console.error(`phase1-sections: change-selected slug ${slug} is not a tier-1 section`);
        return 1;
      }
    }
  }

  // 2. Overlap readers (requires the batch; without it there is no
  // item structure and no file can be shared).
  let overlapReaders: string[] = [];
  if (batchPath) {
    const preflightScript = path.join(appsDir(tree), "scripts", "preflight.ts");
    const ov = runJson(
      spawnSync(
        BUN,
        [
          preflightScript,
          "overlap",
          "--batch",
          batchPath,
          "--tree",
          tree,
          ...(readsPath ? ["--reads", readsPath] : []),
          "--json",
        ],
        { encoding: "utf8" },
      ),
      "preflight.ts overlap --batch --json",
    ) as { tier1Readers?: string[] };
    overlapReaders = ov.tier1Readers ?? [];
    for (const slug of overlapReaders) {
      if (!tier1.has(slug)) {
        console.error(`phase1-sections: overlap reader ${slug} is not a tier-1 section`);
        return 1;
      }
    }
  } else {
    console.error("phase1-sections: no --batch given — overlap readers are [] (overlap needs a batch's item structure)");
  }

  // 3. Recently-failed set (missing file = empty set).
  let recentFailed: string[] = [];
  if (fs.existsSync(recentFailuresPath)) {
    let parsed: RecentFailures;
    try {
      parsed = JSON.parse(fs.readFileSync(recentFailuresPath, "utf8")) as RecentFailures;
    } catch (e) {
      console.error(`phase1-sections: cannot parse recent-failures ${recentFailuresPath}: ${e instanceof Error ? e.message : String(e)}`);
      return 1;
    }
    recentFailed = recentFailuresWithinWindow(parsed, tier1);
  } else {
    console.error(`phase1-sections: no recent-failures file at ${recentFailuresPath} — recent-failed set is empty`);
  }

  const set = new Set([...changeSelected, ...overlapReaders, ...recentFailed]);
  if (tier1.has("preflight")) set.add("preflight");
  const phase1 = orderPhase1(tier1Order, set);
  console.log(
    JSON.stringify({ phase1, changeSelected, overlapReaders, recentFailed }),
  );
  return 0;
}

if (import.meta.main) process.exit(main());
