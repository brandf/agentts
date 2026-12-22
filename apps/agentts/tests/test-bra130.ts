#!/usr/bin/env bun
/**
 * Briefing must-read decision measures topic-fit, not consequence
 * (Linear BRA-130).
 *
 * Found by the BRA-124 re-trial round 2 (Nov 18, 2026): even when the
 * day's must-read IS selected, the trial picks the wrong must-read.
 * Read scores that day: LoopZip 2611.22728 = 21, VisHead-Spec
 * 2611.21839 = 16, The Kernel Reality Check 2611.22947 (the cron's
 * must-read) = 16. The old rankScore was
 * `score*10 + min(numbers,5) + (fullText?1:0)`: LoopZip 213,
 * VisHead-Spec 164, KRC 163 — KRC loses the #2 decide-trap slot by
 * ONE point (numbers count 2 vs 3), and the v0 decision model then
 * ratifies the score-ordered leader. Trial must-read: LoopZip.
 *
 * BRA-124 (merged Nov 19) built the semantic judge, so consequence
 * scores now exist — but the must-read mechanism still let the
 * numbers/fullText bonuses (up to 6 points) overturn a consequence
 * point, and the decide trap only ever ratified the leader. This
 * item finishes the job (BRA-130):
 *   - the ranking is consequence-led end to end: combinedScore
 *     orders; numbers and fullText are TIEBREAKS only and can never
 *     overturn a consequence point (workflows/library/
 *     consequence-rank.ts: rankReads / compareReads);
 *   - the decide trap is GONE: the must-read is a deterministic pick
 *     (top of the ranking). The v0 decision model cannot judge
 *     consequence, so the trap was a fake step — the r0 species
 *     (gates always returning true, exec faking success). The
 *     ranking IS the decision. The stale "threshold 50" calibration
 *     goes away with it;
 *   - an unjudged read throws loudly instead of silently falling
 *     back to `score * 10` (the old topic-fit formula).
 *
 * What this proves:
 *   A. Ranking units (direct import of rankReads): the Nov 18
 *      regression — KRC beats LoopZip on the issue's own values,
 *      while the OLD rankScore (mirrored here) picks LoopZip on the
 *      same fixture, proving the fixture reproduces the original
 *      failure; a one-consequence-point gap cannot be overturned by
 *      numbers/fullText (the 81-vs-80 case); tiebreak order is
 *      numbers, then fullText, then id; an unjudged read throws
 *      naming the paper.
 *   B. Fixture grounding (when present at
 *      ~/workspace/bra124-judgments-2026-11-18.json, or
 *      $BRA130_JUDGMENTS): the recorded verdicts say KRC
 *      consequence 8, LoopZip consequence 4 — the regression
 *      fixture's consequence values come from the recorded
 *      verdicts, not from the test author. Skipped with a note if
 *      the fixture is absent.
 *   C. Run-level, CLI + briefing mock adapter (modeled on
 *      test-bra123 §B): a Nov 18 edition run through the real engine
 *      returns mustReadId 2611.90001 — the top combined paper on the
 *      mock fixture (consequence 5 for all, top topic 7.5) — proving
 *      the deterministic pick drives end to end after the trap
 *      removal, and agrees with the old decide-trap outcome on a
 *      fixture where all consequences are equal. (The mock read
 *      passes consequence through like the real worker; if it
 *      dropped it, rankReads would throw and this run would fail.)
 *   D. Source-level: no `decide<` call and no "threshold 50" remain
 *      in daily-ai-briefing.ts; the workflow imports rankReads.
 *
 * Notes, stated plainly:
 * - The Nov 18 fixture's topic scores (KRC 16, LoopZip 21) and
 *   numbers counts (KRC 2, LoopZip 3) are from the BRA-130 issue
 *   text. The fullText values are DERIVED from the issue's
 *   rankScore arithmetic, not recorded data: KRC 163 = 160+2+1, so
 *   fullText true; LoopZip 213 = 210+3+0 with 3 numbers, so
 *   fullText false. The regression holds under either fullText
 *   assignment (KRC combined 96 vs LoopZip 61) — the derivation
 *   only pins the old-score reproduction (163 vs 213) exactly.
 * - The mock run no longer supplies a judgments file (BRA-162): the
 *   workflow omits judgmentsPath from the judge job input when it is
 *   absent, so a mock run with no judgments file reaches the mock
 *   adapter's neutral-5 fixture instead of dying at the trap
 *   boundary with "JsonBoundaryError: $.input.judgmentsPath is
 *   undefined". test-bra162.ts pins the no-judgments run and the
 *   with-judgments trial run. (Section B's real judgments fixture is
 *   unrelated — it is the ranking logic's fixture, not a workaround.)
 * - The §C CLI legs carry full death capture (signal/error/
 *   elapsed, named 900s bound) and retry up to twice (three
 *   attempts total) only on repeated external-SIGKILL signature,
 *   under a fresh per-attempt identity (`-retry`, then `-retry2`)
 *   behind recurrence-raised sustained headroom (BACKLOG rc137
 *   class heading 12531 + [R-cli-leg-empty-stderr-capture]
 *   heading 12391, re-grepped 2026-12-16; closure73 bra130 died
 *   rc1 ok 25 after leg C was external-SIGKILLed at 362,204ms,
 *   waited 4ms for headroom, retried fresh, and was SIGKILLed
 *   again at 155,303ms — retry-once budget exhausted, section rc1
 *   so the run.sh section-rc137 budget never reaches it).
 *
 *   DURABLETS_HOST=<built C host> bun tests/test-bra130.ts
 *   (run.sh sets DURABLETS_HOST and AGENTTS_DURABLETS_DIR and runs
 *   this in tier 1.)
 *   Exit 0 on PASS, 1 on any genuine mismatch, 137 only when the
 *   sole failure cause is kill-class exhaustion (below).
 *
 * Kill-class widening (rc137 class): a §C CLI child externally
 * SIGKILLed on all three attempts (or a headroom refusal) used to
 * exit rc1, bypassing the section-level rc137 staged-headroom
 * retry. Now failure causes are accounted: sole-cause external-
 * SIGKILL exhaustion / headroom refusal exits 137 named KILL-CLASS
 * EXHAUSTION; any genuine FAIL exits 1. Retry headroom is
 * recurrence-raised and sustained (level 1: 2GiB/30s; level 2+:
 * 3GiB floor, 2.5GiB final floor, 60s; 600s bound, dip resets,
 * refusal by name, never below the final floor), and a section
 * attempt >1 (AGENTTS_SECTION_ATTEMPT, fallback identity suffix)
 * starts raised with fresh identities.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { combinedScore, compareReads, rankReads, type RankedRead } from "../workflows/library/consequence-rank";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKDIR = process.env.BRA130_WORKDIR ?? fs.mkdtempSync(path.join(os.tmpdir(), "bra130-"));
fs.mkdirSync(WORKDIR, { recursive: true });
const GOAL_DIR = "/home/hatch/workspace/goals/daily-ai-research-briefing";
const VENV_PYTHON = path.join(GOAL_DIR, "hidden_files", ".venv", "bin", "python");
const WORKFLOW = path.join(ROOT, "workflows", "dogfood", "daily-ai-briefing.ts");
const ADAPTER = path.join(ROOT, "plugins", "briefing", "src", "adapter.ts");
const FIXTURE =
  process.env.BRA130_JUDGMENTS ||
  path.join(os.homedir(), "workspace", "bra124-judgments-2026-11-18.json");

const FAILURES: string[] = [];
// Failure-cause accounting: every FAIL is tagged genuine (an
// assertion about behaviour) or kill-class (a check downstream
// of an external-SIGKILL exhaustion / headroom refusal). Only an
// all-kill-class failure set with a recorded exhaustion may exit
// 137; any genuine FAIL pins exit 1.
type FailureKind = "genuine" | "kill-class";
const FAILURE_KINDS: FailureKind[] = [];
const KILL_CLASS_EXHAUSTIONS: string[] = [];
function fail(msg: string, kind: FailureKind = "genuine"): void {
  console.log(`FAIL: ${msg}`);
  FAILURES.push(msg);
  FAILURE_KINDS.push(kind);
}
function ok(msg: string): void {
  console.log(msg);
}
function check(cond: boolean, msg: string, kind: FailureKind = "genuine"): void {
  if (cond) ok(msg);
  else fail(msg, kind);
}
const KILL_CLASS_EXIT_CODE = 137;
function soleKillClassExitCode(kinds: FailureKind[], exhaustions: number): number {
  return kinds.length > 0 && exhaustions > 0 && kinds.every((k) => k === "kill-class")
    ? KILL_CLASS_EXIT_CODE
    : 1;
}

function mkRead(
  id: string,
  score: number,
  consequence: number | null | undefined,
  nNumbers: number,
  fullText: boolean,
): RankedRead {
  const numbers: string[] = [];
  for (let i = 0; i < nNumbers; i++) numbers.push(`number ${i + 1}`);
  return { id, score, consequence, numbers, fullText };
}

/** The pre-fix rankScore, mirrored exactly (BRA-130 issue text):
 * `score*10 + min(numbers,5) + (fullText?1:0)`. Kept only to prove
 * the regression fixture reproduces the original failure. */
