#!/usr/bin/env bun
/**
 * Deterministic concision score (morning-report rubric v0.3's recorded
 * score — the gate's rubric leg). The filing: the rubric's change log
 * names the deterministic concision score (length + number density +
 * coverage, mean, threshold 0.8) as the replacement for the retired
 * stem-presence mean, but no concisionScore implementation existed in
 * the repo, ~/workspace/rubric-validation/, or the briefing goal dir.
 * This test pins the implementation in workflows/library/concision.ts.
 *
 *   A. Band mapping: every length / density / coverage band boundary,
 *      on synthetic calibrations — including the forgiving margin
 *      (3-5 nbpp still passes at 0.92) and the too-thin edition
 *      (wpp < 200, nbpp 0 scores 0.50 and fails: concision is not
 *      thinness).
 *   B. The real editions: the six Nov 20-22 editions, copied
 *      byte-identical into tests/fixtures/bra111-concision/ from
 *      ~/workspace/bra111-trial-2026-11-{20,21,22}/{scratch,cron-render}/
 *      files/ai-briefing-2026-11-{20,21,22}/*.md. The repo scorer must
 *      reproduce the trial runner's calibration exactly (trials 1.00
 *      pass, crons 0.58 fail) — the trial proof, in the suite.
 *   C. Parser edges: a heading without an arXiv link is not a paper;
 *      number bullets count only in Key findings; an edition with no
 *      papers throws loudly instead of scoring a non-edition; the
 *      half-even rounding matches the Python trial runner on a .x5
 *      boundary.
 *
 *   bun tests/test-bra111-concision.ts
 * Exit 0 on PASS, 1 on any mismatch. Pure functions only: no engine,
 * no adapter, no clock, no network, no DURABLETS_HOST.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import {
  CONCISION_THRESHOLD,
  calibrationMetrics,
  concisionScore,
  passesConcision,
  roundHalfEven,
  scoreEdition,
  type ConcisionCalibration,
} from "../workflows/library/concision";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const FIXTURES = path.join(DIR, "fixtures", "bra111-concision");

const FAILURES: string[] = [];
function fail(msg: string): void {
  console.log(`FAIL: ${msg}`);
  FAILURES.push(msg);
}
function ok(msg: string): void {
  // Each passing check prints a line containing " OK:" so the suite's
  // parseSectionOutput counts it.
  console.log(`${msg} OK:`);
}
function check(cond: boolean, msg: string): void {
  if (cond) ok(msg);
  else fail(msg);
}
function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
function throwsWith(fn: () => unknown, re: RegExp, msg: string): void {
  try {
    fn();
    fail(`${msg} — expected a throw, got none`);
  } catch (e: any) {
    check(re.test(e?.message ?? String(e)), `${msg} (got: ${e?.message ?? String(e)})`);
  }
}

function cal(
  wpp: number,
  nbpp: number,
  subsections: number,
): ConcisionCalibration {
  return {
    papers: 8,
    meanWordsPerPaper: wpp,
    meanNumberBulletsPerPaper: nbpp,
    meanSubsectionsPresent: subsections,
    papersWithAllFive: 8,
  };
}

// --- A. Band mapping -----------------------------------------------

check(CONCISION_THRESHOLD === 0.8, "A1 threshold is 0.8");
check(passesConcision(0.8), "A2 score 0.80 passes");
check(!passesConcision(0.79), "A3 score 0.79 fails");

// Length bands (density 1.0, coverage 1.0 throughout).
check(
  same(concisionScore(cal(300, 2, 5)), { score: 1, length: 1, density: 1, coverage: 1 }),
  "A4 wpp 300: length 1.0, score 1.00",
);
check(
  same(concisionScore(cal(500, 2, 5)), { score: 1, length: 1, density: 1, coverage: 1 }),
  "A5 wpp 500: length 1.0, score 1.00",
);
check(
  concisionScore(cal(200, 2, 5)).length === 0.75 &&
    concisionScore(cal(200, 2, 5)).score === 0.92,
  "A6 wpp 200: length 0.75, score 0.92 (still passes)",
);
check(
  concisionScore(cal(800, 2, 5)).length === 0.75,
  "A7 wpp 800: length 0.75 (upper forgiving margin)",
);
check(
  concisionScore(cal(800.1, 2, 5)).length === 0.5 &&
    concisionScore(cal(800.1, 2, 5)).score === 0.83,
  "A8 wpp 800.1: length 0.5, score 0.83 (still passes)",
);
check(
  concisionScore(cal(1200, 2, 5)).length === 0.5,
  "A9 wpp 1200: length 0.5",
);
check(
  concisionScore(cal(1200.1, 2, 5)).length === 0.25 &&
    concisionScore(cal(1200.1, 2, 5)).score === 0.75,
  "A10 wpp 1200.1: length 0.25, score 0.75 (fails)",
);
check(
  concisionScore(cal(199.9, 2, 5)).length === 0.5,
  "A11 wpp 199.9: length 0.5 (too thin, not concise)",
);

// Density bands (length 1.0, coverage 1.0 throughout).
check(
  concisionScore(cal(400, 0, 5)).density === 0 &&
    concisionScore(cal(400, 0, 5)).score === 0.67,
  "A12 nbpp 0: density 0.0, score 0.67 (fails — no numbers at all)",
);
check(
  concisionScore(cal(400, 0.5, 5)).density === 0,
  "A13 nbpp 0.5: density 0.0 (below one number-bullet per paper)",
);
check(
  concisionScore(cal(400, 1, 5)).density === 1,
  "A14 nbpp 1: density 1.0",
);
check(
  concisionScore(cal(400, 3, 5)).density === 1,
  "A15 nbpp 3: density 1.0",
);
check(
  concisionScore(cal(400, 3.01, 5)).density === 0.75 &&
    concisionScore(cal(400, 3.01, 5)).score === 0.92,
  "A16 nbpp 3.01: density 0.75, score 0.92 (forgiving margin passes)",
);
check(
  concisionScore(cal(400, 5, 5)).density === 0.75,
  "A17 nbpp 5: density 0.75",
);
check(
  concisionScore(cal(400, 5.01, 5)).density === 0.5 &&
    concisionScore(cal(400, 5.01, 5)).score === 0.83,
  "A18 nbpp 5.01: density 0.5, score 0.83 (still passes)",
);
check(
  concisionScore(cal(400, 7, 5)).density === 0.5,
  "A19 nbpp 7: density 0.5",
);
check(
  concisionScore(cal(400, 7.01, 5)).density === 0.25 &&
    concisionScore(cal(400, 7.01, 5)).score === 0.75,
  "A20 nbpp 7.01: density 0.25, score 0.75 (fails)",
);

// Coverage (length 1.0, density 1.0 throughout).
check(
  concisionScore(cal(400, 2, 4)).coverage === 0.8 &&
    concisionScore(cal(400, 2, 4)).score === 0.93,
  "A21 mean 4/5 subsections: coverage 0.8, score 0.93",
);
check(
  concisionScore(cal(400, 2, 0)).coverage === 0 &&
    concisionScore(cal(400, 2, 0)).score === 0.67,
  "A22 mean 0/5 subsections: coverage 0.0, score 0.67 (fails)",
);

// Too-thin edition: concision is not thinness.
check(
  same(concisionScore(cal(150, 0, 5)), { score: 0.5, length: 0.5, density: 0, coverage: 1 }),
  "A23 wpp 150, nbpp 0: score 0.50 (fails — thin, not concise)",
);

// Half-even rounding matches the Python trial runner on a .x5 tie.
check(roundHalfEven(422.25, 1) === 422.2, "A24 roundHalfEven(422.25, 1) is 422.2");
check(roundHalfEven(422.35, 1) === 422.4, "A25 roundHalfEven(422.35, 1) is 422.4");
check(roundHalfEven(2.5, 0) === 2, "A26 roundHalfEven(2.5, 0) is 2 (even)");
check(roundHalfEven(3.5, 0) === 4, "A27 roundHalfEven(3.5, 0) is 4 (even)");

// --- B. The real Nov 20-22 editions -------------------------------
// Expected calibration + scores are the trial runner's own numbers
// (~/workspace/bra111-trial-runner.py), reproduced exactly here.

const EXPECTED: Record<
  string,
  { cal: ConcisionCalibration; score: number }
> = {
  "trial-2026-11-20": {
    cal: { papers: 8, meanWordsPerPaper: 422.2, meanNumberBulletsPerPaper: 1.88, meanSubsectionsPresent: 5, papersWithAllFive: 8 },
    score: 1,
  },
  "trial-2026-11-21": {
    cal: { papers: 8, meanWordsPerPaper: 349.4, meanNumberBulletsPerPaper: 1.62, meanSubsectionsPresent: 5, papersWithAllFive: 8 },
    score: 1,
  },
  "trial-2026-11-22": {
    cal: { papers: 8, meanWordsPerPaper: 363.8, meanNumberBulletsPerPaper: 1.62, meanSubsectionsPresent: 5, papersWithAllFive: 8 },
    score: 1,
  },
  "cron-2026-11-20": {
    cal: { papers: 7, meanWordsPerPaper: 1323, meanNumberBulletsPerPaper: 5.29, meanSubsectionsPresent: 5, papersWithAllFive: 7 },
    score: 0.58,
  },
  "cron-2026-11-21": {
    cal: { papers: 6, meanWordsPerPaper: 2003.5, meanNumberBulletsPerPaper: 7, meanSubsectionsPresent: 5, papersWithAllFive: 6 },
    score: 0.58,
  },
  "cron-2026-11-22": {
    cal: { papers: 7, meanWordsPerPaper: 1745.7, meanNumberBulletsPerPaper: 6.14, meanSubsectionsPresent: 5, papersWithAllFive: 7 },
    score: 0.58,
  },
};

for (const [name, expected] of Object.entries(EXPECTED)) {
  const md = fs.readFileSync(path.join(FIXTURES, `${name}.md`), "utf8");
  const { calibration, score } = scoreEdition(md);
  check(
    same(calibration, expected.cal),
    `B ${name}: calibration matches the trial runner ${JSON.stringify(expected.cal)}`,
  );
  check(
    score.score === expected.score,
    `B ${name}: score ${score.score} (length ${score.length}, density ${score.density}, coverage ${score.coverage})`,
  );
  if (name.startsWith("trial-")) {
    check(
      passesConcision(score.score),
      `B ${name}: passes the 0.8 gate (Brandon's verdict: trial wins)`,
    );
  } else {
    check(
      !passesConcision(score.score),
      `B ${name}: fails the 0.8 gate (Brandon's verdict: too verbose)`,
    );
  }
}

// --- C. Parser edges -----------------------------------------------

const SYNTHETIC = `# AI Research Briefing — 2026-11-23 (synthetic)

**Scope note:** one paper, synthetic.

## 1. Test Paper

Something arxiv.org/abs/1234.56789 here.

### Key findings
- 5% better with a baseline.
- no digit here.
- 3 things.

### How it works
- 9 lives.

### How it relates to other work
x

### Insights beyond the paper
x

### Honest limitations
x

## 2. No Link Paper

No arxiv link in this block at all.

### Key findings
- 7 phantoms.
`;

const synth = scoreEdition(SYNTHETIC);
check(
  same(synth.calibration, {
    papers: 1,
    meanWordsPerPaper: 46,
    meanNumberBulletsPerPaper: 2,
    meanSubsectionsPresent: 5,
    papersWithAllFive: 1,
  }),
  "C1 synthetic edition: 1 paper, 46.0 wpp, 2.0 nbpp, 5.0 subsections",
);
check(
  synth.score.score === 0.83,
  "C2 synthetic edition: score 0.83 (thin length 0.5, density 1.0, coverage 1.0)",
);
check(
  passesConcision(synth.score.score),
  "C3 synthetic edition passes the gate at 0.83",
);

throwsWith(
  () => calibrationMetrics("# No papers here\n\nJust prose.\n"),
  /no papers parsed/,
  "C4 edition with no papers throws loudly",
);
throwsWith(
  () => calibrationMetrics(""),
  /no papers parsed/,
  "C5 empty markdown throws loudly",
);

// --- Verdict ---------------------------------------------------------
if (FAILURES.length > 0) {
  console.log(`\nFAIL: ${FAILURES.length} check(s) failed`);
  process.exit(1);
}
console.log("\nPASS: deterministic concision score — bands, real Nov 20-22 editions, parser edges OK:");
