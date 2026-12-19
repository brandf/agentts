// verify-fix — encode Meroki's manual fix verify+close loop as a workflow (BRA-158).
//
// The fix+verify+close loop is manual (re-run, grep logs, write the
// Linear comment, close). It went direct after BRA-121 because direct
// was faster — but that leaves the verify stage with no
// microarchitecture, so it runs on the slow manual path and is the
// serial bottleneck (BRA-155). This workflow encodes it. It complements
// BRA-155: parallel verification agents run THIS workflow rather than
// improvising, so their reports are comparable.
//
// What the manual loop does (the spec, from the brief):
//
// 1. Read the worker's report + diff. Check the diff is confined to
//    the claimed files (no scope creep, no unrelated edits).
// 2. Re-run the new/changed test DIRECTLY (fresh host built from the
//    current tree — never trust a stale binary), and count the checks
//    from the output with Meroki's own greps.
// 3. Run the tiered suite (tier 1 by default) and grep the logs for
//    the OK count, the ^PASS count, and the bench verdict — from the
//    logs, never from the runner's summary line (workers' reported
//    counts have been wrong before: BRA-117 claimed 2139/0, actual
//    2135/81).
// 4. Compare against the pre-change baseline (the suite-count
//    progression) and explain any delta (a counting-pattern
//    difference is not a regression, but it must be named).
// 5. Write the Linear comment with the evidence and close the issue.
//
// Steps 1–4 are the workflow. Step 5 is NOT: this workflow verifies;
// it never closes issues, merges code, or decides acceptance. Meroki
// reviews the report and closes. (Workers never close — that rule
// extends to this workflow.)
//
// Design decisions:
//
// 1. Counts come from the logs, never from a summary. The suite step
//    runs run.sh, then greps the on-disk section logs with one
//    `/bin/sh -c` aggregation script (one exec, one small line-based
//    result — the big outputs stay on disk). The OK count uses
//    run.sh's own narrow rule: lines containing " OK:" (the broader
//    ` OK(\s|:)` rule counts 2 extra lines on the real Nov 18 data —
//    1186 vs the recorded 1184 — so the rule matters and is stated
//    in the report). The driver's printed PASS line is parsed
//    separately and COMPARED against the independent counts; a
//    mismatch fails the verdict instead of being trusted.
//    sectionsRan counts section LOGS (defect 6): a log exists for
//    every section that ran, pass or fail, but a marker exists only
//    for a passing section — counting markers made a failed section
//    appear in the per-section lines but not in sectionsRan, so the
//    aggregation threw and the failure was masked instead of
//    reported. The report names the failed slugs (from
//    report-tier1.json's failedSlugs in full mode, from the scoped
//    runs' exit codes in scoped mode).
// 2. ^PASS is evidence, not a gate — except through the verdict rule
//    below. Two real tier-1 sections print no line starting with
//    PASS (bra112 ends "BRA112 PASS: ...", layering ends "LAYERING
//    OK: ...") and one prints two (bra164); the Nov 19 tier-1 logs
//    show 34 ^PASS lines across 35 section logs. The report carries
//    the per-section passLines so the gap is visible, and the
//    verdict requires each section to show SOME verdict (an " OK:"
//    line or a PASS line) — a section that exits 0 with no verdict
//    at all is a no-verdict pass and fails verification.
// 3. Bench is tier 3. Tier 1 does not run it, so the report says
//    "not-run" instead of inventing a verdict. Tier >= 3 greps the
//    bench section log for ALL GREEN.
// 4. The direct re-run builds a fresh host first (make, ~3s) and
//    runs each test with that host via `env` (the exec trap has no
//    env override, so env vars ride on the command). A failed host
//    build throws loudly — without a host there is no verification
//    to report, and a loud failure is not a verdict.
// 5. The baseline comparison is skipped, with a note, for scoped
//    runs (onlySections): a 2-section run cannot be compared
//    against the full-tier progression. Scoped runs verify the
//    mechanism; only a full-tier run verifies the suite.
// 6. The direct-test verdict parser is run-tests'
//    parseSectionOutput (one counting rule, imported, not
//    duplicated) plus a ^PASS-line count of its own.
// 7. The suite step never hauls run.sh's full stdout through a
//    trap (BRA-217): a full tier-1's stdout is megabytes, far
//    over the ~60KB exec-trap cap, and the old code
//    (`summaryLine = r.stdout`) crashed the C host on resume.
//    The run goes through suiteRunScript / scopedSuiteRunScript,
//    which redirect run.sh's stdout to a file in-shell and return
//    only the PASS summary line (unscoped) or a one-line exit
//    marker (scoped) — the merge workflow's tier1RunScript
//    pattern, applied in place here rather than imported: merge
//    already imports from this file, so importing its transport
//    back would cycle. The bulk output stays on disk under
//    workDir (run-sh.out / run-sh-<section>.out).
//
// Known v0 limit, recorded not fixed (same limit as BRA-126): a
// false pass — a test that passes for the wrong reason — is NOT
// diagnosed by this workflow. The workflow counts evidence; it
// does not judge whether the evidence means what it claims. The
// report carries this limit verbatim.
//
// Environment: the leaf execs inherit the CLI process's env, so the
// driver must export DQUICKTS (the dquickts tree for the C host
// build — the Makefile's default vendor dir is absent) and TMPDIR
// (scratch under /home — /tmp is a 512M tmpfs) before invoking the
// workflow. run.sh does this for its own runs; a bare CLI
// invocation must do it by hand. The workflow never reads
// process.env — every path it needs arrives in the input.

