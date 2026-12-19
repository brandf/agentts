#!/usr/bin/env bun
/**
 * combine-tier1 — the tier-1 combiner for run.sh's workflow driver
 * (two-phase tier-1).
 *
 * run.sh drives the chunks (or reuses their reports) and this script
 * reads ONLY the driven chunk reports, writes report-tier<N>.json
 * with the phase fields, prints the summary line, and exits 1 when
 * any section failed.
 *
 * Env: WF_BASE (required), TIER (required), CHUNK_COUNT (total
 * chunks for the run — the number of chunk files), DRIVEN_CHUNKS
 * (how many chunk reports to combine — the chunks actually driven
 * this invocation; a stopped run has no Phase 2 chunk reports, so
 * the combiner must not read past the driven ones),
 * PHASE1_CHUNKS (how many of the driven chunks are Phase 1),
 * STOPPED ("1" when the run stopped in Phase 1, else empty),
 * ONLY (set for a --only run), SELECTION (selection note for the
 * summary), RAN_THIS_TIME, REUSED_SECTIONS, SKIPPED_TIER,
 * RUN_START_S, RESUME_DIR.
 *
 * Report shape (D5): the old fields are unchanged (including
 * `flaky` as the array of slugs that passed only after a retry),
 * and the report gains `phase: "stopped-phase1" | "complete"`,
 * `phase1: {ran, passed, failed, failedSlugs}` and
 * `phase2: {ran, passed, failed, status: "not-started" | "complete"}`.
 * Without --phase1 the whole run is Phase 1 and phase2 is an empty
 * completed phase. Summary line: a complete run prints the same PASS
 * line as before (including the leading blank line and the NOTE);
 * a stopped run prints
 * `STOPPED tier 1 (quick) Phase 1 — X sections ran, Y OK, Zs;
 * skipped W via resume; Phase 2 not started`.
 */
import * as fs from "node:fs";
import * as path from "node:path";

const WF_BASE = process.env.WF_BASE ?? "";
const TIER = Number(process.env.TIER ?? "1");
const CHUNK_COUNT = Number(process.env.CHUNK_COUNT ?? "0");
const DRIVEN_CHUNKS = Number(process.env.DRIVEN_CHUNKS ?? process.env.CHUNK_COUNT ?? "0");
const PHASE1_CHUNKS = Number(process.env.PHASE1_CHUNKS ?? process.env.CHUNK_COUNT ?? "0");
const STOPPED = process.env.STOPPED === "1";
const ONLY = process.env.ONLY ?? "";
const SELECTION = process.env.SELECTION ?? "";
const RAN_THIS_TIME = Number(process.env.RAN_THIS_TIME ?? "0");
const REUSED_SECTIONS = Number(process.env.REUSED_SECTIONS ?? "0");
const SKIPPED_TIER = Number(process.env.SKIPPED_TIER ?? "0");
const RUN_START_S = Number(process.env.RUN_START_S ?? "0");
const RESUME_DIR = process.env.RESUME_DIR ?? "";

if (!WF_BASE) {
  console.error("combine-tier1: WF_BASE is required");
  process.exit(1);
}
if (!Number.isInteger(TIER) || TIER < 1) {
  console.error(`combine-tier1: TIER must be a positive integer (got ${process.env.TIER ?? ""})`);
  process.exit(1);
}
if (!Number.isInteger(CHUNK_COUNT) || CHUNK_COUNT < 0 || !Number.isInteger(DRIVEN_CHUNKS) || DRIVEN_CHUNKS < 0 || DRIVEN_CHUNKS > CHUNK_COUNT) {
  console.error(`combine-tier1: bad chunk counts (CHUNK_COUNT=${process.env.CHUNK_COUNT ?? ""} DRIVEN_CHUNKS=${process.env.DRIVEN_CHUNKS ?? ""})`);
  process.exit(1);
}

const tierName =
  (TIER === 1 ? "tier 1 (quick)" : TIER === 2 ? "tier 2 (broad)" : `tier ${TIER}`) +
  (SELECTION ? " " + SELECTION : ONLY ? " --only " + ONLY : "");
const base = WF_BASE;
// WF_BASE is already the tier dir (<resume>/workflow/tier<N>):
// the chunk reports live at <WF_BASE>/chunk-<i>/report.json and
// the combined report at <WF_BASE>/report-tier<N>.json.

