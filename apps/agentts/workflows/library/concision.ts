// concision — the deterministic concision score, the morning-report
// rubric (v0.3) gate's rubric leg.
//
// v0.3 retired the stem-presence mean (the v0 keyword score) as the
// gate's rubric leg: it mechanically rewarded verbosity (the Nov 20-22
// cron editions score v0 0.36 while Brandon prefers the concise trial
// editions 3 of 3). The replacement is this score: the mean of three
// 0-1 components — length (words per paper), number density
// (number-bearing bullets per paper), and subsection coverage (mean
// subsections present out of five) — threshold 0.8 (unchanged).
//
// This module is the canonical implementation. The trial runner
// (~/workspace/bra111-trial-runner.py: concision_score, over the
// calibration metrics in bra111-compare.py) is a Python port of it;
// the two agree exactly on all six Nov 20-22 editions (trials 1.00,
// crons 0.58), pinned by tests/test-bra111-concision.ts.
//
// Pure functions, no traps: the trial runner and the regression test
// import this directly. The band table is the runner's own
// calibration, verified against the six Nov 20-22 editions — not a
// fresh judgment: the bands are forgiving at the margins (3-5 nbpp
// still passes at 0.92 with length and coverage at 1.0) and a
// too-thin edition (wpp < 200, nbpp 0) scores 0.50 and fails —
// concision is not thinness.
//
// Calibration reference (rubric v0.3): Nov 20-22 trial ~350-420
// words/paper + ~1.6-1.9 number-bullets/paper passes; Nov 20-22 cron
// ~1,300-2,000 + ~5.3-7.0 fails on verbosity.

/** The gate threshold: an edition passes the rubric leg at >= 0.8. */
export const CONCISION_THRESHOLD = 0.8;

/** The five subsections every paper carries (rubric P1). */
export const CONCISION_SECTIONS = [
  "Key findings",
  "How it works",
  "How it relates to other work",
  "Insights beyond the paper",
  "Honest limitations",
] as const;

/** One paper's block of an edition, split out of the markdown. */
export interface ConcisionPaper {
  /** arXiv id (e.g. "2611.21608"). */
  id: string;
  /** The "## N. <title>" line, without the marker. */
  title: string;
  /** The paper's whole block, title line included. */
  block: string;
}

/** The calibration metrics for one edition. */
export interface ConcisionCalibration {
  papers: number;
  meanWordsPerPaper: number;
  meanNumberBulletsPerPaper: number;
  meanSubsectionsPresent: number;
  papersWithAllFive: number;
}

/** The deterministic concision score for one edition. */
export interface ConcisionScore {
  /** Mean of length, density, coverage, rounded to 2dp. */
  score: number;
  length: number;
  density: number;
  /** Mean subsections present / 5, rounded to 2dp. */
  coverage: number;
}

/**
 * Round half-to-even (Python's round()) to the given decimals. The
 * calibration means can land exactly on a .x5 boundary (e.g. a mean
 * of 422.25 words/paper over 8 papers), where JS Math.round would
 * round half-up and disagree with the Python trial runner. No
 * half-to-even tie can occur in the final score itself (its inputs
 * are quarter-steps plus coverage in 0.002 steps), but the same
 * helper is used there for one rounding rule everywhere.
 */
export function roundHalfEven(value: number, digits: number): number {
  const factor = 10 ** digits;
  const scaled = value * factor;
  const floor = Math.floor(scaled);
  const diff = scaled - floor;
  if (diff > 0.5) return (floor + 1) / factor;
  if (diff < 0.5) return floor / factor;
  // Exactly halfway: round to the even neighbour.
  return (floor % 2 === 0 ? floor : floor + 1) / factor;
}

/**
 * Split edition markdown into per-paper blocks: {id: {title, block}}.
 * A block starts at a "## N. " heading; a paper counts only when its
 * block carries an arxiv.org/abs/<id> link — a heading without one is
 * not a paper (front matter, scope note, cut list). Mirrors
 * bra111-compare.py papers_of exactly, including the title line
 * staying inside the block (it counts toward the word count).
 */