import { exec } from "../../src/agentts";
import { parseSectionOutput } from "./run-tests";

/** One direct test to re-run. */
export interface DirectTestInput {
  /** Path relative to apps/agentts, e.g. "tests/test-bra132.ts". */
  testPath: string;
  /** Checks the worker's report claims (the number Meroki counts). */
  expectedChecks: number;
}

/** One expected suite growth item (a section/checks the fix itself adds). */
export interface ExpectedAddition {
  sections: number;
  ok: number;
  /** What adds it, e.g. "BRA-132 bra132 section (84 checks)". */
  note: string;
}

/** One expected per-section growth item (checks the fix itself adds
 * to an existing section). Declared by the merge driver in the merge
 * input; the per-section comparison treats the declared growth as
 * expected, not as an unexplained delta (defect 22). */
export interface ExpectedSectionAddition {
  /** Slug of the existing section, e.g. "bra158". */
  slug: string;
  /** Checks the change adds to it. */
  ok: number;
  /** What adds it, e.g. "defect 22: new compareSectionBaseline unit tests". */
  note: string;
}

/** The pre-change baseline, from the recorded suite-count progression. */
export interface SuiteBaseline {
  sections: number;
  ok: number;
  /** e.g. "pre-BRA-132 tier-1 (post-BRA-124-remaining: 35 sections / 1184 OK)". */
  label: string;
}

/** Input to the verify-fix workflow. */
export interface VerifyFixInput {
  /** e.g. "BRA-132". */
  fixId: string;
  /** Absolute path to the repo root under verification. */
  repoRoot: string;
  /** Absolute scratch dir (host build output, work files). Created by the workflow. */
  workDir: string;
  /** Fresh --resume-dir for the suite run. Must be fresh: a resumed
   * run that skips sections proves nothing (skippedViaResume > 0
   * fails the verdict). */
  resumeDir: string;
  /** Tests to re-run directly with the fresh host. */
  directTests: DirectTestInput[];
  /** dquickts tree for the C host build (default the standard minimal tree). */
  dquicktsPath?: string;
  /** bun binary (default /opt/hatch-image/bin/bun). */
  bunPath?: string;
  /** Prebuilt C host to use when buildHost is false. */
  hostPath?: string;
  /** Build a fresh host first (default true). False is for tests
   * that supply hostPath; production verification always builds. */
  buildHost?: boolean;
  /** Run `bun x tsc --noEmit` (default true). */
  typecheck?: boolean;
  /** Suite tier (default 1). */
  tier?: number;
  /** Scoped mode: run only these sections via `run.sh --bash
   * --only`. Absent means the full tier via the workflow driver.
   * Scoped runs skip the baseline comparison (see design note 5). */
  onlySections?: string[];
  /** Files the worker claims the fix touches (repo-relative paths). */
  claimedFiles: string[];
  /** Files the diff actually touches (repo-relative paths). */
  changedFiles: string[];
  /** Pre-change baseline. Absent means no comparison (noted). */
  baseline?: SuiteBaseline;
  /** Growth the fix itself is expected to add (its own new section
   * and checks). Absent means no growth is expected. */
  expectedAdditions?: ExpectedAddition[];
}

/** One direct test's re-run result. */
export interface DirectTestResult {
  testPath: string;
  exitCode: number;
  /** " OK:" lines counted (run.sh's narrow rule). */
  ok: number;
  expectedChecks: number;
  checksMatch: boolean;
  executed: boolean;
  passed: boolean;
  /** Lines starting with PASS. */
  passLines: number;
  elapsedMs: number;
}

/** The typecheck step's result. */
export interface TypecheckResult {
  ran: boolean;
  exitCode: number;
  passed: boolean;
  /** First 500 chars of stderr (empty when clean). */
  stderrHead: string;
}

/** One suite section's log evidence. */
export interface SuiteSectionResult {
  slug: string;
  ok: number;
  passLines: number;
  /** The section's log shows a verdict (an " OK:" line or a PASS line). */
  verdictPresent: boolean;
}

/** The suite step's result — counts from the on-disk logs. */
export interface SuiteResult {
  mode: string;
  tier: number;
  /** Section logs under logs/ (one per section that ran, pass or
   * fail — defect 6: a log exists for every section that ran, but a
   * marker exists only for a passing section, so the log count is
   * the ran count and the marker count is the passed count). */
  sectionsRan: number;
  /** Narrow-rule OK total across the section logs. */
  totalOk: number;
  /** ^PASS lines across the section logs. */
  passLines: number;
  sections: SuiteSectionResult[];
  /** Every section exited 0 AND showed a verdict in its log. */
  allPassed: boolean;
  /** Slugs the tier-1 run itself recorded as failed (from
   * report-tier1.json's failedSlugs in full mode, from the scoped
   * runs' exit codes in scoped mode). Optional: callers that build
   * a SuiteResult without running the suite (merge.ts builds its
   * own suite and names failures via failedSectionLabels instead)
   * leave it absent. */
  failedSlugs?: string[];
  /** Sections skipped via resume (must be 0 — a resumed run proves nothing). */
  skippedViaResume: number;
  /** The driver's printed PASS line (full mode only). */
  summaryLine: string;
  /** The summary's sections/OK match the independent log counts
   * (full mode only; scoped mode has no summary line). */
  summaryMatchesIndependent: boolean;
  /** Two-phase tier-1: the phase the run ended in, from
   * report-tier1.json (merge.ts reads it after the tier-1 run).
   * "stopped-phase1" when the run stopped after a Phase 1 failure
   * (Phase 2 never started); "complete" when it ran to completion.
   * Optional: callers that run a suite without --phase1 (verify-fix
   * itself) leave it absent — their runs are never phased. */
  phase?: "stopped-phase1" | "complete";
  /** Two-phase tier-1: whether Phase 2 ran ("complete") or never
   * started ("not-started") — absent with `phase`. */
  phase2Status?: "not-started" | "complete";
  elapsedMs: number;
}