type ChunkReport = {
  ran: number;
  passed: number;
  failed: number;
  totalOk: number;
  flaky: string[];
  failedSlugs: string[];
  /** Sections the chunk skipped by progress-aware dispatch
   * (already green in the resume dir). Absent on reports written
   * before that mechanism — treated as 0. */
  resumed?: number;
};

let ran = 0;
let passed = 0;
let failed = 0;
let totalOk = 0;
// Leaf-level resume skips inside chunks driven THIS invocation.
// A reused chunk's sections are already counted whole in
// REUSED_SECTIONS, so its report's resumed subset must not be
// added again; a driven chunk's report is written during this
// invocation, a reused one predates it — report mtime against
// RUN_START_S is the discriminator run.sh's env already carries.
let resumedDriven = 0;
let flaky: string[] = [];
let failedSlugs: string[] = [];
const phase1 = { ran: 0, passed: 0, failed: 0, failedSlugs: [] as string[] };
const phase2 = { ran: 0, passed: 0, failed: 0, failedSlugs: [] as string[] };
for (let i = 0; i < DRIVEN_CHUNKS; i++) {
  const reportPath = path.join(base, `chunk-${i}/report.json`);
  const r = JSON.parse(fs.readFileSync(reportPath, "utf8")) as ChunkReport;
  const drivenThisTime = fs.statSync(reportPath).mtimeMs >= RUN_START_S * 1000;
  const resumedHere = drivenThisTime && Number.isInteger(r.resumed) && (r.resumed as number) > 0 ? (r.resumed as number) : 0;
  resumedDriven += resumedHere;
  ran += r.ran;
  passed += r.passed;
  failed += r.failed;
  totalOk += r.totalOk;
  flaky = flaky.concat(r.flaky ?? []);
  failedSlugs = failedSlugs.concat(r.failedSlugs);
  const slot = i < PHASE1_CHUNKS ? phase1 : phase2;
  slot.ran += r.ran - resumedHere;
  slot.passed += r.passed;
  slot.failed += r.failed;
  slot.failedSlugs = slot.failedSlugs.concat(r.failedSlugs);
}

const phase = STOPPED ? "stopped-phase1" : "complete";
const phase2Status = STOPPED ? "not-started" : "complete";
// Summary-line accounting: sections skipped inside a driven chunk
// did not run this invocation — they belong in the skipped-via-
// resume count, not the ran count. ran + skipped is unchanged, so
// the merge summary check (sectionsRan + skippedViaResume ==
// markers) still holds exactly.
const ranThisTime = RAN_THIS_TIME - resumedDriven;
const skippedViaResume = REUSED_SECTIONS + resumedDriven;
const summary = {
  tier: TIER,
  ran,
  resumed: skippedViaResume,
  passed,
  failed,
  totalOk,
  flaky,
  failedSlugs,
  phase,
  phase1: { ran: phase1.ran, passed: phase1.passed, failed: phase1.failed, failedSlugs: phase1.failedSlugs },
  phase2: { ran: phase2.ran, passed: phase2.passed, failed: phase2.failed, status: phase2Status },
};
fs.mkdirSync(base, { recursive: true });
fs.writeFileSync(path.join(base, `report-tier${TIER}.json`), JSON.stringify(summary, null, 2) + "\n");

const elapsed = Math.round(Date.now() / 1000 - RUN_START_S);
console.log("");
if (STOPPED) {
  console.log(
    `STOPPED ${tierName} Phase 1 — ${ranThisTime} sections ran, ${totalOk} OK, ${elapsed}s; skipped ${skippedViaResume} via resume; Phase 2 not started`,
  );
} else {
  console.log(
    `PASS ${tierName} — ${ranThisTime} sections ran, ${totalOk} OK, ${elapsed}s; skipped ${skippedViaResume} via resume, ${SKIPPED_TIER} by tier/selection`,
  );
}
if (flaky.length > 0) {
  console.log(`FLAKY: ${flaky.join(", ")} passed only after a retry — file each as a real defect (a flaky test is worse than no test)`);
}
if (failed > 0) {
  console.log(`FAILED: ${failedSlugs.join(", ")}`);
  console.log(`resume dir: ${RESUME_DIR} (workflow/tier${TIER}/ + progress.jsonl + logs/ + .done/)`);
  process.exit(1);
}
if (!STOPPED && TIER < 3 && !ONLY) {
  console.log(`NOTE: tier ${TIER} is not the full suite — run './run.sh --tier 2' for broad coverage, './run.sh --full' before a release or ~once a day`);
}
console.log(`resume dir: ${RESUME_DIR} (workflow/tier${TIER}/ + progress.jsonl + logs/ + .done/)`);