function oldRankScore(r: RankedRead): number {
  return r.score * 10 + Math.min(r.numbers.length, 5) + (r.fullText ? 1 : 0);
}

// ---------------------------------------------------------------- A. ranking units
// Nov 18 regression values (issue text + derived fullText, see the
// header): KRC topic 16, consequence 8, 2 numbers, fullText true;
// LoopZip topic 21, consequence 4, 3 numbers, fullText false.
const KRC = mkRead("2611.22947", 16, 8, 2, true);
const LOOPZIP = mkRead("2611.22728", 21, 4, 3, false);
const LOST = mkRead("2611.21917", 7, 8, 2, true);

check(oldRankScore(KRC) === 163, `A OLD-KRC OK: old rankScore(KRC)=${oldRankScore(KRC)} (want 163, the issue's number)`);
check(oldRankScore(LOOPZIP) === 213, `A OLD-LOOPZIP OK: old rankScore(LoopZip)=${oldRankScore(LOOPZIP)} (want 213, the issue's number)`);
check(oldRankScore(LOOPZIP) > oldRankScore(KRC), `A OLD-FAILS OK: old rule picks LoopZip (${oldRankScore(LOOPZIP)}) over KRC (${oldRankScore(KRC)}) — the fixture reproduces the original failure`);

const rankedNov18 = rankReads([LOOPZIP, KRC, LOST]);
check(rankedNov18[0].id === KRC.id, `A NOV18 OK: rankReads puts KRC first (got ${rankedNov18[0].id})`);
check(rankedNov18[1].id === LOST.id, `A NOV18-2 OK: rankReads puts Lost-Heads second (got ${rankedNov18[1].id})`);
check(rankedNov18[2].id === LOOPZIP.id, `A NOV18-3 OK: rankReads puts LoopZip last (got ${rankedNov18[2].id})`);

// The 81-vs-80 case (brief): a consequence-7 paper with 5 numbers
// and full text must NOT beat a consequence-8 paper with none. The
// comparison is against the REJECTED design — combined score PLUS
// the old bonuses — which scores the seven 81 (75+6) against the
// eight's 80: that is exactly the overturn the tiebreak-only rule
// removes. (The pre-fix rankScore cannot see consequence at all, so
// it is not the comparison here; the old-rule check above already
// pins the original failure.)
function combinedPlusBonuses(r: RankedRead): number {
  return combinedScore(r.score, r.consequence ?? null) + Math.min(r.numbers.length, 5) + (r.fullText ? 1 : 0);
}
const seven = mkRead("2611.90007", 5, 7, 5, true);
const eight = mkRead("2611.90008", 0, 8, 0, false);
check(combinedPlusBonuses(seven) === 81 && combinedPlusBonuses(eight) === 80, `A BONUS-81 OK: bonuses-on-combined scores 81 vs 80 (seven would win — the rejected design)`);
const rankedGap = rankReads([seven, eight]);
check(rankedGap[0].id === eight.id, `A GAP OK: one consequence point cannot be overturned — consequence-8 first (got ${rankedGap[0].id})`);