/** The diff-confinement check. */
export interface ConfinementResult {
  confined: boolean;
  /** Changed but not claimed (scope creep). */
  extras: string[];
  /** Claimed but not changed (stale claim). */
  missing: string[];
}

/** The baseline comparison. */
export interface BaselineResult {
  compared: boolean;
  baselineLabel: string;
  baselineSections: number;
  baselineOk: number;
  deltaSections: number;
  deltaOk: number;
  expectedSections: number;
  expectedOk: number;
  explained: boolean;
  explanation: string;
}

/** The verify report — the workflow's output, for Meroki's review + close. */
export interface VerifyReport {
  fixId: string;
  /** "verified" means the evidence checks out. It is NOT acceptance:
   * Meroki reviews this report and closes. */
  verdict: string;
  direct: DirectTestResult[];
  typecheck: TypecheckResult;
  suite: SuiteResult;
  confinement: ConfinementResult;
  baseline: BaselineResult;
  /** The known v0 limit, carried verbatim in every report. */
  knownLimit: string;
  /** Every discrepancy, named with its counts. Empty when verified. */
  notes: string[];
}

export const VERIFY_KNOWN_LIMIT =
  "v0 limit: a false pass - a test that passes for the wrong reason - is NOT diagnosed by this workflow (same limit as BRA-126 diagnosis). The workflow counts evidence; it does not judge whether the evidence means what it claims.";

/** Parse one direct test's output. Pure — unit-tested directly.
 * The OK count is run-tests' parseSectionOutput (the narrow
 * " OK:" rule, one counting rule for the whole repo); passLines is
 * counted here because parseSectionOutput does not return it. */
export function parseDirectTestOutput(
  stdout: string,
  exitCode: number,
): { ok: number; executed: boolean; passed: boolean; passLines: number } {
  const parsed = parseSectionOutput(stdout, exitCode);
  let passLines = 0;
  for (const line of stdout.split("\n")) {
    if (line.startsWith("PASS")) passLines++;
  }
  return { ok: parsed.ok, executed: parsed.executed, passed: parsed.passed, passLines };
}

/** Parse run.sh's printed tier PASS line. Pure — unit-tested directly.
 * Returns null when the line is absent or malformed (a missing
 * summary is itself evidence: the run did not finish cleanly).
 * The line may name the selection mode after the mode in parens
 * (BRA-155: `--areas <list>` / `--change-files <list>`); the
 * optional group below accepts it and the plain line alike.
 * Two-phase tier-1: a run that stops in Phase 1 prints a STOPPED
 * line instead of PASS — `STOPPED tier 1 (quick) Phase 1 — X
 * sections ran, Y OK, Zs; skipped W via resume; Phase 2 not
 * started` — which parses to the same counts (the Phase 1 counts);
 * the phase itself is read from report-tier1.json, not from this
 * line. */
export function parseTierSummaryLine(stdout: string): {
  sectionsRan: number;
  ok: number;
  wallSeconds: number;
  skippedViaResume: number;
} | null {
  const m = stdout.match(
    /(PASS|STOPPED) tier \d+ \([^)]*\)(?: --(?:areas|change-files) [^—]*)?(?: Phase 1)? — (\d+) sections ran, (\d+) OK, (\d+)s; skipped (\d+) via resume(?:; Phase 2 not started)?/,
  );
  if (!m) return null;
  return {
    sectionsRan: Number(m[2]),
    ok: Number(m[3]),
    wallSeconds: Number(m[4]),
    skippedViaResume: Number(m[5]),
  };
}

/** Parse the tier-1 log aggregation's line-based output. Pure —
 * unit-tested directly. Throws loudly on any malformation: a
 * miscounted suite is worse than no suite number at all.
 * Format:
 *   sectionsRan=N
 *   <slug> <ok> <passLines>      (one line per section log)
 *   totalOk=N
 *   passLines=N */