export function papersOf(text: string): Map<string, ConcisionPaper> {
  const out = new Map<string, ConcisionPaper>();
  const parts = text.split(/\n## \d+\. /);
  for (const part of parts.slice(1)) {
    const title = part.split("\n", 1)[0].trim();
    const m = /arxiv\.org\/abs\/(\d{4}\.\d{4,5})/.exec(part);
    if (!m) continue;
    out.set(m[1], { id: m[1], title, block: part });
  }
  return out;
}

/** Whether the named "### <section>" heading occurs in the block. */
export function sectionPresent(block: string, name: string): boolean {
  return block.includes(`### ${name}`);
}

/**
 * Number-bearing bullet lines in the Key findings section: lines
 * starting with "- " that contain a digit. Only the Key findings
 * section counts — a number in How it works or Honest limitations
 * is not a number-bearing finding.
 */
export function numberBullets(block: string): number {
  const m = /### Key findings\n([\s\S]*?)(?:\n### |$)/.exec(block);
  if (!m) return 0;
  return m[1]
    .split("\n")
    .filter((line) => line.startsWith("- ") && /\d/.test(line)).length;
}

/** Words in a block: whitespace-split token count, as the runner does. */
export function words(block: string): number {
  const trimmed = block.trim();
  if (trimmed === "") return 0;
  return trimmed.split(/\s+/).length;
}

/**
 * The rubric's calibration, deterministically: mean words/paper,
 * mean number-bearing findings bullets/paper, and the five-subsection
 * coverage. Throws when no paper parses — an edition with no papers
 * has no calibration, and scoring it would silently pass or fail a
 * non-edition.
 */
export function calibrationMetrics(markdown: string): ConcisionCalibration {
  const papers = papersOf(markdown);
  if (papers.size === 0) {
    throw new Error("concision: no papers parsed from edition markdown");
  }
  const blocks = [...papers.values()].map((p) => p.block);
  const wordCounts = blocks.map((b) => words(b));
  const bulletCounts = blocks.map((b) => numberBullets(b));
  const coverageCounts = blocks.map(
    (b) =>
      CONCISION_SECTIONS.filter((s) => sectionPresent(b, s)).length,
  );
  const mean = (xs: number[]) =>
    xs.reduce((a, b) => a + b, 0) / xs.length;
  return {
    papers: papers.size,
    meanWordsPerPaper: roundHalfEven(mean(wordCounts), 1),
    meanNumberBulletsPerPaper: roundHalfEven(mean(bulletCounts), 2),
    meanSubsectionsPresent: roundHalfEven(mean(coverageCounts), 2),
    papersWithAllFive: coverageCounts.filter((c) => c === 5).length,
  };
}

function lengthComponent(wpp: number): number {
  if (300 <= wpp && wpp <= 500) return 1.0;
  if ((200 <= wpp && wpp < 300) || (500 < wpp && wpp <= 800)) return 0.75;
  if (800 < wpp && wpp <= 1200) return 0.5;
  if (wpp > 1200) return 0.25;
  return 0.5; // wpp < 200: too thin, not concise
}

function densityComponent(nbpp: number): number {
  if (1 <= nbpp && nbpp <= 3) return 1.0;
  if (3 < nbpp && nbpp <= 5) return 0.75;
  if (5 < nbpp && nbpp <= 7) return 0.5;
  if (nbpp > 7) return 0.25;
  return 0.0; // nbpp == 0 (and 0 < nbpp < 1): no numbers at all
}

/**
 * The deterministic concision score: mean of the length,
 * number-density, and subsection-coverage components, each 0-1.
 * Replaces the retired v0 stem-presence mean. Threshold 0.8
 * (CONCISION_THRESHOLD, unchanged).
 */
export function concisionScore(cal: ConcisionCalibration): ConcisionScore {
  const length = lengthComponent(cal.meanWordsPerPaper);
  const density = densityComponent(cal.meanNumberBulletsPerPaper);
  const coverage = roundHalfEven(cal.meanSubsectionsPresent / 5, 2);
  return {
    score: roundHalfEven((length + density + coverage) / 3, 2),
    length,
    density,
    coverage,
  };
}

/** Whether a score passes the gate's rubric leg (>= 0.8). */
export function passesConcision(score: number): boolean {
  return score >= CONCISION_THRESHOLD;
}

/** Score an edition's markdown in one call: calibration + score. */
export function scoreEdition(markdown: string): {
  calibration: ConcisionCalibration;
  score: ConcisionScore;
} {
  const calibration = calibrationMetrics(markdown);
  return { calibration, score: concisionScore(calibration) };
}