// Tiebreak order: equal combined -> numbers, then fullText, then id.
const tieNumsA = mkRead("2611.90011", 10, 6, 3, false);
const tieNumsB = mkRead("2611.90012", 10, 6, 1, true);
check(rankReads([tieNumsB, tieNumsA])[0].id === tieNumsA.id, "A TIE-NUMS OK: equal combined, more numbers wins (numbers outrank fullText)");
const tieFtA = mkRead("2611.90013", 10, 6, 2, true);
const tieFtB = mkRead("2611.90014", 10, 6, 2, false);
check(rankReads([tieFtB, tieFtA])[0].id === tieFtA.id, "A TIE-FT OK: equal combined and numbers, fullText wins");
const tieIdA = mkRead("2611.90022", 10, 6, 2, true);
const tieIdB = mkRead("2611.90021", 10, 6, 2, true);
check(rankReads([tieIdA, tieIdB])[0].id === tieIdB.id, "A TIE-ID OK: full tie, lower id first (deterministic)");
check(compareReads(tieIdB, tieIdA) < 0, "A CMP OK: compareReads orders the lower id first");

// Unjudged reads throw loudly, naming the paper — no silent
// topic-fit fallback.
let threwMissing = "";
try {
  rankReads([mkRead("2611.90031", 7, 5, 1, true), mkRead("2611.90032", 21, undefined, 3, false)]);
} catch (e) {
  threwMissing = String(e);
}
check(
  threwMissing.includes("2611.90032") && threwMissing.includes("no consequence"),
  `A THROW-UNDEF OK: unjudged (undefined) read throws naming the paper (got ${JSON.stringify(threwMissing.slice(0, 120))})`,
);
let threwNull = "";
try {
  rankReads([mkRead("2611.90033", 7, null, 1, true)]);
} catch (e) {
  threwNull = String(e);
}
check(
  threwNull.includes("2611.90033") && threwNull.includes("no consequence"),
  `A THROW-NULL OK: unjudged (null) read throws naming the paper (got ${JSON.stringify(threwNull.slice(0, 120))})`,
);
// A one-element array never calls the sort comparator, so the
// validation must live in rankReads itself — this is the case that
// caught the first version (compareReads-only guard, silent pass).
let threwSingle = "";
try {
  rankReads([mkRead("2611.90034", 7, undefined, 1, true)]);
} catch (e) {
  threwSingle = String(e);
}
check(
  threwSingle.includes("2611.90034") && threwSingle.includes("no consequence"),
  `A THROW-SINGLE OK: a lone unjudged read throws naming the paper (got ${JSON.stringify(threwSingle.slice(0, 120))})`,
);

// ---------------------------------------------------------------- B. fixture grounding
if (fs.existsSync(FIXTURE)) {
  const fixture = JSON.parse(fs.readFileSync(FIXTURE, "utf8"));
  const scores = fixture.scores ?? fixture;
  const byId = new Map<string, any>();
  for (const s of scores) byId.set(s.id, s);
  check(byId.get("2611.22947")?.consequence === 8, `B KRC OK: recorded verdict says KRC consequence 8 (got ${byId.get("2611.22947")?.consequence})`);
  check(byId.get("2611.22728")?.consequence === 4, `B LOOPZIP OK: recorded verdict says LoopZip consequence 4 (got ${byId.get("2611.22728")?.consequence})`);
  // Rebuild the regression reads from the recorded consequences +
  // the issue's topic/numbers values; the ranking must pick KRC.
  const krcFromFixture = mkRead("2611.22947", 16, byId.get("2611.22947").consequence, 2, true);
  const loopzipFromFixture = mkRead("2611.22728", 21, byId.get("2611.22728").consequence, 3, false);
  check(
    rankReads([loopzipFromFixture, krcFromFixture])[0].id === "2611.22947",
    "B FIXTURE OK: reads built from the recorded verdicts rank KRC first",
  );
} else {
  ok(`B: SKIP — fixture not present at ${FIXTURE}`);
}

// ---------------------------------------------------------------- C. run-level: CLI + briefing mock adapter
const DURABLETS_HOST = process.env.DURABLETS_HOST;
if (!DURABLETS_HOST) {
  fail("C HOST OK: DURABLETS_HOST is not set — run via run.sh or export it (a built C host)");
  console.log(`\ntest-bra130: ${FAILURES.length + 1} FAILURE(S)`);
  process.exit(1);
}