export function parseTier1Aggregation(text: string): {
  sectionsRan: number;
  totalOk: number;
  passLines: number;
  perSection: Array<{ slug: string; ok: number; passLines: number }>;
} {
  let sectionsRan = -1;
  let totalOk = -1;
  let passLines = -1;
  const perSection: Array<{ slug: string; ok: number; passLines: number }> = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line === "") continue;
    const kv = line.match(/^(sectionsRan|totalOk|passLines)=(\d+)$/);
    if (kv) {
      if (kv[1] === "sectionsRan") sectionsRan = Number(kv[2]);
      if (kv[1] === "totalOk") totalOk = Number(kv[2]);
      if (kv[1] === "passLines") passLines = Number(kv[2]);
      continue;
    }
    const sec = line.match(/^([A-Za-z0-9_-]+) (\d+) (\d+)$/);
    if (!sec) {
      throw new Error("verify-fix: cannot parse aggregation line: " + JSON.stringify(line));
    }
    perSection.push({ slug: sec[1], ok: Number(sec[2]), passLines: Number(sec[3]) });
  }
  if (sectionsRan < 1 || totalOk < 0 || passLines < 0) {
    throw new Error(
      "verify-fix: aggregation is missing a header line (sectionsRan/totalOk/passLines) or no sections ran: " +
        JSON.stringify(text.slice(0, 200)),
    );
  }
  let sumOk = 0;
  let sumPass = 0;
  for (let i = 0; i < perSection.length; i++) {
    sumOk += perSection[i].ok;
    sumPass += perSection[i].passLines;
  }
  if (sumOk !== totalOk) {
    throw new Error(
      "verify-fix: aggregation totalOk " + totalOk + " does not equal the per-section sum " + sumOk,
    );
  }
  if (sumPass !== passLines) {
    throw new Error(
      "verify-fix: aggregation passLines " + passLines + " does not equal the per-section sum " + sumPass,
    );
  }
  if (perSection.length !== sectionsRan) {
    throw new Error(
      "verify-fix: aggregation lists " +
        perSection.length +
        " section logs but sectionsRan is " +
        sectionsRan +
        " (the aggregation's per-section lines do not match its log count)",
    );
  }
  return { sectionsRan, totalOk, passLines, perSection };
}

/** Parse report-tier1.json (run.sh's combiner output) and return its
 * failedSlugs. Pure — unit-tested directly. Returns [] when the text
 * is not a JSON object with a failedSlugs string array (a missing or
 * malformed report is not an error here — the caller falls back to
 * the aggregation-derived list). The combiner writes the report even
 * when the tier-1 fails, so a failed run's slugs are available. */
export function parseReportTier1FailedSlugs(text: string): string[] {
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null) return [];
    const slugs = (parsed as { failedSlugs?: unknown }).failedSlugs;
    if (!Array.isArray(slugs)) return [];
    const out: string[] = [];
    for (const s of slugs) if (typeof s === "string") out.push(s);
    return out;
  } catch {
    return [];
  }
}

/** The failed slugs from the aggregation's per-section lines: the
 * sections with no verdict (no " OK:" line and no PASS line). Pure —
 * unit-tested directly. This is the fallback when report-tier1.json
 * is absent (scoped runs never write it) — it names every section
 * that did not show a verdict, which includes a no-verdict pass as
 * well as a failure, so callers that know the exit codes (the scoped
 * loop) prefer those. */
export function failedSlugsFromAggregation(
  perSection: Array<{ slug: string; ok: number; passLines: number }>,
): string[] {
  const out: string[] = [];
  for (const s of perSection) {
    if (s.ok === 0 && s.passLines === 0) out.push(s.slug);
  }
  return out;
}

/** Diff-confinement check: changed vs claimed. Pure — unit-tested directly. */
export function checkDiffConfinement(
  changedFiles: string[],
  claimedFiles: string[],
): ConfinementResult {
  const changed = new Set(changedFiles);
  const claimed = new Set(claimedFiles);
  const extras: string[] = [];
  const missing: string[] = [];
  for (const f of changed) if (!claimed.has(f)) extras.push(f);
  for (const f of claimed) if (!changed.has(f)) missing.push(f);
  extras.sort();
  missing.sort();
  return { confined: extras.length === 0 && missing.length === 0, extras, missing };
}

/** Baseline comparison: measured vs baseline + expected additions.
 * Pure — unit-tested directly. A delta that equals the expected
 * additions is expected growth, not a regression; a delta below
 * the baseline is a regression; anything else is unexplained and
 * names its residual. */
export function compareBaseline(
  measured: { sections: number; ok: number },
  baseline: SuiteBaseline,
  expectedAdditions: ExpectedAddition[],
): BaselineResult {
  let expectedSections = 0;
  let expectedOk = 0;
  for (let i = 0; i < expectedAdditions.length; i++) {
    expectedSections += expectedAdditions[i].sections;
    expectedOk += expectedAdditions[i].ok;
  }
  const deltaSections = measured.sections - baseline.sections;
  const deltaOk = measured.ok - baseline.ok;
  const explained = deltaSections === expectedSections && deltaOk === expectedOk;
  let explanation: string;
  if (explained) {
    explanation =
      "expected growth: +" +
      deltaSections +
      " sections / +" +
      deltaOk +
      " OK over " +
      baseline.label +
      " (the fix's own additions)";
  } else if (deltaSections < 0 || deltaOk < 0) {
    explanation =
      "REGRESSION: measured " +
      measured.sections +
      "/" +
      measured.ok +
      " is below the baseline " +
      baseline.sections +
      "/" +
      baseline.ok +
      " (" +
      baseline.label +
      ")";
  } else {
    explanation =
      "UNEXPLAINED DELTA: measured +" +
      deltaSections +
      " sections / +" +
      deltaOk +
      " OK over " +
      baseline.label +
      ", expected +" +
      expectedSections +
      " sections / +" +
      expectedOk +
      " OK (residual +" +
      (deltaSections - expectedSections) +
      " sections / +" +
      (deltaOk - expectedOk) +
      " OK)";
  }
  return {
    compared: true,
    baselineLabel: baseline.label,
    baselineSections: baseline.sections,
    baselineOk: baseline.ok,
    deltaSections,
    deltaOk,
    expectedSections,
    expectedOk,
    explained,
    explanation,
  };
}

