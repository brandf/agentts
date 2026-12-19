#!/usr/bin/env bun
/**
 * Tests for the two-phase tier-1 (run.sh --phase1 +
 * scripts/split-tier1-chunks.ts + scripts/combine-tier1.ts +
 * scripts/phase1-sections.ts + the merge workflow's phase plumbing
 * and failed-section reconciliation).
 *
 *   A. The Phase 1 computation: the real phase1-sections.ts against
 *      the real copy tree with a drill-shaped fixture batch (two
 *      items sharing merge.ts) and a fixture recent-failures file.
 *      Preflight first, the exact union of the three sources in
 *      inventory order, no duplicates, every slug tier-1; the
 *      7-day window (8-day-old excluded, 1-day-old included), a
 *      non-tier-1 slug dropped, an unparsable failedAt dropped;
 *      bra88 (recent-failures only) is in Phase 1, and the stale
 *      and non-tier-1 slugs are not.
 *   B. The stop gate: the real combine-tier1.ts with fixture chunk
 *      dirs. A stopped run (a Phase 1 chunk failure) reports phase
 *      stopped-phase1 with Phase 2 not started, names the failed
 *      slug, prints the STOPPED line, and exits 1 — without
 *      reading a Phase 2 chunk report that was never written. A
 *      complete run with a Phase 2-only failure reports phase
 *      complete and exits 1; a complete passing run exits 0.
 *   C. The phase-field shape: report-tier1.json carries exactly
 *      the settled keys (phase, phase1 with failedSlugs, phase2
 *      with status, resumed skipped-via-resume count, plus the
 *      old fields unchanged).
 *   D. Validation probes: run.sh --phase1 with a bogus slug
 *      refuses loudly before driving any chunk; --phase1 with
 *      --only, and --phase1 with --tier 2, both refuse with
 *      exit 2.
 *   E. Unit tests on the real functions: tier1RunScript's
 *      --phase1 plumbing and its (PASS|STOPPED) grep;
 *      parseTierSummaryLine on a STOPPED line (and the old PASS
 *      lines still parse); parseTier1PhaseReport;
 *      reconcileTier1Summary with the failed accounting — the
 *      batch-41 first-run numbers (summary 81/6370, aggregation
 *      81/6415, the failed preflight's 45 log OK lines) reconcile
 *      ONLY with the fix, and the double-count edge (a section
 *      with both a passing journal row and a failing log)
 *      correctly fails; failedSectionSlug; the recently-failed
 *      record parse/merge/write; orderPhase1 and
 *      recentFailuresWithinWindow (the 7-day boundary);
 *      buildMergeReport names the stop in the suite-failure note.
 *   F. Registration: the inventory carries the two-phase entry
 *      (tier 1, area merge, the test file, a non-negative
 *      estimate); run.sh carries the matching section definition;
 *      section-reads.json carries the two-phase entry and its
 *      unresolved bucket is empty.
 *
 * Hermetic: everything runs in TWOPHASE_WORKDIR (or a mkdtemp);
 * no run.sh tier-1 is invoked (the only run.sh calls are the §D
 * probes, which refuse before driving a chunk), nothing is
 * submitted, and the checked-in map is never overwritten.
 *
 *   DQUICKTS=$HOME/workspace/dquickts-build-minimal
 *   bun tests/test-two-phase-tier1.ts
 *   Exit 0 on PASS, 1 on any mismatch.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { spawnSync } from "node:child_process";
import {
  tier1RunScript,
  parseTier1PhaseReport,
  reconcileTier1Summary,
  failedSectionSlug,
  parseRecentFailuresRecord,
  mergeRecentFailuresRecord,
  writeRecentFailuresRecordScript,
  buildMergeReport,
  type ResumeJournalResult,
  type SuiteResult,
} from "../workflows/library/merge";
import { parseTierSummaryLine } from "../workflows/library/verify-fix";
import { orderPhase1, recentFailuresWithinWindow, RECENT_FAILURES_WINDOW_DAYS } from "../scripts/phase1-sections";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const COPY_ROOT = path.resolve(ROOT, "..", "..");
const WORKDIR = process.env.TWOPHASE_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "two-phase-"));
fs.mkdirSync(WORKDIR, { recursive: true });
if (!process.env.TMPDIR) process.env.TMPDIR = path.join(WORKDIR, "tmp");
fs.mkdirSync(process.env.TMPDIR, { recursive: true });

const BUN = "/opt/hatch-image/bin/bun";
const RUN_SH = path.join(ROOT, "run.sh");
const PHASE1_SCRIPT = path.join(ROOT, "scripts", "phase1-sections.ts");
const SPLIT_SCRIPT = path.join(ROOT, "scripts", "split-tier1-chunks.ts");
const COMBINE_SCRIPT = path.join(ROOT, "scripts", "combine-tier1.ts");
const INVENTORY_SCRIPT = path.join(ROOT, "scripts", "suite-inventory.ts");
const INVENTORY = path.join(ROOT, "suite-inventory.json");
const MAP = path.join(ROOT, "section-reads.json");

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
function writeJson(p: string, v: unknown): void {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(v, null, 2) + "\n");
}
function write(p: string, s: string): void {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, s);
}
// The spawns below are written out inline (not hidden behind a
// helper that takes the script as a parameter): the reads scanner
// resolves a script const only when it appears in the spawn call
// itself, so a helper would make the spawned script invisible to
// the map.

async function main(): Promise<number> {
  const inventory = JSON.parse(fs.readFileSync(INVENTORY, "utf8")) as {
    sections: { slug: string; tier: number; area: string; file?: string; estSeconds?: number }[];
  };
  const tier1Order = inventory.sections.filter((s) => s.tier === 1).map((s) => s.slug);
  const tier1 = new Set(tier1Order);

  // ------------------------------------------------------------ §A computation
  console.log("\n=== A. the Phase 1 computation ===");
  const now = Date.now();
  const dayMs = 24 * 60 * 60 * 1000;
  const batch = {
    batch: "two-phase-drill",
    tree: COPY_ROOT,
    items: [
      { key: "item-1", files: ["apps/agentts/workflows/library/merge.ts", "apps/agentts/workflows/library/dispatch.ts"] },
      { key: "item-2", files: ["apps/agentts/workflows/library/merge.ts", "apps/agentts/workflows/library/verify-fix.ts"] },
    ],
  };
  const batchPath = path.join(WORKDIR, "batch.json");
  writeJson(batchPath, batch);
  const recentPath = path.join(WORKDIR, "recent-failures.json");
  writeJson(recentPath, {
    version: 1,
    updatedAt: new Date(now - dayMs).toISOString(),
    runId: "FIXTURE",
    failures: {
      bra88: { failedAt: new Date(now - dayMs).toISOString(), runId: "FIXTURE" },
      bra176: { failedAt: new Date(now - dayMs).toISOString(), runId: "FIXTURE" },
      mock: { failedAt: new Date(now - 8 * dayMs).toISOString(), runId: "FIXTURE" },
      bra112: { failedAt: "not-a-date", runId: "FIXTURE" },
      "not-a-section": { failedAt: new Date(now - dayMs).toISOString(), runId: "FIXTURE" },
    },
  });
  const computedR = spawnSync(BUN, [PHASE1_SCRIPT, "--batch", batchPath, "--tree", COPY_ROOT, "--recent-failures", recentPath], {
    encoding: "utf8",
    cwd: ROOT,
    env: { ...process.env },
    maxBuffer: 64 * 1024 * 1024,
  });
  const computed = { rc: computedR.status ?? 1, out: computedR.stdout ?? "", err: computedR.stderr ?? "" };
  check(computed.rc === 0, `A COMPUTE OK: phase1-sections.ts exits 0 (got ${computed.rc}: ${(computed.out + computed.err).slice(0, 300)})`);
  let phase1Out: { phase1: string[]; changeSelected: string[]; overlapReaders: string[]; recentFailed: string[] } | null = null;
  try {
    phase1Out = JSON.parse(computed.out) as typeof phase1Out;
  } catch {
    fail(`A COMPUTE FAIL: phase1-sections.ts stdout is not JSON: ${computed.out.slice(0, 200)}`);
  }
  if (phase1Out !== null) {
    // The change-selected set, from the source itself (an
    // independent call of the inventory script, not of the script
    // under test — the script's job is to combine the sources).
    const planned = [...new Set(batch.items.flatMap((it) => it.files))];
    const csR = spawnSync(BUN, [INVENTORY_SCRIPT, "sections", "--change-files", planned.join(",")], {
      encoding: "utf8",
      cwd: ROOT,
      env: { ...process.env },
      maxBuffer: 64 * 1024 * 1024,
    });
    const csSlugs = (JSON.parse(csR.stdout ?? "[]") as { slug: string }[]).map((s) => s.slug);
    check(
      JSON.stringify(phase1Out.changeSelected) === JSON.stringify(csSlugs),
      `A UNION OK: changeSelected matches the inventory script's selection (${phase1Out.changeSelected.length} slugs)`,
    );
    check(
      JSON.stringify(phase1Out.overlapReaders) === JSON.stringify(["layering"]),
      `A UNION OK: overlap readers are exactly [layering] (got ${JSON.stringify(phase1Out.overlapReaders)})`,
    );
    check(
      JSON.stringify(phase1Out.recentFailed) === JSON.stringify(["bra88", "bra176"]),
      `A WINDOW OK: recentFailed is exactly [bra88, bra176] — the 8-day-old mock, the unparsable bra112, and the non-tier-1 slug are all dropped (got ${JSON.stringify(phase1Out.recentFailed)})`,
    );
    // The expected order, computed from the spec (preflight first,
    // then the union in inventory order) — an independent
    // implementation of the ordering rule.
    const union = new Set([...csSlugs, "layering", "bra88", "bra176"]);
    const expected = ["preflight", ...tier1Order.filter((s) => s !== "preflight" && union.has(s))];
    check(
      JSON.stringify(phase1Out.phase1) === JSON.stringify(expected),
      `A ORDER OK: phase1 is preflight-first then inventory order (${phase1Out.phase1.length} slugs: ${phase1Out.phase1.slice(0, 4).join(",")}…)`,
    );
    check(phase1Out.phase1[0] === "preflight", `A FIRST OK: phase1[0] is preflight (got ${phase1Out.phase1[0]})`);
    check(new Set(phase1Out.phase1).size === phase1Out.phase1.length, `A DEDUP OK: phase1 has no duplicates (${phase1Out.phase1.length} slugs)`);
    check(phase1Out.phase1.every((s) => tier1.has(s)), `A TIER OK: every phase1 slug is tier-1`);
    check(phase1Out.phase1.includes("bra88"), `A THIRD-SOURCE OK: bra88 (recent-failures only) is in phase1`);
    check(!phase1Out.phase1.includes("mock"), `A WINDOW OK: the 8-day-old mock is not in phase1`);
    check(!phase1Out.phase1.includes("bra112"), `A WINDOW OK: the unparsable bra112 is not in phase1`);
    check(!phase1Out.phase1.includes("not-a-section"), `A WINDOW OK: the non-tier-1 slug is not in phase1`);
    check(
      phase1Out.phase1.filter((s) => s === "bra176").length === 1,
      `A DEDUP OK: bra176 (change-selected AND recently-failed) appears once`,
    );
  }

  // ------------------------------------------------------------ §B the split + the stop gate
  console.log("\n=== B. the phase-aware split and the stop gate ===");
  const splitDir = path.join(WORKDIR, "split");
  fs.mkdirSync(splitDir, { recursive: true });
  const fixtureSections = [
    { slug: "preflight", label: "preflight" },
    ...Array.from({ length: 39 }, (_, i) => ({ slug: `s${String(i + 1).padStart(2, "0")}`, label: `s${i + 1}` })),
  ];
  const splitEnv = { ...process.env, WF_BASE: splitDir, CHUNK_SIZE: "8", PHASE1: "preflight,s05,s10" };
  const split = spawnSync(BUN, [SPLIT_SCRIPT], {
    encoding: "utf8",
    cwd: ROOT,
    input: JSON.stringify(fixtureSections),
    env: splitEnv,
    maxBuffer: 64 * 1024 * 1024,
  });
  check(split.status === 0, `B SPLIT OK: split exits 0 (got ${split.status}: ${(split.stdout + split.stderr).slice(0, 200)})`);
  check(
    split.stdout.trim() === "6 40 1",
    `B SPLIT OK: split prints "6 40 1" (6 chunks, 40 sections, 1 Phase 1 chunk — got ${JSON.stringify(split.stdout.trim())})`,
  );
  const chunk0 = JSON.parse(fs.readFileSync(path.join(splitDir, "sections-0.json"), "utf8")) as { slug: string }[];
  check(
    JSON.stringify(chunk0.map((s) => s.slug)) === JSON.stringify(["preflight", "s05", "s10"]),
    `B SPLIT OK: chunk 0 is exactly the Phase 1 set, preflight first (got ${JSON.stringify(chunk0.map((s) => s.slug))})`,
  );
  const chunk1 = JSON.parse(fs.readFileSync(path.join(splitDir, "sections-1.json"), "utf8")) as { slug: string }[];
  check(
    chunk1.length === 8 && chunk1[0]?.slug === "s01",
    `B SPLIT OK: chunk 1 starts Phase 2 at s01 — no chunk straddles the boundary (got ${JSON.stringify(chunk1.map((s) => s.slug))})`,
  );
  const pin = JSON.parse(fs.readFileSync(path.join(splitDir, "phase1.json"), "utf8")) as string[];
  check(
    JSON.stringify(pin) === JSON.stringify(["preflight", "s05", "s10"]),
    `B PIN OK: phase1.json pins the ordered Phase 1 list (got ${JSON.stringify(pin)})`,
  );
  // The pin refuses a changed Phase 1 list for the same resume dir.
  const repin = spawnSync(BUN, [SPLIT_SCRIPT], {
    encoding: "utf8",
    cwd: ROOT,
    input: JSON.stringify(fixtureSections),
    env: { ...splitEnv, PHASE1: "preflight,s05" },
    maxBuffer: 64 * 1024 * 1024,
  });
  check(
    repin.status === 1 && (repin.stderr ?? "").includes("refusing to resume"),
    `B PIN OK: a changed Phase 1 list refuses with "refusing to resume" (rc ${repin.status}, stderr ${(repin.stderr ?? "").slice(0, 120)})`,
  );
  // Validation: a bogus slug, and a Phase 1 without preflight.
  const bogus = spawnSync(BUN, [SPLIT_SCRIPT], {
    encoding: "utf8",
    cwd: ROOT,
    input: JSON.stringify(fixtureSections),
    env: { ...splitEnv, PHASE1: "preflight,bogus" },
    maxBuffer: 64 * 1024 * 1024,
  });
  check(
    bogus.status === 1 && (bogus.stderr ?? "").includes("bogus"),
    `B VALIDATE OK: a bogus --phase1 slug refuses naming it (rc ${bogus.status}, stderr ${(bogus.stderr ?? "").slice(0, 120)})`,
  );
  const noPreflight = spawnSync(BUN, [SPLIT_SCRIPT], {
    encoding: "utf8",
    cwd: ROOT,
    input: JSON.stringify(fixtureSections),
    env: { ...splitEnv, PHASE1: "s05" },
    maxBuffer: 64 * 1024 * 1024,
  });
  check(
    noPreflight.status === 1 && (noPreflight.stderr ?? "").includes("preflight"),
    `B VALIDATE OK: a Phase 1 without preflight refuses naming it (rc ${noPreflight.status})`,
  );

  // The combiner: a stopped run reads only the driven chunks.
  const stoppedBase = path.join(WORKDIR, "combine-stopped", "workflow", "tier1");
  writeJson(path.join(stoppedBase, "chunk-0", "report.json"), {
    tier: 1, chunkIndex: 0, chunkCount: 3, sections: [], ran: 32, passed: 32, failed: 0, totalOk: 1000, flaky: [], failedSlugs: [], elapsedMs: 60000,
  });
  writeJson(path.join(stoppedBase, "chunk-1", "report.json"), {
    tier: 1, chunkIndex: 1, chunkCount: 3, sections: [], ran: 32, passed: 31, failed: 1, totalOk: 900, flaky: [], failedSlugs: ["bra176"], elapsedMs: 60000,
  });
  // No chunk-2 report: Phase 2 never ran, and the combiner must
  // not read past the driven chunks (it would crash if it did).
  const stoppedEnv = {
    ...process.env,
    WF_BASE: stoppedBase,
    TIER: "1",
    CHUNK_COUNT: "3",
    DRIVEN_CHUNKS: "2",
    PHASE1_CHUNKS: "2",
    STOPPED: "1",
    RAN_THIS_TIME: "64",
    REUSED_SECTIONS: "0",
    SKIPPED_TIER: "0",
    RUN_START_S: String(Math.floor(Date.now() / 1000) - 120),
    RESUME_DIR: path.join(WORKDIR, "resume-stopped"),
  };
  const stopped = spawnSync(BUN, [COMBINE_SCRIPT], { encoding: "utf8", cwd: ROOT, env: stoppedEnv, maxBuffer: 64 * 1024 * 1024 });
  check(stopped.status === 1, `B STOP OK: the combiner exits 1 on a stopped run (got ${stopped.status})`);
  check(
    (stopped.stdout ?? "").includes("STOPPED tier 1 (quick) Phase 1 — 64 sections ran, 1900 OK") && (stopped.stdout ?? "").includes("Phase 2 not started"),
    `B STOP OK: the STOPPED line names the Phase 1 counts and that Phase 2 did not start (got ${JSON.stringify((stopped.stdout ?? "").split("\n").slice(0, 3))})`,
  );
  const stoppedReport = JSON.parse(fs.readFileSync(path.join(stoppedBase, "report-tier1.json"), "utf8")) as Record<string, unknown>;
  check(stoppedReport.phase === "stopped-phase1", `B STOP OK: report phase is stopped-phase1 (got ${JSON.stringify(stoppedReport.phase)})`);
  check(
    JSON.stringify(stoppedReport.phase1) === JSON.stringify({ ran: 64, passed: 63, failed: 1, failedSlugs: ["bra176"] }),
    `B STOP OK: report phase1 is {ran 64, passed 63, failed 1, failedSlugs [bra176]} (got ${JSON.stringify(stoppedReport.phase1)})`,
  );
  check(
    JSON.stringify(stoppedReport.phase2) === JSON.stringify({ ran: 0, passed: 0, failed: 0, status: "not-started" }),
    `B STOP OK: report phase2 is empty with status not-started (got ${JSON.stringify(stoppedReport.phase2)})`,
  );
  check(
    JSON.stringify(stoppedReport.failedSlugs) === JSON.stringify(["bra176"]),
    `B STOP OK: report failedSlugs is [bra176] (got ${JSON.stringify(stoppedReport.failedSlugs)})`,
  );

  // A complete run with a Phase 2-only failure runs to completion.
  const completeBase = path.join(WORKDIR, "combine-complete", "workflow", "tier1");
  writeJson(path.join(completeBase, "chunk-0", "report.json"), {
    tier: 1, chunkIndex: 0, chunkCount: 3, sections: [], ran: 32, passed: 32, failed: 0, totalOk: 1000, flaky: [], failedSlugs: [], elapsedMs: 60000,
  });
  writeJson(path.join(completeBase, "chunk-1", "report.json"), {
    tier: 1, chunkIndex: 1, chunkCount: 3, sections: [], ran: 32, passed: 32, failed: 0, totalOk: 900, flaky: [], failedSlugs: [], elapsedMs: 60000,
  });
  writeJson(path.join(completeBase, "chunk-2", "report.json"), {
    tier: 1, chunkIndex: 2, chunkCount: 3, sections: [], ran: 17, passed: 16, failed: 1, totalOk: 500, flaky: [], failedSlugs: ["bra88"], elapsedMs: 60000,
  });
  const completeEnv = {
    ...process.env,
    WF_BASE: completeBase,
    TIER: "1",
    CHUNK_COUNT: "3",
    DRIVEN_CHUNKS: "3",
    PHASE1_CHUNKS: "2",
    STOPPED: "0",
    RAN_THIS_TIME: "81",
    REUSED_SECTIONS: "0",
    SKIPPED_TIER: "0",
    RUN_START_S: String(Math.floor(Date.now() / 1000) - 120),
    RESUME_DIR: path.join(WORKDIR, "resume-complete"),
  };
  const complete = spawnSync(BUN, [COMBINE_SCRIPT], { encoding: "utf8", cwd: ROOT, env: completeEnv, maxBuffer: 64 * 1024 * 1024 });
  check(complete.status === 1, `B COMPLETE OK: the combiner exits 1 on a complete run with a Phase 2 failure (got ${complete.status})`);
  check(
    (complete.stdout ?? "").includes("PASS tier 1 (quick) — 81 sections ran, 2400 OK"),
    `B COMPLETE OK: the PASS line names the full-run counts (got ${JSON.stringify((complete.stdout ?? "").split("\n").slice(0, 3))})`,
  );
  const completeReport = JSON.parse(fs.readFileSync(path.join(completeBase, "report-tier1.json"), "utf8")) as Record<string, unknown>;
  check(completeReport.phase === "complete", `B COMPLETE OK: report phase is complete (got ${JSON.stringify(completeReport.phase)})`);
  check(
    (completeReport.phase2 as { status?: string })?.status === "complete",
    `B COMPLETE OK: report phase2.status is complete (got ${JSON.stringify(completeReport.phase2)})`,
  );
  check(
    JSON.stringify(completeReport.failedSlugs) === JSON.stringify(["bra88"]),
    `B COMPLETE OK: report failedSlugs is [bra88] (got ${JSON.stringify(completeReport.failedSlugs)})`,
  );

  // A complete passing run exits 0.
  const passBase = path.join(WORKDIR, "combine-pass", "workflow", "tier1");
  for (let i = 0; i < 3; i++) {
    writeJson(path.join(passBase, `chunk-${i}`, "report.json"), {
      tier: 1, chunkIndex: i, chunkCount: 3, sections: [], ran: 27, passed: 27, failed: 0, totalOk: 800, flaky: [], failedSlugs: [], elapsedMs: 60000,
    });
  }
  const passEnv = { ...completeEnv, WF_BASE: passBase, RESUME_DIR: path.join(WORKDIR, "resume-pass") };
  const pass = spawnSync(BUN, [COMBINE_SCRIPT], { encoding: "utf8", cwd: ROOT, env: passEnv, maxBuffer: 64 * 1024 * 1024 });
  check(pass.status === 0, `B PASS OK: the combiner exits 0 on a complete passing run (got ${pass.status})`);
  const passReport = JSON.parse(fs.readFileSync(path.join(passBase, "report-tier1.json"), "utf8")) as Record<string, unknown>;
  check(
    passReport.phase === "complete" && (passReport.phase2 as { status?: string })?.status === "complete" && (passReport.phase2 as { ran?: number })?.ran === 27,
    `B PASS OK: the passing report is phase complete with a completed Phase 2 (got phase ${JSON.stringify(passReport.phase)}, phase2 ${JSON.stringify(passReport.phase2)})`,
  );

  // ------------------------------------------------------------ §C the phase-field shape
  console.log("\n=== C. the phase-field shape ===");
  const stoppedKeys = Object.keys(stoppedReport).sort();
  check(
    JSON.stringify(stoppedKeys) === JSON.stringify(["failed", "failedSlugs", "flaky", "passed", "phase", "phase1", "phase2", "ran", "resumed", "tier", "totalOk"]),
    `C SHAPE OK: report-tier1.json carries exactly the settled keys (got ${JSON.stringify(stoppedKeys)})`,
  );
  check(
    JSON.stringify(Object.keys(stoppedReport.phase1 as Record<string, unknown>).sort()) === JSON.stringify(["failed", "failedSlugs", "passed", "ran"]),
    `C SHAPE OK: phase1 carries exactly {ran, passed, failed, failedSlugs} (got ${JSON.stringify(Object.keys(stoppedReport.phase1 as Record<string, unknown>).sort())})`,
  );
  check(
    JSON.stringify(Object.keys(stoppedReport.phase2 as Record<string, unknown>).sort()) === JSON.stringify(["failed", "passed", "ran", "status"]),
    `C SHAPE OK: phase2 carries exactly {ran, passed, failed, status} (got ${JSON.stringify(Object.keys(stoppedReport.phase2 as Record<string, unknown>).sort())})`,
  );

  // ------------------------------------------------------------ §D validation probes
  console.log("\n=== D. validation probes ===");
  const dquickts = process.env.DQUICKTS ?? path.join(os.homedir(), "workspace", "dquickts-build-minimal");
  const probeEnv = { ...process.env, DQUICKTS: dquickts, TMPDIR: path.join(WORKDIR, "tmp") };
  const probe1Dir = path.join(WORKDIR, "probe1-resume");
  const probe1 = spawnSync("bash", [RUN_SH, "--phase1", "bogus-slug", "--resume-dir", probe1Dir], {
    encoding: "utf8",
    cwd: ROOT,
    env: probeEnv,
    maxBuffer: 64 * 1024 * 1024,
  });
  check(
    probe1.status === 1 && (probe1.stderr ?? "").includes("bogus-slug") && (probe1.stderr ?? "").includes("not a tier-1 section"),
    `D PROBE OK: --phase1 bogus-slug refuses naming it (rc ${probe1.status}, stderr ${(probe1.stderr ?? "").slice(0, 160)})`,
  );
  check(
    !fs.existsSync(path.join(probe1Dir, "workflow", "tier1", "chunk-0")),
    `D PROBE OK: the bogus-slug refusal drove no chunk (no chunk-0 dir under the probe resume dir)`,
  );
  const probe2 = spawnSync("bash", [RUN_SH, "--phase1", "preflight", "--only", "bra88", "--resume-dir", path.join(WORKDIR, "probe2-resume")], {
    encoding: "utf8",
    cwd: ROOT,
    env: probeEnv,
    maxBuffer: 64 * 1024 * 1024,
  });
  check(
    probe2.status === 2 && (probe2.stderr ?? "").includes("--phase1 cannot be combined with --only"),
    `D PROBE OK: --phase1 + --only refuses with exit 2 (rc ${probe2.status})`,
  );
  const probe3 = spawnSync("bash", [RUN_SH, "--phase1", "preflight", "--tier", "2", "--resume-dir", path.join(WORKDIR, "probe3-resume")], {
    encoding: "utf8",
    cwd: ROOT,
    env: probeEnv,
    maxBuffer: 64 * 1024 * 1024,
  });
  check(
    probe3.status === 2 && (probe3.stderr ?? "").includes("--phase1 is only valid with --tier 1"),
    `D PROBE OK: --phase1 + --tier 2 refuses with exit 2 (rc ${probe3.status})`,
  );

  // ------------------------------------------------------------ §E unit tests
  console.log("\n=== E. unit tests on the real functions ===");
  // tier1RunScript: the --phase1 plumbing.
  const runScript = tier1RunScript({
    dquickts: "/d",
    tmpdir: "/t",
    runSh: "/r/run.sh",
    resumeDir: "/res",
    outPath: "/w/tier1.out",
    phase1: "preflight,bra176",
  });
  check(runScript.includes("--phase1 'preflight,bra176'"), `E RUNSCRIPT OK: tier1RunScript passes --phase1 'preflight,bra176'`);
  check(runScript.includes("^(PASS|STOPPED) tier"), `E RUNSCRIPT OK: tier1RunScript greps for PASS or STOPPED`);
  check(!runScript.includes("--change-files"), `E RUNSCRIPT OK: a phased run passes no --change-files`);
  const runScriptPlain = tier1RunScript({ dquickts: "/d", tmpdir: "/t", runSh: "/r/run.sh", resumeDir: "/res", outPath: "/w/tier1.out" });
  check(!runScriptPlain.includes("--phase1"), `E RUNSCRIPT OK: a plain run passes no --phase1`);
  check(runScriptPlain.includes("^(PASS|STOPPED) tier"), `E RUNSCRIPT OK: a plain run uses the same extended grep (it still matches a PASS line)`);

  // parseTierSummaryLine: the STOPPED line parses; the PASS lines still do.
  const stoppedLine = "STOPPED tier 1 (quick) Phase 1 — 20 sections ran, 1234 OK, 900s; skipped 0 via resume; Phase 2 not started";
  const parsedStopped = parseTierSummaryLine(stoppedLine);
  check(
    parsedStopped !== null && parsedStopped.sectionsRan === 20 && parsedStopped.ok === 1234 && parsedStopped.wallSeconds === 900 && parsedStopped.skippedViaResume === 0,
    `E PARSE OK: the STOPPED line parses to 20/1234/900/0 (got ${JSON.stringify(parsedStopped)})`,
  );
  const liveLine = parseTierSummaryLine("PASS tier 1 (quick) — 36 sections ran, 1268 OK, 665s; skipped 0 via resume, 35 by tier/selection");
  check(liveLine !== null && liveLine.sectionsRan === 36 && liveLine.ok === 1268, `E PARSE OK: the live PASS line still parses (got ${JSON.stringify(liveLine)})`);
  const cfLine = parseTierSummaryLine("PASS tier 1 (quick) --change-files apps/agentts/run.sh — 73 sections ran, 5477 OK, 4290s; skipped 0 via resume, 35 by tier/selection");
  check(cfLine !== null && cfLine.sectionsRan === 73 && cfLine.ok === 5477, `E PARSE OK: the --change-files PASS line still parses (got ${JSON.stringify(cfLine)})`);
  check(parseTierSummaryLine("no PASS here") === null, `E PARSE OK: a missing summary line still parses to null`);

  // parseTier1PhaseReport.
  check(
    JSON.stringify(parseTier1PhaseReport(JSON.stringify({ tier: 1, ran: 20, passed: 19, failed: 1, totalOk: 1234, flaky: [], failedSlugs: ["bra176"], phase: "stopped-phase1", phase1: { ran: 20, passed: 19, failed: 1, failedSlugs: ["bra176"] }, phase2: { ran: 0, passed: 0, failed: 0, status: "not-started" } }))) ===
      JSON.stringify({ phase: "stopped-phase1", phase2Status: "not-started" }),
    `E PHASE OK: a stopped report parses to {stopped-phase1, not-started}`,
  );
  check(
    JSON.stringify(parseTier1PhaseReport(JSON.stringify({ phase: "complete", phase2: { status: "complete" } }))) ===
      JSON.stringify({ phase: "complete", phase2Status: "complete" }),
    `E PHASE OK: a complete report parses to {complete, complete}`,
  );
  check(parseTier1PhaseReport("") === null, `E PHASE OK: a missing report parses to null`);
  check(parseTier1PhaseReport("not json") === null, `E PHASE OK: an unparsable report parses to null`);
  check(parseTier1PhaseReport(JSON.stringify({ phase: "complete" })) === null, `E PHASE OK: a report without phase2.status parses to null`);
  check(parseTier1PhaseReport(JSON.stringify({ phase: "weird", phase2: { status: "complete" } })) === null, `E PHASE OK: a report with an unknown phase parses to null`);

  // reconcileTier1Summary with the failed accounting: the batch-41
  // first-run numbers, read from ~/tmp/batch-41-merge/report.json
  // (verdict failed, 81 sections, summary ok 6370, aggregation
  // totalOk 6415, the failed preflight's log ok 45, the journal's
  // 80 passing rows). With the fix they reconcile; without it
  // they do not — the fix is what flips the verdict.
  const validJournal80: ResumeJournalResult = { status: "valid", resumed: 80, rows: 80, reason: null };
  const batch41 = reconcileTier1Summary({
    effectiveSummary: { sectionsRan: 81, skippedViaResume: 0, ok: 6370 },
    aggSectionsRan: 81,
    aggTotalOk: 6415,
    journalAfter: validJournal80,
    resumedPre: 0,
    failed: { count: 1, ok: 45 },
  });
  check(batch41.summaryMatchesIndependent === true, `E RECONCILE OK: the batch-41 first run reconciles WITH the failed accounting (summary 6370 + failed 45 = 6415; journal 80 + 1 = 81)`);
  const batch41NoFix = reconcileTier1Summary({
    effectiveSummary: { sectionsRan: 81, skippedViaResume: 0, ok: 6370 },
    aggSectionsRan: 81,
    aggTotalOk: 6415,
    journalAfter: validJournal80,
    resumedPre: 0,
  });
  check(batch41NoFix.summaryMatchesIndependent === false, `E RECONCILE OK: the same run does NOT reconcile without the failed accounting (6370 != 6415 — the old behaviour)`);
  // A passing run is unchanged by the fix.
  const passing = reconcileTier1Summary({
    effectiveSummary: { sectionsRan: 81, skippedViaResume: 0, ok: 6414 },
    aggSectionsRan: 81,
    aggTotalOk: 6414,
    journalAfter: { status: "valid", resumed: 81, rows: 81, reason: null },
    resumedPre: 0,
  });
  check(passing.summaryMatchesIndependent === true, `E RECONCILE OK: a passing run still reconciles with no failed accounting`);
  // The double-count edge: a section with BOTH a passing journal
  // row and a failing log (passed in one drive, failed in a later
  // drive of the same chunk) is double-counted by the fix and
  // correctly fails the summary check — a genuine evidence conflict.
  const doubleCounted = reconcileTier1Summary({
    effectiveSummary: { sectionsRan: 10, skippedViaResume: 0, ok: 100 },
    aggSectionsRan: 10,
    aggTotalOk: 105,
    journalAfter: { status: "valid", resumed: 10, rows: 10, reason: null },
    resumedPre: 0,
    failed: { count: 1, ok: 5 },
  });
  check(doubleCounted.summaryMatchesIndependent === false, `E RECONCILE OK: the double-count edge (journal 10 + failed 1 = 11 != 10) correctly fails`);

  // failedSectionSlug.
  check(failedSectionSlug("bra176 (fresh run)") === "bra176", `E SLUG OK: "bra176 (fresh run)" -> bra176`);
  check(failedSectionSlug("preflight (resumed run)") === "preflight", `E SLUG OK: "preflight (resumed run)" -> preflight`);
  check(failedSectionSlug("bra176") === "bra176", `E SLUG OK: a bare slug is unchanged`);

  // The recently-failed record: parse, merge, write script.
  check(parseRecentFailuresRecord("") === null, `E RECENT OK: an empty record parses to null`);
  check(parseRecentFailuresRecord("not json") === null, `E RECENT OK: an unparsable record parses to null`);
  const parsedRecent = parseRecentFailuresRecord(JSON.stringify({ version: 1, updatedAt: "2026-11-27T00:00:00Z", runId: "R1", failures: { bra88: { failedAt: "2026-11-26T00:00:00Z", runId: "R1" } } }));
  check(parsedRecent !== null && parsedRecent.failures.bra88?.failedAt === "2026-11-26T00:00:00Z", `E RECENT OK: a valid record parses`);
  const mergedFresh = mergeRecentFailuresRecord(null, ["bra176"], "R2", "2026-11-27T01:00:00Z");
  check(
    mergedFresh.failures.bra176?.failedAt === "2026-11-27T01:00:00Z" && mergedFresh.failures.bra176?.runId === "R2" && mergedFresh.runId === "R2",
    `E RECENT OK: merging into a null record starts fresh with the failed slug`,
  );
  const mergedKept = mergeRecentFailuresRecord(parsedRecent, ["bra176"], "R2", "2026-11-27T01:00:00Z");
  check(
    mergedKept.failures.bra88?.failedAt === "2026-11-26T00:00:00Z" && mergedKept.failures.bra176?.failedAt === "2026-11-27T01:00:00Z",
    `E RECENT OK: merging keeps the old entry and adds the new one`,
  );
  const writeScript = writeRecentFailuresRecordScript({ recordPath: "/live/bench/recent-failures.json", recordJson: "{\"version\":1}" });
  check(writeScript.includes('TMP="$RECORD.tmp.$$"') && writeScript.includes('mv "$TMP" "$RECORD"') && writeScript.includes("echo updated"), `E RECENT OK: the write script is temp+rename and prints "updated"`);

  // orderPhase1 and recentFailuresWithinWindow (the 7-day boundary).
  check(RECENT_FAILURES_WINDOW_DAYS === 7, `E WINDOW OK: the window constant is 7 days (got ${RECENT_FAILURES_WINDOW_DAYS})`);
  check(
    JSON.stringify(orderPhase1(["preflight", "a", "b", "c"], new Set(["b", "preflight", "c"]))) === JSON.stringify(["preflight", "b", "c"]),
    `E ORDER OK: orderPhase1 puts preflight first, then inventory order`,
  );
  const windowed = recentFailuresWithinWindow(
    {
      version: 1,
      updatedAt: "",
      runId: "F",
      failures: {
        fresh: { failedAt: new Date(now - dayMs).toISOString(), runId: "F" },
        stale: { failedAt: new Date(now - 8 * dayMs).toISOString(), runId: "F" },
        edge: { failedAt: new Date(now - 7 * dayMs + 60 * 1000).toISOString(), runId: "F" },
        bad: { failedAt: "not-a-date", runId: "F" },
        nontier: { failedAt: new Date(now - dayMs).toISOString(), runId: "F" },
      },
    },
    new Set(["fresh", "stale", "edge", "bad"]),
    now,
  );
  check(
    JSON.stringify(windowed) === JSON.stringify(["fresh", "edge"]),
    `E WINDOW OK: 1-day-old included, 7-days-minus-a-minute included, 8-day-old excluded, unparsable excluded, non-tier-1 dropped (got ${JSON.stringify(windowed)})`,
  );

  // buildMergeReport names the stop in the suite-failure note.
  const stoppedSuite: SuiteResult = {
    mode: "full",
    tier: 1,
    sectionsRan: 20,
    totalOk: 1234,
    passLines: 19,
    sections: [],
    allPassed: false,
    failedSlugs: ["bra176"],
    skippedViaResume: 0,
    summaryLine: stoppedLine,
    summaryMatchesIndependent: true,
    phase: "stopped-phase1",
    phase2Status: "not-started",
    elapsedMs: 1,
  };
  const stoppedReportBuilt = buildMergeReport({
    mergeId: "TWO-PHASE-LEG",
    verdict: "failed",
    dryRun: false,
    tier1InFlight: false,
    applied: ["a.ts"],
    deleted: [],
    planned: ["a.ts"],
    alreadyApplied: [],
    liveOnlyPreserved: [],
    conflicts: [],
    baselinesRefused: [],
    confinement: { confined: true, extras: [], missing: [] },
    typecheck: { ran: true, exitCode: 0, passed: true, stderrHead: "" },
    suite: stoppedSuite,
    baseline: { compared: false, baselineLabel: "", baselineSections: 0, baselineOk: 0, deltaSections: 0, deltaOk: 0, expectedSections: 0, expectedOk: 0, explained: true, explanation: "not compared" },
    manifestCopiedAt: "2026-11-27T01:23:44.962669+00:00",
    resumedSections: 0,
    resumeFallback: null,
    failedSectionLabels: ["bra176 (fresh run)"],
  });
  check(
    stoppedReportBuilt.notes.some((n) => n.includes("stopped in Phase 1") && n.includes("failed sections: bra176 (fresh run)")),
    `E NOTE OK: the suite-failure note names the stop and the failed section (got ${JSON.stringify(stoppedReportBuilt.notes)})`,
  );
  const completeSuite: SuiteResult = { ...stoppedSuite, allPassed: true, phase: "complete", phase2Status: "complete" };
  const completeReportBuilt = buildMergeReport({
    mergeId: "TWO-PHASE-LEG",
    verdict: "merged",
    dryRun: false,
    tier1InFlight: false,
    applied: ["a.ts"],
    deleted: [],
    planned: ["a.ts"],
    alreadyApplied: [],
    liveOnlyPreserved: [],
    conflicts: [],
    baselinesRefused: [],
    confinement: { confined: true, extras: [], missing: [] },
    typecheck: { ran: true, exitCode: 0, passed: true, stderrHead: "" },
    suite: completeSuite,
    baseline: { compared: false, baselineLabel: "", baselineSections: 0, baselineOk: 0, deltaSections: 0, deltaOk: 0, expectedSections: 0, expectedOk: 0, explained: true, explanation: "not compared" },
    manifestCopiedAt: "2026-11-27T01:23:44.962669+00:00",
    resumedSections: 0,
    resumeFallback: null,
    failedSectionLabels: [],
  });
  check(
    !completeReportBuilt.notes.some((n) => n.includes("stopped in Phase 1")),
    `E NOTE OK: a complete run's report names no stop`,
  );

  // ------------------------------------------------------------ §F registration
  console.log("\n=== F. registration ===");
  const twoPhaseInv = inventory.sections.find((s) => s.slug === "two-phase");
  check(twoPhaseInv !== undefined, `F REG OK: the inventory carries the two-phase entry`);
  check(
    twoPhaseInv !== undefined && twoPhaseInv.tier === 1 && twoPhaseInv.area === "merge" && twoPhaseInv.file === "tests/test-two-phase-tier1.ts" && (twoPhaseInv.estSeconds ?? -1) >= 0,
    `F REG OK: the two-phase entry is tier 1, area merge, file tests/test-two-phase-tier1.ts, estSeconds ${twoPhaseInv?.estSeconds}`,
  );
  const runShText = fs.readFileSync(RUN_SH, "utf8");
  check(runShText.includes('section two-phase 1 "'), `F REG OK: run.sh carries the section two-phase definition`);
  const map = JSON.parse(fs.readFileSync(MAP, "utf8")) as {
    sections: Record<string, string[]>;
    unresolved: Record<string, string[]>;
    scratch: Record<string, string[]>;
  };
  check(map.sections["two-phase"] !== undefined, `F REG OK: section-reads.json carries the two-phase entry`);
  // The exact reads: the test spawns run.sh (§D probes), the
  // split/combine scripts (§B), phase1-sections.ts and the
  // inventory script (§A, inline spawns so the scanner sees the
  // consts); phase1-sections.ts spawns preflight.ts transitively,
  // and preflight.ts reads the tier-1 section-baselines record;
  // the test reads the map and the inventory itself. Imports are
  // excluded by the scanner's design (code dependencies, covered
  // by the area mechanism) — merge.ts and verify-fix.ts are NOT
  // reads, and must not be asserted here.
  const expectedReads = [
    "apps/agentts/bench/tier1-section-baselines.json",
    "apps/agentts/run.sh",
    "apps/agentts/scripts/combine-tier1.ts",
    "apps/agentts/scripts/phase1-sections.ts",
    "apps/agentts/scripts/preflight.ts",
    "apps/agentts/scripts/split-tier1-chunks.ts",
    "apps/agentts/scripts/suite-inventory.ts",
    "apps/agentts/section-reads.json",
    "apps/agentts/suite-inventory.json",
    "apps/agentts/tests/test-two-phase-tier1.ts",
  ];
  check(
    JSON.stringify(map.sections["two-phase"]) === JSON.stringify(expectedReads),
    `F REG OK: the two-phase reads are exactly the 10 expected files (got ${JSON.stringify(map.sections["two-phase"] ?? [])})`,
  );
  check(
    (map.unresolved["two-phase"] ?? []).length === 0,
    `F REG OK: the two-phase unresolved bucket is empty (got ${JSON.stringify(map.unresolved["two-phase"] ?? [])})`,
  );

  console.log(`\n${FAILURES.length === 0 ? "PASS" : "FAIL"}: ${FAILURES.length} failure(s)`);
  return FAILURES.length === 0 ? 0 : 1;
}

process.exit(await main());