// The CLI legs run under a named finite bound with full death
// capture: a spawnSync signal kill leaves status null and often
// empty stdout/stderr, so rc alone collapses an external SIGKILL
// (the OOM/load class, BACKLOG heading 12531) into a bare null
// with no evidence — rotation 71 bra130 died exactly that way
// (ok 24/27, empty stderr, signal unrecorded; the capture gap,
// BACKLOG heading 12391). Capture signal+error+elapsed on every
// leg and name them in the failure detail — never a bare rc.
const CLI_TIMEOUT_MS = 900_000;
const CLI_MAX_BUFFER_BYTES = 16 * 1024 * 1024;
// After an external SIGKILL, wait for recurrence-raised sustained
// memory headroom before re-entering — an immediate retry, or one
// at a merely-met floor, re-enters the same episode that killed
// the attempt (closure73: kill at 362,204ms, 4ms headroom wait —
// the 1GiB floor was already met — retry SIGKILLed at 155,303ms).
// Level 1 (first kill, section attempt 1): 2GiB sustained 30s,
// final floor 2GiB. Level 2+ (repeat kill in this section, or
// section attempt >1 — itself recurrence evidence): 3GiB floor,
// 2.5GiB final floor, 60s sustain. Bound 600s; a dip below the
// stage floor resets the sustain clock; expiry refuses the retry
// by name — never proceed below the final floor (the old
// retry-anyway-on-deadline is removed). Refusal/exhaustion is
// kill-class (exit 137 sole-cause), handing the section to the
// section-level retry.
const OOM_RETRY_POLL_MS = 5_000;
const GIB = 1024 * 1024 * 1024;
interface HeadroomRequirement {
  deadlineMs: number;
  floorBytes: number;
  finalFloorBytes: number;
  sustainMs: number;
}
function externalSigkillHeadroom(sigkillRetryIndex: number, sectionAttempt: number): HeadroomRequirement {
  const level = sigkillRetryIndex + Math.max(0, sectionAttempt - 1);
  return level <= 1
    ? { deadlineMs: 600_000, floorBytes: 2 * GIB, finalFloorBytes: 2 * GIB, sustainMs: 30_000 }
    : { deadlineMs: 600_000, floorBytes: 3 * GIB, finalFloorBytes: 2.5 * GIB, sustainMs: 60_000 };
}
// Section attempt (1-based): the section-level rc137 retry
// exports AGENTTS_SECTION_ATTEMPT; the identity suffix (-a2/-a3
// on the workdir) is the fallback when the env marker is absent.
// Bogus values degrade to 1, never crash the section; capped 3.
function sectionAttemptFrom(envValue: string | undefined, suffix: string): number {
  const fromEnv = Number.parseInt(envValue ?? "", 10);
  const fromSuffix = suffix.startsWith("-a") ? Number.parseInt(suffix.slice(2), 10) : 1;
  const attempt = Math.max(
    Number.isFinite(fromEnv) && fromEnv >= 1 ? fromEnv : 1,
    Number.isFinite(fromSuffix) && fromSuffix >= 1 ? fromSuffix : 1,
  );
  return Math.min(attempt, 3);
}
const ATTEMPT_SUFFIX = (() => {
  const m = path.basename(WORKDIR).match(/(-a\d+)$/);
  return m ? m[1] : "";
})();
const SECTION_ATTEMPT = sectionAttemptFrom(process.env.AGENTTS_SECTION_ATTEMPT, ATTEMPT_SUFFIX);
// Fresh identities across section attempts: attempt 1 keeps the
// historical names; attempt >1 namespaces the per-attempt paths
// (-aN before -retry/-retry2).
const IDENTITY_SUFFIX = SECTION_ATTEMPT > 1 ? `-a${SECTION_ATTEMPT}` : "";
if (SECTION_ATTEMPT > 1) {
  console.log(`bra130: section attempt ${SECTION_ATTEMPT} — external-SIGKILL retry headroom starts at the recurrence-raised requirement, identities namespaced ${IDENTITY_SUFFIX}`);
}
// Fresh identity per attempt, suffix applied exactly once (the
// bra132 double-suffix trap: reads must use the attempt's paths
// verbatim, never re-suffix an already-suffixed name).
const ATTEMPT_SUFFIXES = ["", "-retry", "-retry2"] as const;

interface CliResult {
  rc: number;
  out: string;
  err: string;
  signal: string | null;
  error: string | null;
  timeoutMs: number;
  elapsedMs: number;
}
function cliFailureDetail(r: CliResult): string {
  const tail = (s: string): string => {
    const t = s.trim().split("\n").slice(-2).join(" | ").slice(0, 200);
    return t.length ? t : "(empty)";
  };
  return (
    `rc ${r.rc}, bound ${r.timeoutMs}ms, elapsed ${r.elapsedMs}ms, ` +
    `signal ${r.signal ?? "none"}, error ${r.error ?? "none"}, ` +
    `stdout tail: ${tail(r.out)}, stderr tail: ${tail(r.err)}`
  );
}
// External-kill signature: SIGKILL, no spawn error, elapsed
// strictly inside the bound — the kernel/load kill. Bound expiry
// (SIGTERM + ETIMEDOUT), spawn-error SIGKILL, SIGKILL at/after the
// bound, plain nonzero exit, and clean exit never retry, so
// wedges and real failures are not masked.
function isExternalSigkill(r: CliResult): boolean {
  return r.rc !== 0 && r.signal === "SIGKILL" && r.error === null && r.elapsedMs < r.timeoutMs;
}
function availableMemoryBytes(): number {
  try {
    const m = fs.readFileSync("/proc/meminfo", "utf8").match(/^MemAvailable:\s+(\d+)\s+kB/m);
    if (m) return Number(m[1]) * 1024;
  } catch {
    // fall through to os.freemem()
  }
  return os.freemem();
}
interface HeadroomResult { waitedMs: number; met: boolean; floorBytes: number }
function waitForMemoryHeadroom(
  req: HeadroomRequirement,
  opts?: { available?: () => number; pollMs?: number },
): HeadroomResult {
  const available = opts?.available ?? availableMemoryBytes;
  const pollMs = opts?.pollMs ?? OOM_RETRY_POLL_MS;
  const started = Date.now();
  // Stages descend floor -> final floor only; never below final.
  const floors = req.floorBytes > req.finalFloorBytes
    ? [req.floorBytes, req.finalFloorBytes]
    : [req.finalFloorBytes];
  const perStage = Math.max(1, Math.ceil(req.deadlineMs / floors.length));
  for (const floorBytes of floors) {
    const stageStart = Date.now();
    // The floor must hold continuously for sustainMs; any dip
    // resets the clock — a met floor inside a killing episode is
    // not evidence the episode ended.
    let sustainedSince: number | null = null;
    for (;;) {
      const now = Date.now();
      if (available() >= floorBytes) {
        if (sustainedSince === null) sustainedSince = now;
        if (now - sustainedSince >= req.sustainMs) {
          return { waitedMs: now - started, met: true, floorBytes };
        }
      } else {
        sustainedSince = null;
      }
      if (now - stageStart >= perStage) break;
      Atomics.wait(
        new Int32Array(new SharedArrayBuffer(4)), 0, 0,
        Math.min(pollMs, Math.max(1, perStage - (now - stageStart))),
      );
    }
  }
  return { waitedMs: Date.now() - started, met: false, floorBytes: floors[floors.length - 1] };
}

