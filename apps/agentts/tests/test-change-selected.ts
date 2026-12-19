#!/usr/bin/env bun
/**
 * Change-selected tier-1 selection (review-push filing "change-selected
 * tier-1 never selects the message-queue section (or several other
 * sections) for changes to their own implementation files").
 *
 * The bug: `sections --change-files <implementation file>` selected
 * only the always-run set — the `workflows/` prefix rule in
 * scripts/suite-inventory.ts silently skipped every workflow file as
 * docs, and FILE_AREA_EXACT had no entries for the implementation
 * files, the helper scripts, or the test-support files and fixtures
 * a section reads. A section ran only when its test file changed,
 * never when its implementation changed.
 *
 * This suite drives the real CLI (it cannot import
 * scripts/suite-inventory.ts — that file runs main() on import):
 *
 *   A. Each listed implementation file selects its section.
 *   B. The same-sweep extras (dogfood files, helper scripts, the
 *      reads map, test-support files and fixtures) select theirs.
 *   C. A genuine doc under workflows/ still maps to nothing (and
 *      silently — docs are not unmapped, they are skipped).
 *   D. An unregistered file under workflows/ is loud, not swallowed:
 *      it prints "maps to no area" and selects the always-run set.
 *   E. `suite-inventory.ts check` passes — it now includes the
 *      reads-map coverage check (acceptance (b)): every file a
 *      section reads maps to an area.
 *
 *   bun tests/test-change-selected.ts
 *   Exit 0 on PASS, 1 on any mismatch.
 */
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");

const BUN = "/opt/hatch-image/bin/bun";
const SCRIPT = path.join(ROOT, "scripts", "suite-inventory.ts");

const FAILURES: string[] = [];
function fail(msg: string): void {
  console.log(`FAIL: ${msg}`);
  FAILURES.push(msg);
}
function ok(msg: string): void {
  console.log(msg);
}
function check(cond: boolean, msg: string): void {
  if (cond) ok(msg);
  else fail(msg);
}

function sections(args: string[]): { rc: number; out: string; err: string } {
  const r = spawnSync(BUN, [SCRIPT, "sections", ...args], {
    encoding: "utf8",
    cwd: ROOT,
    env: { ...process.env },
    maxBuffer: 64 * 1024 * 1024,
  });
  return { rc: r.status ?? 1, out: r.stdout ?? "", err: r.stderr ?? "" };
}

function slugsFor(file: string): { slugs: string[]; err: string; rc: number } {
  const r = sections(["--change-files", file]);
  let slugs: string[] = [];
  try {
    slugs = (JSON.parse(r.out) as { slug: string }[]).map((s) => s.slug);
  } catch {
    // Leave slugs empty; the check below reports it.
  }
  return { slugs, err: r.err, rc: r.rc };
}

function expectSelects(file: string, slug: string, note: string): void {
  const r = slugsFor(file);
  check(
    r.rc === 0 && r.slugs.includes(slug) && !r.err.includes("maps to no area"),
    `${note}: --change-files ${file} selects ${slug} with no unmapped note (got rc=${r.rc} slugs=[${r.slugs.join(",")}] err=${JSON.stringify(r.err.slice(0, 120))})`,
  );
}