/** Per-section baseline comparison (BRA-155, the tier-1 re-tiering).
 * Compares the measured per-section ok counts against the recorded
 * per-section baseline for exactly the sections that ran. A section
 * in the baseline that did NOT run is not compared (a
 * change-selected run does not run it). A section that ran with no
 * baseline entry is an addition — expected, named in the
 * explanation, not a regression. A declared per-section addition
 * (defect 22) raises the effective baseline for one named section
 * by the declared amount: a section matches when it equals its
 * baseline plus its declared addition, and the declared growth
 * feeds expectedOk so the aggregate delta check still holds. An
 * addition naming a section with no record entry is ignored (a new
 * section's full ok already counts in expectedOk — counting the
 * declared addition too would double-count it); an addition naming
 * a section that did not run is inert. The BaselineResult shape is
 * the same as compareBaseline: explained=true when every section
 * that ran matches its baseline (or is a named addition, or matches
 * its baseline plus a declared per-section addition), false with a
 * REGRESSION explanation when any section is below its baseline,
 * and an UNEXPLAINED DELTA when any section is above. Pure —
 * unit-tested directly. */
export function compareSectionBaseline(
  measured: { slug: string; ok: number }[],
  baseline: Record<string, { ok: number }>,
  baselineLabel: string,
  expectedAdditions: ExpectedSectionAddition[] = [],
): BaselineResult {
  let baselineSections = 0;
  let baselineOk = 0;
  let measuredOk = 0;
  let expectedSections = 0;
  let expectedOk = 0;
  const below: string[] = [];
  const above: string[] = [];
  const added: string[] = [];
  const appliedAdditions: string[] = [];
  // Additions apply only to a section that has a record entry. An
  // addition naming a section with no record entry is ignored (a new
  // section is already "added" and its full ok already counts in
  // expectedOk). Multiple additions for one slug sum.
  const additionOkBySlug = new Map<string, number>();
  for (const a of expectedAdditions) {
    if (baseline[a.slug] !== undefined) {
      additionOkBySlug.set(a.slug, (additionOkBySlug.get(a.slug) ?? 0) + a.ok);
    }
  }
  for (const m of measured) {
    measuredOk += m.ok;
    const b = baseline[m.slug];
    if (b === undefined) {
      added.push(m.slug);
      expectedSections++;
      expectedOk += m.ok;
      continue;
    }
    baselineSections++;
    baselineOk += b.ok;
    const addOk = additionOkBySlug.get(m.slug) ?? 0;
    if (addOk !== 0) {
      appliedAdditions.push(m.slug + " +" + addOk);
      expectedOk += addOk;
    }
    const effective = b.ok + addOk;
    if (m.ok < effective) below.push(m.slug + " (" + m.ok + " < " + effective + ")");
    else if (m.ok > effective) above.push(m.slug + " (" + m.ok + " > " + effective + ")");
  }
  const deltaSections = measured.length - baselineSections;
  const deltaOk = measuredOk - baselineOk;
  // A cancelling pair (one section below, another above by the same
  // amount) has a zero aggregate delta but is not "all match" — the
  // per-section below/above lists decide, not the totals alone
  // (BRA-155 fix round: a below-by-5 + above-by-5 pair was reported
  // as explained with the regression hidden).
  const explained =
    below.length === 0 &&
    above.length === 0 &&
    deltaSections === expectedSections &&
    deltaOk === expectedOk;
  let explanation: string;
  if (explained) {
    explanation =
      "per-section baseline: " +
      measured.length +
      " sections ran, all match " +
      baselineLabel +
      (added.length > 0 ? " (additions: " + added.join(", ") + ")" : "") +
      (appliedAdditions.length > 0
        ? " (per-section additions: " + appliedAdditions.join(", ") + ")"
        : "");
  } else if (below.length > 0) {
    explanation =
      "REGRESSION (per-section): " +
      below.join(", ") +
      " below " +
      baselineLabel +
      (above.length > 0 ? "; above: " + above.join(", ") : "") +
      (added.length > 0 ? "; additions: " + added.join(", ") : "") +
      (appliedAdditions.length > 0
        ? "; per-section additions: " + appliedAdditions.join(", ")
        : "");
  } else {
    explanation =
      "UNEXPLAINED DELTA (per-section): " +
      above.join(", ") +
      " above " +
      baselineLabel +
      (added.length > 0 ? "; additions: " + added.join(", ") : "") +
      (appliedAdditions.length > 0
        ? "; per-section additions: " + appliedAdditions.join(", ")
        : "");
  }
  return {
    compared: true,
    baselineLabel,
    baselineSections,
    baselineOk,
    deltaSections,
    deltaOk,
    expectedSections,
    expectedOk,
    explained,
    explanation,
  };
}

/** Assemble the report and its verdict from the step results. Pure —
 * unit-tested directly. The verdict is "verified" only when every
 * check passes; every failure is named in notes with its counts. */