// Shared capture/retry helper for every CLI leg in this file:
// up to three attempts, retrying ONLY on the external-SIGKILL
// signature (a repeated kill earns the second retry; any
// non-SIGKILL result — pass, plain failure, bound expiry, spawn
// error — stops immediately, so real failures are never masked
// or re-entered). Each retry first waits for recurrence-raised
// sustained headroom (level 1 2GiB/30s, level 2+ 3GiB floor /
// 2.5GiB final / 60s, 600s bound) and runs under the next fresh
// attempt suffix. Headroom refusal and budget exhaustion are
// recorded kill-class and named with every kill, in order.
interface RetryOutcome<T> {
  value: T;
  kills: CliResult[];
  attempts: number;
  killClass: boolean;
}
function killSummary(kills: CliResult[]): string {
  return kills.map((k, i) => `kill ${i + 1} (${cliFailureDetail(k)})`).join("; ");
}
// Section-wide external-SIGKILL count: a repeat kill on a later
// leg is recurrence evidence and raises that leg's headroom.
let sectionSigkills = 0;
function runWithSigkillRetries<T>(
  label: string,
  attempt: (suffix: string) => T,
  resultOf: (value: T) => CliResult,
  wait: (req: HeadroomRequirement) => HeadroomResult = (req) => waitForMemoryHeadroom(req),
  log: (msg: string) => void = (msg) => console.log(msg),
): RetryOutcome<T> {
  const kills: CliResult[] = [];
  for (let i = 0; i < ATTEMPT_SUFFIXES.length; i++) {
    const value = attempt(ATTEMPT_SUFFIXES[i]);
    const result = resultOf(value);
    if (!isExternalSigkill(result)) return { value, kills, attempts: i + 1, killClass: false };
    kills.push(result);
    sectionSigkills++;
    if (i === ATTEMPT_SUFFIXES.length - 1) {
      KILL_CLASS_EXHAUSTIONS.push(
        `${label} external-SIGKILL budget exhausted (${ATTEMPT_SUFFIXES.length} attempts); all kills: ${killSummary(kills)}`,
      );
      log(`${label} RETRY: attempt ${i + 1} external SIGKILL — retry budget exhausted (${ATTEMPT_SUFFIXES.length} attempts); all kills: ${killSummary(kills)}`);
      return { value, kills, attempts: i + 1, killClass: true };
    }
    const headroom = externalSigkillHeadroom(sectionSigkills, SECTION_ATTEMPT);
    log(
      `${label} RETRY: attempt ${i + 1} external SIGKILL (${cliFailureDetail(result)}); ` +
        `waiting for sustained memory headroom (floor ${headroom.floorBytes}B, final floor ${headroom.finalFloorBytes}B, sustain ${headroom.sustainMs}ms, bound ${headroom.deadlineMs}ms), ` +
        `then retry ${i + 1} under fresh identity "${ATTEMPT_SUFFIXES[i + 1]}"`,
    );
    const waited = wait(headroom);
    if (!waited.met) {
      KILL_CLASS_EXHAUSTIONS.push(
        `${label} headroom refusal after external SIGKILL (final floor ${waited.floorBytes}B sustained ${headroom.sustainMs}ms not met within ${headroom.deadlineMs}ms; kills so far: ${killSummary(kills)})`,
      );
      log(`${label} RETRY: headroom refusal — final floor ${waited.floorBytes}B sustained ${headroom.sustainMs}ms not met within bound ${headroom.deadlineMs}ms (waited ${waited.waitedMs}ms, available ${availableMemoryBytes()} bytes); retry refused below floor, leg fails by name`);
      return { value, kills, attempts: i + 1, killClass: true };
    }
    log(`${label} RETRY: waited ${waited.waitedMs}ms for headroom (floor met ${waited.floorBytes}B sustained ${headroom.sustainMs}ms); re-running`);
  }
  throw new Error("unreachable: retry loop always returns");
}

// Hostile: the classifier retries the external SIGKILL only —
// every neighbouring death is pinned — and the failure detail
// names signal/error/elapsed/tails, never a bare rc.
{
  const base: CliResult = { rc: 1, out: "out-tail", err: "err-tail", signal: "SIGKILL", error: null, timeoutMs: CLI_TIMEOUT_MS, elapsedMs: 196_000 };
  const detail = cliFailureDetail(base);
  check(
    isExternalSigkill(base) &&
      !isExternalSigkill({ ...base, signal: "SIGTERM", error: "ETIMEDOUT: timed out", elapsedMs: CLI_TIMEOUT_MS }) &&
      !isExternalSigkill({ ...base, error: "ENOENT: spawn failed" }) &&
      !isExternalSigkill({ ...base, elapsedMs: CLI_TIMEOUT_MS }) &&
      !isExternalSigkill({ ...base, signal: null }) &&
      !isExternalSigkill({ ...base, rc: 0 }) &&
      Number.isFinite(CLI_TIMEOUT_MS) && CLI_TIMEOUT_MS >= 900_000 &&
      detail.includes("SIGKILL") && detail.includes("elapsed 196000ms") &&
      detail.includes("out-tail") && detail.includes("err-tail"),
    `C CAPTURE OK: classifier retries external SIGKILL only, detail names signal/elapsed/tails (got ${detail})`,
  );
}