async function main(): Promise<number> {
  // ------------------------------------------------------------ §A listed files
  console.log("\n=== A. the filing's listed files select their sections ===");
  expectSelects("workflows/library/message-queue.ts", "message-queue", "A message-queue.ts");
  expectSelects("workflows/library/message-check.ts", "message-queue", "A message-check.ts");
  expectSelects("scripts/message-queue-poll.ts", "message-queue", "A message-queue-poll.ts");
  expectSelects("scripts/preflight.ts", "preflight", "A preflight.ts");
  expectSelects("scripts/daily-feed-publish.ts", "bra252", "A daily-feed-publish.ts");
  expectSelects("workflows/dogfood/daily-ai-briefing.ts", "bra123", "A daily-ai-briefing.ts");
  expectSelects("workflows/dogfood/briefing-prep.ts", "bra123", "A briefing-prep.ts");
  expectSelects("scripts/scheduler-reassign.ts", "bra160", "A scheduler-reassign.ts");
  expectSelects("scripts/worker-lifecycle.ts", "bra213", "A scripts/worker-lifecycle.ts");
  expectSelects("scripts/triage-rank.ts", "bra210a", "A triage-rank.ts");
  expectSelects("scripts/dependency-graph.ts", "bra251", "A dependency-graph.ts");
  expectSelects("scripts/merge-driver-shape.ts", "bra159", "A merge-driver-shape.ts");

  // ------------------------------------------------------------ §B same-sweep extras
  console.log("\n=== B. the same-sweep extras select their sections ===");
  expectSelects("workflows/dogfood/briefing-prior-work.ts", "bra123", "B briefing-prior-work.ts");
  expectSelects("workflows/dogfood/briefing-worker.ts", "bra123", "B briefing-worker.ts");
  expectSelects("workflows/dogfood/bugfix-worker.ts", "bra143", "B bugfix-worker.ts");
  expectSelects("workflows/dogfood/workflow-bugfix-bra54.ts", "mock", "B workflow-bugfix-bra54.ts (core-plugin leg)");
  expectSelects("workflows/dogfood/workflow-bugfix-bra54.ts", "bra143", "B workflow-bugfix-bra54.ts (core-worker leg)");
  expectSelects("workflows/dogfood/briefing-workers.json", "bra123", "B briefing-workers.json");
  expectSelects("scripts/combine-tier1.ts", "two-phase", "B combine-tier1.ts");
  expectSelects("scripts/phase1-sections.ts", "two-phase", "B phase1-sections.ts");
  expectSelects("scripts/split-tier1-chunks.ts", "two-phase", "B split-tier1-chunks.ts");
  expectSelects("scripts/record-copy-manifest.sh", "bra159", "B record-copy-manifest.sh");
  expectSelects("section-reads.json", "preflight", "B section-reads.json");
  expectSelects("tests/tick-standin.ts", "bra110", "B tick-standin.ts (core-gate leg)");
  expectSelects("tests/tick-standin.ts", "bra123", "B tick-standin.ts (briefing leg)");
  expectSelects("tests/tick-standin.ts", "bra176", "B tick-standin.ts (dispatch leg)");
  expectSelects("tests/fixtures/judge-fix-loop-input.json", "bra112", "B judge-fix-loop-input.json (core-gate leg)");
  expectSelects("tests/fixtures/judge-fix-loop-input.json", "mock", "B judge-fix-loop-input.json (core-plugin leg)");
  expectSelects("tests/fixtures/never-lands-worker.ts", "server-restart", "B never-lands-worker.ts");
  expectSelects("tests/fixtures/bra124-discover.json", "bra123", "B bra124-discover.json");
  expectSelects("tests/fixtures/bra124-pool.json", "bra124pool", "B bra124-pool.json");
  expectSelects("tests/fixtures/bra214-stale-durablets", "bra214", "B bra214-stale-durablets");
  expectSelects("tests/fixtures/plan-driven-work/bra110-plan-input.json", "bra138", "B bra110-plan-input.json");
  expectSelects("tests/fixtures/plan-driven-work/mock-plan-input.json", "bra129", "B mock-plan-input.json (core-exec leg)");
  expectSelects("tests/fixtures/plan-driven-work/mock-plan-input.json", "bra138", "B mock-plan-input.json (core-cli leg)");
  expectSelects("tests/workflows/bra71-lib.ts", "bra132", "B bra71-lib.ts");
  expectSelects("tests/workflows/workflow-bra165-ledger.ts", "bra165", "B workflow-bra165-ledger.ts");
  expectSelects("tests/workflows/workflow-bra166-audit.ts", "bra166", "B workflow-bra166-audit.ts");
  expectSelects("tests/workflows/workflow-bra61-slow.ts", "bra176", "B workflow-bra61-slow.ts");
  expectSelects("tests/workflows/workflow-bra71.ts", "bra132", "B workflow-bra71.ts");
  expectSelects("tests/workflows/workflow-bra72-exec.ts", "bra176", "B workflow-bra72-exec.ts");
  expectSelects("tests/workflows/workflow-checker-class.ts", "checker", "B workflow-checker-class.ts");
  expectSelects("tests/workflows/workflow-checker-wiring-pass.ts", "checker", "B workflow-checker-wiring-pass.ts");
  expectSelects("tests/workflows/workflow-clock.ts", "mock", "B workflow-clock.ts");
  expectSelects("tests/workflows/workflow-gate-hold.ts", "mock", "B workflow-gate-hold.ts");
  expectSelects("tests/workflows/workflow-judge-fix-loop.ts", "bra112", "B workflow-judge-fix-loop.ts");

  // ------------------------------------------------------------ §C docs still silent
  // A doc is skipped, not unmapped: no per-file "maps to no area"
  // note, and the selection is exactly the always-run set (read
  // from the inventory, so this stays true if that set changes).
  // The summary "no changed file maps to an area" note still prints
  // — it is the always-run-set notice, not a per-file unmapped note.
  console.log("\n=== C. a genuine doc under workflows/ still maps to nothing ===");
  const inv = JSON.parse(
    fs.readFileSync(path.join(ROOT, "suite-inventory.json"), "utf8"),
  ) as { sections: { slug: string; tier: number; alwaysRun: boolean }[] };
  const alwaysRun = inv.sections.filter((s) => s.tier === 1 && s.alwaysRun).map((s) => s.slug);
  const doc = slugsFor("workflows/README.md");
  check(
    doc.rc === 0 &&
      JSON.stringify(doc.slugs) === JSON.stringify(alwaysRun) &&
      !doc.err.includes("maps to no area"),
    `C workflows/README.md selects exactly the always-run set (${alwaysRun.length} sections) with no per-file unmapped note (got rc=${doc.rc} slugs=[${doc.slugs.join(",")}] err=${JSON.stringify(doc.err.slice(0, 120))})`,
  );

  // ------------------------------------------------------------ §D unregistered is loud
  console.log("\n=== D. an unregistered file under workflows/ is loud, not swallowed ===");
  const loud = slugsFor("workflows/rubrics/presentation-doc-rubric.json");
  check(
    loud.rc === 0 &&
      loud.err.includes("maps to no area") &&
      !loud.slugs.includes("bra123"),
    `D workflows/rubrics/presentation-doc-rubric.json prints "maps to no area" and selects nothing extra (got rc=${loud.rc} err=${JSON.stringify(loud.err.slice(0, 160))})`,
  );

  // ------------------------------------------------------------ §E check covers the reads map
  console.log("\n=== E. suite-inventory check passes (reads-map coverage) ===");
  const c = spawnSync(BUN, [SCRIPT, "check"], {
    encoding: "utf8",
    cwd: ROOT,
    env: { ...process.env },
    maxBuffer: 64 * 1024 * 1024,
  });
  check(
    (c.status ?? 1) === 0,
    `E bun scripts/suite-inventory.ts check exits 0 (got ${c.status}: ${((c.stdout ?? "") + (c.stderr ?? "")).slice(0, 300)})`,
  );

  console.log("");
  if (FAILURES.length) {
    console.log(`CHANGE-SELECTED FAIL: ${FAILURES.length} check(s) failed`);
    for (const f of FAILURES) console.log(`  - ${f}`);
    return 1;
  }
  console.log("PASS change-selected tier-1 selection suite (listed files, same-sweep extras, docs silent, unregistered loud, reads-map coverage in check)");
  return 0;
}

process.exit(await main());