export function buildVerifyReport(args: {
  fixId: string;
  direct: DirectTestResult[];
  typecheck: TypecheckResult;
  suite: SuiteResult;
  confinement: ConfinementResult;
  baseline: BaselineResult;
}): VerifyReport {
  const notes: string[] = [];
  for (let i = 0; i < args.direct.length; i++) {
    const d = args.direct[i];
    if (!d.passed) {
      notes.push("direct test " + d.testPath + " did not pass (exit " + d.exitCode + ")");
    } else if (!d.checksMatch) {
      notes.push(
        "direct test " + d.testPath + " counted " + d.ok + " OK, expected " + d.expectedChecks,
      );
    } else if (!d.executed) {
      notes.push("direct test " + d.testPath + " exited 0 with no verdict lines");
    }
  }
  if (args.typecheck.ran && !args.typecheck.passed) {
    notes.push("typecheck failed (exit " + args.typecheck.exitCode + ")");
  }
  if (!args.suite.allPassed) {
    notes.push(
      "suite did not pass cleanly: " +
        args.suite.sectionsRan +
        " sections ran, " +
        args.suite.totalOk +
        " OK, allPassed=false",
    );
  }
  const failedSlugs = args.suite.failedSlugs ?? [];
  if (failedSlugs.length > 0) {
    notes.push("suite failed sections: " + failedSlugs.join(", "));
  }
  if (args.suite.mode === "full" && args.suite.skippedViaResume !== 0) {
    notes.push(
      "suite skipped " + args.suite.skippedViaResume + " sections via resume — a resumed run proves nothing",
    );
  }
  if (args.suite.mode === "full" && !args.suite.summaryMatchesIndependent) {
    notes.push("suite summary line does not match the independent log counts");
  }
  if (!args.confinement.confined) {
    if (args.confinement.extras.length > 0) {
      notes.push("diff not confined: extras (changed, not claimed): " + args.confinement.extras.join(", "));
    }
    if (args.confinement.missing.length > 0) {
      notes.push("diff not confined: missing (claimed, not changed): " + args.confinement.missing.join(", "));
    }
  }
  if (args.baseline.compared && !args.baseline.explained) {
    notes.push("baseline: " + args.baseline.explanation);
  }
  return {
    fixId: args.fixId,
    verdict: notes.length === 0 ? "verified" : "failed",
    direct: args.direct,
    typecheck: args.typecheck,
    suite: args.suite,
    confinement: args.confinement,
    baseline: args.baseline,
    knownLimit: VERIFY_KNOWN_LIMIT,
    notes,
  };
}

/** The aggregation script: one /bin/sh -c invocation that greps the
 * on-disk section logs and prints the line-based format
 * parseTier1Aggregation reads. The big outputs stay on disk; only
 * the counts cross the trap boundary. Exported for the merge workflow
 * (BRA-159), so there is one aggregation rule in the repo.
 * sectionsRan counts section LOGS (defect 6): a log exists for every
 * section that ran, pass or fail, but a .done marker exists only for
 * a passing section — counting markers made a failed section appear
 * in the per-section lines but not in sectionsRan, so the parse
 * threw and the failure was masked instead of reported. The doneDir
 * parameter is retained for the shared call site (merge.ts passes
 * both dirs) but no longer determines the count. */
export function tier1AggregationScript(logDir: string, doneDir: string): string {
  return (
    'd="' +
    doneDir +
    '"; l="' +
    logDir +
    '"; ' +
    't=0; p=0; n=0; ' +
    'for f in "$l"/*.log; do [ -f "$f" ] || continue; ' +
    // Preserved rc137 attempt-1 logs (run.sh section retry,
    // heading 12521) are evidence, not sections: counting one
    // double-counts the section and its dotted slug
    // (<slug>.rc137-attempt1) cannot parse (rotation 71).
    'case "$f" in *.rc137-attempt1.log) continue;; esac; ' +
    's=$(basename "$f" .log); ' +
    'o=$(grep -c \' OK:\' "$f" || true); ' +
    'q=$(grep -c \'^PASS\' "$f" || true); ' +
    't=$((t + o)); p=$((p + q)); n=$((n + 1)); ' +
    'echo "$s $o $q"; done; ' +
    'echo "sectionsRan=$n"; echo "totalOk=$t"; echo "passLines=$p"'
  );
}

/** Single-quote a string for /bin/sh. Pure. Mirrors merge's
 * shellQuote (merge.ts) — duplicated here, not imported: merge
 * already imports from this file, so importing it back would cycle. */