// One CLI attempt under a fresh per-attempt identity: state dir,
// scratch dir, and input file are all attempt-namespaced, so a
// retry never reuses a settled/partial state dir (rotation 71
// triage-1 identity lesson). The runId stays CLI-generated
// (unique per submit) — no fixed runId to collide on a section
// re-run either.
// No judgmentsPath (BRA-162): the mock run needs none — the mock
// judge fixture answers neutral 5 for every paper, and the workflow
// omits the key from the judge job input when it is absent.
interface CliAttempt {
  result: CliResult;
  stateDir: string;
}
// Attempt identity paths: the suffix is applied exactly once,
// here. Every later read (queue.json, result re-read) uses these
// paths verbatim — re-suffixing an already-suffixed path is the
// bra132 double-suffix defect (invisible under "", deterministic
// failure under "-retry"/"-retry2").
function attemptPaths(suffix: string): { scratch: string; stateDir: string; inputPath: string } {
  return {
    scratch: path.join(WORKDIR, `scratch${IDENTITY_SUFFIX}${suffix}`),
    stateDir: path.join(WORKDIR, `state${IDENTITY_SUFFIX}${suffix}`),
    inputPath: path.join(WORKDIR, `input${IDENTITY_SUFFIX}${suffix}.json`),
  };
}
// Guarded queue read under an attempt's state dir, verbatim: a
// missing/corrupt queue is a named FAIL upstream, never a crash.
function readDoneEntry(stateDir: string): any {
  let queue: any[] = [];
  try {
    queue = JSON.parse(fs.readFileSync(path.join(stateDir, "queue.json"), "utf8"));
  } catch {
    queue = [];
  }
  return [...queue].reverse().find((e) => e?.status === "done");
}
function cliAttempt(suffix: string): CliAttempt {
  const { scratch, stateDir, inputPath } = attemptPaths(suffix);
  fs.writeFileSync(
    inputPath,
    JSON.stringify({
      dateLabel: "Wednesday, November 18, 2026",
      editionDate: "2026-11-18",
      mock: true,
      readCount: 5,
      scratchDir: scratch,
      selectCount: 5,
      venvPython: VENV_PYTHON,
      windowDays: 7,
    }),
  );
  const started = Date.now();
  const r = spawnSync(
    BUN,
    [
      path.join(ROOT, "src", "cli.ts"),
      "run",
      WORKFLOW,
      "--adapter",
      "briefing",
      "--input-file",
      inputPath,
      "--state-dir",
      stateDir,
      "--wait",
    ],
    {
      encoding: "utf8",
      env: { ...process.env, AGENTTS_BRIEFING_MOCK: "1", DURABLETS_HOST },
      cwd: ROOT,
      timeout: CLI_TIMEOUT_MS,
      maxBuffer: CLI_MAX_BUFFER_BYTES,
    },
  );
  return {
    stateDir,
    result: {
      rc: r.status ?? 1,
      out: r.stdout ?? "",
      err: r.stderr ?? "",
      signal: r.signal ?? null,
      error: r.error ? `${(r.error as NodeJS.ErrnoException).code ?? "error"}: ${r.error.message}` : null,
      timeoutMs: CLI_TIMEOUT_MS,
      elapsedMs: Date.now() - started,
    },
  };
}
// Hostile: the retry budget itself, driven through the real
// helper with scripted deaths — kill,kill,pass succeeds on the
// third attempt under "-retry2" behind the recurrence-raised
// sustained gates; a triple kill exhausts naming all three
// kills; a non-SIGKILL result never retries (first attempt or
// after a kill). Identity paths carry each suffix exactly once
// (no double-suffix; attempt 1 identities unchanged, attempt >1
// namespaced -aN before the retry suffix).
{
  const kill = (elapsedMs: number): CliResult => ({ rc: 1, out: "", err: "", signal: "SIGKILL", error: null, timeoutMs: CLI_TIMEOUT_MS, elapsedMs });
  const pass: CliResult = { rc: 0, out: "{}", err: "", signal: null, error: null, timeoutMs: CLI_TIMEOUT_MS, elapsedMs: 1_000 };
  const plainFail: CliResult = { rc: 1, out: "", err: "boom", signal: null, error: null, timeoutMs: CLI_TIMEOUT_MS, elapsedMs: 2_000 };
  const scripted = (results: CliResult[]) => {
    const suffixes: string[] = [];
    const waits: HeadroomRequirement[] = [];
    const logs: string[] = [];
    const outcome = runWithSigkillRetries<CliResult>(
      "C HOSTILE",
      (suffix) => {
        suffixes.push(suffix);
        return results[suffixes.length - 1];
      },
      (r) => r,
      (req) => {
        waits.push(req);
        return { waitedMs: 0, met: true, floorBytes: req.floorBytes };
      },
      (msg) => logs.push(msg),
    );
    return { outcome, suffixes, waits, logs: logs.join("\n") };
  };
  const kkp = scripted([kill(362_204), kill(155_303), pass]);
  const kkk = scripted([kill(111_000), kill(222_000), kill(333_000)]);
  const nf = scripted([plainFail]);
  const knf = scripted([kill(111_000), plainFail]);
  const paths = ATTEMPT_SUFFIXES.map((s) => attemptPaths(s));
  const gate1 = externalSigkillHeadroom(1, SECTION_ATTEMPT);
  const gate2 = externalSigkillHeadroom(2, SECTION_ATTEMPT);
  check(
    kkp.outcome.value.rc === 0 && kkp.outcome.attempts === 3 && kkp.outcome.kills.length === 2 &&
      JSON.stringify(kkp.suffixes) === JSON.stringify(["", "-retry", "-retry2"]) &&
      JSON.stringify(kkp.waits.map((w) => [w.deadlineMs, w.floorBytes, w.finalFloorBytes, w.sustainMs])) ===
        JSON.stringify([
          [gate1.deadlineMs, gate1.floorBytes, gate1.finalFloorBytes, gate1.sustainMs],
          [gate2.deadlineMs, gate2.floorBytes, gate2.finalFloorBytes, gate2.sustainMs],
        ]) &&
      kkk.outcome.attempts === 3 && kkk.outcome.kills.length === 3 &&
      kkk.logs.includes("elapsed 111000ms") && kkk.logs.includes("elapsed 222000ms") && kkk.logs.includes("elapsed 333000ms") &&
      kkk.logs.includes("retry budget exhausted") &&
      nf.outcome.attempts === 1 && nf.waits.length === 0 &&
      knf.outcome.attempts === 2 && knf.waits.length === 1 &&
      JSON.stringify(paths.map((p) => path.basename(p.stateDir))) ===
        JSON.stringify([`state${IDENTITY_SUFFIX}`, `state${IDENTITY_SUFFIX}-retry`, `state${IDENTITY_SUFFIX}-retry2`]) &&
      JSON.stringify(paths.map((p) => path.basename(p.scratch))) ===
        JSON.stringify([`scratch${IDENTITY_SUFFIX}`, `scratch${IDENTITY_SUFFIX}-retry`, `scratch${IDENTITY_SUFFIX}-retry2`]) &&
      JSON.stringify(paths.map((p) => path.basename(p.inputPath))) ===
        JSON.stringify([`input${IDENTITY_SUFFIX}.json`, `input${IDENTITY_SUFFIX}-retry.json`, `input${IDENTITY_SUFFIX}-retry2.json`]),
    `C RETRY2 OK: kill,kill,pass succeeds on attempt 3 (-retry2, recurrence-raised sustained headroom gates floor ${gate1.floorBytes}B/${gate1.sustainMs}ms -> ${gate2.floorBytes}B/${gate2.sustainMs}ms, final floor ${gate2.finalFloorBytes}B, bound ${gate2.deadlineMs}ms); triple kill exhausts naming all kills; non-SIGKILL never retries; suffixes applied exactly once (kkp attempts ${kkp.outcome.attempts}, kkk kills ${kkk.outcome.kills.length}, nf attempts ${nf.outcome.attempts}, knf attempts ${knf.outcome.attempts})`,
  );
  // Scripted deaths above are not section recurrence evidence and
  // their scripted exhaustion must not arm the 137 exit.
  sectionSigkills = 0;
  KILL_CLASS_EXHAUSTIONS.length = 0;
}

// The CLI run leg: up to three attempts under fresh identities
// ("", "-retry", "-retry2"), second retry only on a repeated
// external SIGKILL. The winning attempt's stateDir is carried
// verbatim into the cross-shift re-read below.
const cliOutcome = runWithSigkillRetries("C", cliAttempt, (a) => a.result);
const attempt = cliOutcome.value;
const cliRun = attempt.result;
const cliKind: FailureKind = cliOutcome.killClass ? "kill-class" : "genuine";
check(
  cliRun.rc === 0,
  `C RC OK: CLI mock run exits 0 (${cliFailureDetail(cliRun)}${cliOutcome.kills.length ? `; prior kills: ${killSummary(cliOutcome.kills)}` : ""})`,
  cliKind,
);
let result: any = null;
if (cliRun.rc === 0) {
  const out = cliRun.out;
  const jsonText = out.slice(out.indexOf("{"), out.lastIndexOf("}") + 1);
  try {
    result = JSON.parse(jsonText);
  } catch {
    fail(`C JSON OK: CLI stdout parses as the result JSON (got ${JSON.stringify(out.slice(0, 200))})`, cliKind);
  }
}
if (result) {
  // Mock fixture: consequence 5 for all 7 papers, topic scores
  // 7.5 down to 4.5 — top combined is 2611.90001 at 57.5.
  check(result.mustReadId === "2611.90001", `C MUSTREAD OK: mock run must-read is 2611.90001 (got ${result.mustReadId})`, cliKind);
  check(result.paperCount === 5, `C COUNT OK: mock run paperCount is 5 (got ${result.paperCount})`, cliKind);
  check(
    JSON.stringify(result.selectedIds) === JSON.stringify(["2611.90001", "2611.90002", "2611.90003", "2611.90004", "2611.90005"]),
    `C SELECTED OK: selectedIds are the top 5 by combined (got ${JSON.stringify(result.selectedIds)})`,
    cliKind,
  );
  // Cross-shift: a fresh CLI process re-reads the finished run
  // from durable state and agrees on the must-read — state
  // carried across processes, not this process's memory. The
  // runId is read back from the winning attempt's queue.json
  // (guarded: a missing/corrupt queue is a named FAIL, never a
  // crash), under the attempt's stateDir verbatim — whatever
  // suffix won ("", "-retry", "-retry2"), never re-suffixed.
  // The re-read leg is read-only/idempotent, so it carries the
  // same capture/retry budget as the run leg (systemic within
  // the file): each attempt is a fresh process against the same
  // stateDir/runId — suffixing the stateDir here would read a
  // different, empty state (the double-suffix trap).
  const done = readDoneEntry(attempt.stateDir);
  const rereadOnce = (): CliResult => {
    const started = Date.now();
    const r2 = done
      ? spawnSync(BUN, [path.join(ROOT, "src", "cli.ts"), "result", done.runId, "--state-dir", attempt.stateDir], {
          encoding: "utf8",
          env: { ...process.env, DURABLETS_HOST },
          cwd: ROOT,
          timeout: CLI_TIMEOUT_MS,
          maxBuffer: CLI_MAX_BUFFER_BYTES,
        })
      : null;
    return {
      rc: r2?.status ?? 1,
      out: r2?.stdout ?? "",
      err: r2?.stderr ?? "",
      signal: r2?.signal ?? null,
      error: r2?.error ? `${(r2.error as NodeJS.ErrnoException).code ?? "error"}: ${r2.error.message}` : null,
      timeoutMs: CLI_TIMEOUT_MS,
      elapsedMs: Date.now() - started,
    };
  };
  const parseMustRead = (r: CliResult): any => {
    try {
      return JSON.parse(r.out.slice(r.out.indexOf("{"), r.out.lastIndexOf("}") + 1));
    } catch {
      return null;
    }
  };
  const rereadOutcome = runWithSigkillRetries("C CROSS-SHIFT", () => rereadOnce(), (r) => r);
  const reread = rereadOutcome.value;
  const out2 = parseMustRead(reread);
  check(
    done !== undefined && reread.rc === 0 && out2?.mustReadId === "2611.90001",
    `C CROSS-SHIFT OK: fresh result process re-reads done run from durable state (${path.basename(attempt.stateDir)}), must-read agrees (${cliFailureDetail(reread)}${rereadOutcome.kills.length ? `; prior kills: ${killSummary(rereadOutcome.kills)}` : ""})`,
    rereadOutcome.killClass && done !== undefined ? "kill-class" : "genuine",
  );
  // Cross-shift, second shift: another fresh process re-reads
  // the same carried state and still agrees, and the queue read
  // itself is pinned under a non-empty "-retry2" identity — a
  // done entry planted in a state-retry2 dir is found by the
  // same verbatim read (no double-suffix path is consulted).
  const probeStateDir = path.join(WORKDIR, "identity-probe", "state-retry2");
  let probeDone: any = undefined;
  try {
    fs.mkdirSync(probeStateDir, { recursive: true });
    fs.writeFileSync(
      path.join(probeStateDir, "queue.json"),
      JSON.stringify([{ runId: "bra130-probe-done", status: "done" }]),
    );
    probeDone = readDoneEntry(probeStateDir);
  } catch {
    probeDone = undefined;
  }
  const reread2Outcome = runWithSigkillRetries("C CROSS-SHIFT2", () => rereadOnce(), (r) => r);
  const reread2 = reread2Outcome.value;
  const out3 = parseMustRead(reread2);
  check(
    done !== undefined && reread2.rc === 0 && out3?.mustReadId === "2611.90001" &&
      probeDone?.runId === "bra130-probe-done",
    `C CROSS-SHIFT2 OK: second fresh result process re-reads carried state and agrees; queue read pinned under state-retry2 identity (probe runId ${probeDone?.runId ?? "none"}, ${cliFailureDetail(reread2)}${reread2Outcome.kills.length ? `; prior kills: ${killSummary(reread2Outcome.kills)}` : ""})`,
    reread2Outcome.killClass && done !== undefined && probeDone?.runId === "bra130-probe-done" ? "kill-class" : "genuine",
  );
}