export function shellQuote(s: string): string {
  return "'" + s.replace(/'/g, "'\\''") + "'";
}

/** The full-suite run script: run run.sh with the suite env, its
 * output redirected to a file, and return only the PASS summary
 * line. run.sh tees every section's full output to its stdout, so
 * a full tier-1 run's stdout is megabytes — returning it through
 * the trap would crash the host (BRA-217; the old code carried
 * r.stdout as the summary line). The exit code is run.sh's; when
 * there is no PASS line (the run died before the summary) the trap
 * returns empty stdout, parseTierSummaryLine finds nothing, and
 * the verdict fails loudly. Pure — the script's shape is
 * unit-tested. Mirrors merge's tier1RunScript. */
export function suiteRunScript(args: {
  dquickts: string;
  tmpdir: string;
  runSh: string;
  resumeDir: string;
  outPath: string;
}): string {
  return [
    "env DQUICKTS=" +
      shellQuote(args.dquickts) +
      " TMPDIR=" +
      shellQuote(args.tmpdir) +
      " " +
      shellQuote(args.runSh) +
      " --resume-dir " +
      shellQuote(args.resumeDir) +
      " > " +
      shellQuote(args.outPath) +
      " 2>&1; rc=$?",
    "grep -E '^(PASS|STOPPED) tier [0-9]+ \\(' " + shellQuote(args.outPath) + " 2>/dev/null | tail -1 || true",
    "exit $rc",
  ].join("\n");
}

/** The scoped-suite run script: run one run.sh --only section with
 * its output redirected to a file, and return only a one-line exit
 * marker. The section's stdout is discarded by the workflow (only
 * its exit code matters), but the trap still captures it — a
 * verbose section would blow the ~60KB cap the same way the full
 * run did (BRA-217). The exit code is run.sh's. Pure — the
 * script's shape is unit-tested. */
export function scopedSuiteRunScript(args: {
  dquickts: string;
  tmpdir: string;
  runSh: string;
  section: string;
  resumeDir: string;
  outPath: string;
}): string {
  return [
    "env DQUICKTS=" +
      shellQuote(args.dquickts) +
      " TMPDIR=" +
      shellQuote(args.tmpdir) +
      " " +
      shellQuote(args.runSh) +
      " --bash --only " +
      shellQuote(args.section) +
      " --resume-dir " +
      shellQuote(args.resumeDir) +
      " > " +
      shellQuote(args.outPath) +
      " 2>&1; rc=$?",
    'echo "run.sh exit $rc"',
    "exit $rc",
  ].join("\n");
}

export default function verifyFix(input: VerifyFixInput): VerifyReport {
  const bun = input.bunPath ?? "/opt/hatch-image/bin/bun";
  const dquickts = input.dquicktsPath ?? "/home/hatch/workspace/dquickts-build-minimal";
  const appsDir = input.repoRoot + "/apps/agentts";
  const runSh = input.repoRoot + "/apps/agentts/run.sh";
  const tier = input.tier ?? 1;
  const onlySections = input.onlySections ?? [];
  const scoped = onlySections.length > 0;

  // 0. Scratch dir for the host build (+ a tmp dir for the suite
  //    run scripts' TMPDIR — the run goes through suiteRunScript,
  //    which sets it explicitly).
  const mk = exec({ cmd: "mkdir", args: ["-p", input.workDir, input.workDir + "/tmp"] });
  if (mk.exitCode !== 0) {
    throw new Error("verify-fix: cannot create workDir " + input.workDir + " (rc " + mk.exitCode + ")");
  }

  // 1. Fresh host build (never trust a stale binary).
  let hostBin: string;
  if (input.buildHost ?? true) {
    const b = exec({
      cmd: "make",
      args: [
        "-C",
        input.repoRoot + "/packages/durablets",
        "DQUICKTS=" + dquickts,
        "OUT_DIR=" + input.workDir + "/host-bin",
        "durablets",
      ],
    });
    if (b.exitCode !== 0) {
      throw new Error(
        "verify-fix: host build failed (rc " +
          b.exitCode +
          "): " +
          ((b.stderr ?? "") + (b.stdout ?? "")).slice(0, 500),
      );
    }
    hostBin = input.workDir + "/host-bin/durablets";
  } else {
    if (!input.hostPath) {
      throw new Error("verify-fix: buildHost is false but no hostPath was given");
    }
    hostBin = input.hostPath;
  }

  // 2. Targeted direct re-runs with the fresh host.
  const direct: DirectTestResult[] = [];
  for (let i = 0; i < input.directTests.length; i++) {
    const dt = input.directTests[i];
    const t0 = Date.now();
    const r = exec({
      cmd: "env",
      args: [
        "DURABLETS_HOST=" + hostBin,
        "AGENTTS_DURABLETS_DIR=" + input.repoRoot + "/packages/durablets",
        "DQUICKTS=" + dquickts,
        bun,
        dt.testPath,
      ],
      cwd: appsDir,
    });
    const parsed = parseDirectTestOutput(r.stdout, r.exitCode);
    direct.push({
      testPath: dt.testPath,
      exitCode: r.exitCode,
      ok: parsed.ok,
      expectedChecks: dt.expectedChecks,
      checksMatch: parsed.ok === dt.expectedChecks,
      executed: parsed.executed,
      passed: parsed.passed,
      passLines: parsed.passLines,
      elapsedMs: Date.now() - t0,
    });
  }

  // 3. Typecheck.
  let typecheck: TypecheckResult = { ran: false, exitCode: -1, passed: false, stderrHead: "" };
  if (input.typecheck ?? true) {
    const r = exec({ cmd: bun, args: ["x", "tsc", "--noEmit"], cwd: appsDir });
    typecheck = {
      ran: true,
      exitCode: r.exitCode,
      passed: r.exitCode === 0,
      stderrHead: (r.stderr ?? "").slice(0, 500),
    };
  }

  // 4. Suite run + log greps. run.sh's stdout NEVER crosses a trap
  //    boundary: the full run goes through suiteRunScript (stdout to
  //    a file, only the PASS line returns) and each scoped section
  //    through scopedSuiteRunScript (stdout to a file, only a
  //    one-line exit marker returns) — BRA-217. The bulk output
  //    stays on disk under workDir.
  const suiteStarted = Date.now();
  let suiteAllPassed = true;
  let summaryLine = "";
  // Scoped failures, named by exit code: a scoped run whose section
  // exits non-zero failed (defect 6 — scoped runs never write
  // report-tier1.json, so the exit codes are the authoritative
  // failed-slug source in scoped mode).
  const scopedFailedSlugs: string[] = [];
  if (!scoped) {
    const r = exec({
      cmd: "/bin/sh",
      args: [
        "-c",
        suiteRunScript({
          dquickts,
          tmpdir: input.workDir + "/tmp",
          runSh,
          resumeDir: input.resumeDir,
          outPath: input.workDir + "/run-sh.out",
        }),
      ],
      cwd: appsDir,
    });
    summaryLine = r.stdout;
    if (r.exitCode !== 0) suiteAllPassed = false;
  } else {
    for (let i = 0; i < onlySections.length; i++) {
      const r = exec({
        cmd: "/bin/sh",
        args: [
          "-c",
          scopedSuiteRunScript({
            dquickts,
            tmpdir: input.workDir + "/tmp",
            runSh,
            section: onlySections[i],
            resumeDir: input.resumeDir,
            outPath: input.workDir + "/run-sh-" + onlySections[i] + ".out",
          }),
        ],
        cwd: appsDir,
      });
      if (r.exitCode !== 0) {
        suiteAllPassed = false;
        scopedFailedSlugs.push(onlySections[i]);
      }
    }
  }
  const logDir = scoped
    ? input.resumeDir + "/logs"
    : input.resumeDir + "/workflow/tier" + tier + "/resume/logs";
  const doneDir = scoped
    ? input.resumeDir + "/.done"
    : input.resumeDir + "/workflow/tier" + tier + "/resume/.done";
  const agg = exec({ cmd: "/bin/sh", args: ["-c", tier1AggregationScript(logDir, doneDir)] });
  if (agg.exitCode !== 0) {
    throw new Error(
      "verify-fix: tier log aggregation failed (rc " +
        agg.exitCode +
        "): " +
        (agg.stderr ?? "").slice(0, 500),
    );
  }
  const aggParsed = parseTier1Aggregation(agg.stdout);
  const suiteSections: SuiteSectionResult[] = [];
  for (let i = 0; i < aggParsed.perSection.length; i++) {
    const s = aggParsed.perSection[i];
    const verdictPresent = s.ok > 0 || s.passLines > 0;
    if (!verdictPresent) suiteAllPassed = false;
    suiteSections.push({ slug: s.slug, ok: s.ok, passLines: s.passLines, verdictPresent });
  }
  // The failed slugs, named for the report (defect 6): a failed
  // section has a log but no marker, so the aggregation (which counts
  // logs) includes it — and the report must name it, not just imply
  // it via allPassed=false. Full mode reads report-tier1.json
  // (run.sh's combiner writes it even when the tier-1 fails); scoped
  // mode has no report-tier1.json (direct mode never writes it), so
  // the scoped runs' exit codes name the failures. Either way the
  // fallback is the aggregation's no-verdict sections.
  let failedSlugs: string[] = [];
  if (!scoped) {
    const reportPath =
      input.resumeDir + "/workflow/tier" + tier + "/report-tier" + tier + ".json";
    const cat = exec({ cmd: "cat", args: [reportPath] });
    if (cat.exitCode === 0) {
      failedSlugs = parseReportTier1FailedSlugs(cat.stdout ?? "");
    } else {
      failedSlugs = failedSlugsFromAggregation(aggParsed.perSection);
    }
  } else {
    failedSlugs = scopedFailedSlugs;
  }
  let skippedViaResume = 0;
  let summaryMatchesIndependent = true;
  if (!scoped) {
    const summary = parseTierSummaryLine(summaryLine);
    if (summary === null) {
      summaryMatchesIndependent = false;
    } else {
      skippedViaResume = summary.skippedViaResume;
      if (summary.sectionsRan !== aggParsed.sectionsRan) summaryMatchesIndependent = false;
      if (summary.ok !== aggParsed.totalOk) summaryMatchesIndependent = false;
      if (summary.skippedViaResume !== 0) summaryMatchesIndependent = false;
    }
  }
  const suite: SuiteResult = {
    mode: scoped ? "scoped" : "full",
    tier,
    sectionsRan: aggParsed.sectionsRan,
    totalOk: aggParsed.totalOk,
    passLines: aggParsed.passLines,
    sections: suiteSections,
    allPassed: suiteAllPassed,
    failedSlugs,
    skippedViaResume,
    summaryLine,
    summaryMatchesIndependent,
    elapsedMs: Date.now() - suiteStarted,
  };

  // 5. Diff confinement (pure) + baseline comparison (pure).
  const confinement = checkDiffConfinement(input.changedFiles, input.claimedFiles);
  let baseline: BaselineResult;
  if (scoped || input.baseline === undefined) {
    baseline = {
      compared: false,
      baselineLabel: input.baseline === undefined ? "" : input.baseline.label,
      baselineSections: input.baseline === undefined ? 0 : input.baseline.sections,
      baselineOk: input.baseline === undefined ? 0 : input.baseline.ok,
      deltaSections: 0,
      deltaOk: 0,
      expectedSections: 0,
      expectedOk: 0,
      explained: true,
      explanation: scoped
        ? "scoped run — baseline comparison not applicable (the full tier was not run)"
        : "no baseline given — comparison skipped",
    };
  } else {
    baseline = compareBaseline(
      { sections: suite.sectionsRan, ok: suite.totalOk },
      input.baseline,
      input.expectedAdditions ?? [],
    );
  }

  // 6. Report (pure). The verdict is evidence, not acceptance.
  return buildVerifyReport({
    fixId: input.fixId,
    direct,
    typecheck,
    suite,
    confinement,
    baseline,
  });
}