// ---------------------------------------------------------------- D. source checks
const workflowSrc = fs.readFileSync(WORKFLOW, "utf8");
check(!workflowSrc.includes("decide<"), "D NODECIDE OK: no decide< call remains in daily-ai-briefing.ts");
check(!workflowSrc.includes("threshold 50"), "D NOTHRESH OK: no 'threshold 50' remains in daily-ai-briefing.ts");
check(workflowSrc.includes("rankReads"), "D RANKREADS OK: the workflow imports/uses rankReads");
check(
  workflowSrc.includes("const mustReadId = selected[0].id;"),
  "D DETERMINISTIC OK: the must-read is the deterministic top of the ranking",
);
const adapterSrc = fs.readFileSync(ADAPTER, "utf8");
check(
  adapterSrc.includes("consequence: typeof p.consequence === \"number\" ? p.consequence : undefined,"),
  "D MOCK OK: the mock read fixture passes consequence through like the real worker",
);

// Kill-class hostile + cross-shift (+2): sole-cause exhaustion
// exits 137, any genuine FAIL exits 1; recurrence raises the
// sustained headroom; section attempt >1 starts raised with fresh
// identities; sustain resets on a dip; a below-final-floor
// availability refuses by name instead of re-entering.
{
  const firstKill = externalSigkillHeadroom(1, 1);
  const repeatKill = externalSigkillHeadroom(2, 1);
  const instant = waitForMemoryHeadroom(
    { ...firstKill, deadlineMs: 5_000, sustainMs: 40 },
    { available: () => firstKill.floorBytes, pollMs: 1 },
  );
  check(
    soleKillClassExitCode(["kill-class", "kill-class"], 1) === KILL_CLASS_EXIT_CODE &&
      soleKillClassExitCode(["kill-class", "genuine"], 1) === 1 &&
      soleKillClassExitCode(["genuine"], 0) === 1 &&
      soleKillClassExitCode(["kill-class"], 0) === 1 &&
      soleKillClassExitCode([], 1) === 1 &&
      firstKill.floorBytes === 2 * GIB && firstKill.finalFloorBytes === 2 * GIB &&
      firstKill.sustainMs === 30_000 && firstKill.deadlineMs === 600_000 &&
      repeatKill.floorBytes === 3 * GIB && repeatKill.finalFloorBytes === 2.5 * GIB &&
      repeatKill.sustainMs === 60_000 && repeatKill.deadlineMs === 600_000 &&
      instant.met && instant.waitedMs >= 35,
    `KILLCLASS HOSTILE OK: sole-cause kill-class exhaustion exits ${KILL_CLASS_EXIT_CODE}, any genuine FAIL exits 1; repeat kill raises headroom ${firstKill.floorBytes}B/${firstKill.sustainMs}ms sustain -> ${repeatKill.floorBytes}B/${repeatKill.sustainMs}ms sustain (final floor ${repeatKill.finalFloorBytes}B), met floor still waits the sustain window (waited ${instant.waitedMs}ms)`,
  );
  let reads = 0;
  const dipped = waitForMemoryHeadroom(
    { ...repeatKill, deadlineMs: 5_000, sustainMs: 40 },
    { available: () => (++reads === 3 ? 0 : repeatKill.floorBytes), pollMs: 1 },
  );
  const belowFinal = waitForMemoryHeadroom(
    { ...repeatKill, deadlineMs: 30, sustainMs: 5 },
    { available: () => 2_210_082_816, pollMs: 1 },
  );
  check(
    sectionAttemptFrom("2", "") === 2 &&
      sectionAttemptFrom(undefined, "-a3") === 3 &&
      sectionAttemptFrom("bogus", "") === 1 &&
      sectionAttemptFrom("9", "") === 3 &&
      externalSigkillHeadroom(1, 2).floorBytes === repeatKill.floorBytes &&
      externalSigkillHeadroom(1, 2).sustainMs === repeatKill.sustainMs &&
      path.basename(attemptPaths("-retry").stateDir) === `state${IDENTITY_SUFFIX}-retry` &&
      dipped.met && dipped.waitedMs >= 35 &&
      !belowFinal.met && belowFinal.floorBytes === repeatKill.finalFloorBytes,
    `KILLCLASS CROSS-SHIFT OK: section attempt >1 starts raised (env/suffix, bogus -> 1, capped 3), retry identity fresh (${path.basename(attemptPaths("-retry").stateDir)}), sustain resets on dip then passes (waited ${dipped.waitedMs}ms), available 2210082816B refuses at raised final floor ${belowFinal.floorBytes}B`,
  );
}

// ---------------------------------------------------------------- verdict
if (FAILURES.length > 0) {
  const exitCode = soleKillClassExitCode(FAILURE_KINDS, KILL_CLASS_EXHAUSTIONS.length);
  console.log(`\ntest-bra130: ${FAILURES.length} FAILURE(S)`);
  if (exitCode === KILL_CLASS_EXIT_CODE) {
    console.log(
      `KILL-CLASS EXHAUSTION: sole failure cause is ${KILL_CLASS_EXHAUSTIONS.join(" ;; ")}; ` +
        `no genuine FAIL assertion — exiting ${KILL_CLASS_EXIT_CODE} for the section-level staged-headroom retry`,
    );
  }
  process.exit(exitCode);
}
console.log("\nPASS bra130 briefing must-read consequence-led (Nov 18 regression: KRC beats LoopZip; one consequence point cannot be overturned; tiebreaks numbers/fullText/id; unjudged reads throw; CLI mock run must-read 2611.90001; decide trap + threshold 50 gone)");
