#!/usr/bin/env bun
/**
 * daily-ai-briefing returned htmlPath doesn't match the week file
 * (Linear BRA-123).
 *
 * The workflow's WriteResult.htmlPath was computed as
 * `ai-briefings-week-<editionDate>.html`, but the weekly builder
 * names the page by the Monday of the edition's week. For the Nov 18,
 * 2026 trial edition the workflow returned
 * `htmlPath: .../ai-briefings-week-2026-11-18.html` while the file on
 * disk is `ai-briefings-week-2026-11-16.html` (Nov 16 is the Monday).
 * The markdown, meta.json and index paths in the same result were
 * correct; only htmlPath pointed at a file that does not exist.
 *
 * The fix (option (a) from the brief): compute the Monday in the
 * workflow — exported `weekMonday(dateStr)` in
 * workflows/dogfood/daily-ai-briefing.ts — and use it for both the
 * `week page` print and the returned htmlPath (one shared const, so
 * the two cannot disagree). Option (b) — return the builder's actual
 * output path — was rejected: the builder prints only a summary line,
 * so it would mean changing the live cron builder's stdout contract.
 * Drift risk: if the builder's week rule ever changes, weekMonday
 * must change with it — section C pins the builder's current rule.
 *
 * What this proves:
 *   A. The Monday helper, called directly: Wed Nov 18 -> Mon Nov 16,
 *      Mon Nov 16 -> itself, Sun Nov 22 -> Mon Nov 16, Mon Nov 23 ->
 *      itself, Tue Nov 17 -> Mon Nov 16, Sun Nov 15 -> Mon Nov 9,
 *      Thu Jan 1 2026 -> Mon Dec 29 2025 (year boundary); and the
 *      workflow source uses one shared const for the print and the
 *      return, with the old edition-date computation gone.
 *      (Correction to the brief: it called Nov 17 "Mon of the next
 *      week" — Nov 17, 2026 is a Tuesday; the next Monday is Nov 23.
 *      Weekdays verified with `date -d`.)
 *   B. Run-level, CLI + briefing mock adapter: a Nov 18 edition run
 *      through the real engine returns
 *      htmlPath .../files/ai-briefings-week-2026-11-16.html — the
 *      Monday file, not the edition-date file — with the other
 *      returned paths unchanged.
 *   C. Builder reality: the real builder, run against a scratch dir
 *      holding a Nov 18 markdown edition, writes
 *      ai-briefings-week-2026-11-16.html (and no -11-18 file) — so
 *      the path section B returns is the file that exists after a
 *      real run. Section C materializes the edition into the SAME
 *      scratch dir section B's run used, then asserts the returned
 *      htmlPath exists on disk.
 *
 * Notes, stated plainly:
 * - The mock run no longer supplies a judgments file (BRA-162): the
 *   workflow omits judgmentsPath from the judge job input when it is
 *   absent, so a mock run with no judgments file reaches the mock
 *   adapter's neutral-5 fixture instead of dying at the trap
 *   boundary with "JsonBoundaryError: $.input.judgmentsPath is
 *   undefined". test-bra162.ts pins the no-judgments run and the
 *   with-judgments trial run.
 * - The workflow's `print` calls do not surface in the CLI --wait
 *   output (verified: stdout is the result JSON only), so the print
 *   line is asserted at the source level in A (one shared const) —
 *   not at runtime.
 * - The builder check uses the live goal dir's builder/CSS/venv
 *   (briefing-prep.ts hardcodes the same path); read-only.
 *
 *   DURABLETS_HOST=<built C host> bun tests/test-bra123.ts
 *   (run.sh sets DURABLETS_HOST and AGENTTS_DURABLETS_DIR and runs
 *   this in tier 1.)
 *   Exit 0 on PASS, 1 on any genuine mismatch, 137 only when the
 *   sole failure cause is kill-class exhaustion (below).
 *
 * Kill-class widening (rc137 class): a §B/§C child externally
 * SIGKILLed on both attempts (or a headroom refusal) used to exit
 * rc1, bypassing the section-level rc137 staged-headroom retry —
 * and waitHeadroom was void on expiry, proceeding below its 1GiB
 * floor. Now failure causes are accounted: sole-cause external-
 * SIGKILL exhaustion / headroom refusal exits 137 named KILL-CLASS
 * EXHAUSTION; any genuine FAIL exits 1. Retry headroom is
 * recurrence-raised and sustained (level 1: 2GiB/30s; level 2+:
 * 3GiB floor, 2.5GiB final floor, 60s; 600s bound, dip resets,
 * refusal by name, never below the final floor), and a section
 * attempt >1 (AGENTTS_SECTION_ATTEMPT, fallback identity suffix)
 * starts raised under a fresh namespaced workdir.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { weekMonday } from "../workflows/dogfood/daily-ai-briefing";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const BASE_WORKDIR = process.env.BRA123_WORKDIR ?? fs.mkdtempSync(path.join(os.tmpdir(), "bra123-"));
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
  const m = path.basename(BASE_WORKDIR).match(/(-a\d+)$/);
  return m ? m[1] : "";
})();
const SECTION_ATTEMPT = sectionAttemptFrom(process.env.AGENTTS_SECTION_ATTEMPT, ATTEMPT_SUFFIX);
// Fresh identities across section attempts: attempt 1 keeps the
// historical workdir; attempt >1 namespaces it (-aN), so a killed
// attempt's state/scratch is quarantined, never resumed blindly
// by the section retry (run.sh reuses the same scratch).
function identitySuffixFor(attempt: number): string {
  return attempt > 1 ? `-a${attempt}` : "";
}
const IDENTITY_SUFFIX = identitySuffixFor(SECTION_ATTEMPT);
const WORKDIR = IDENTITY_SUFFIX && !BASE_WORKDIR.endsWith(IDENTITY_SUFFIX)
  ? `${BASE_WORKDIR}${IDENTITY_SUFFIX}`
  : BASE_WORKDIR;
if (SECTION_ATTEMPT > 1) {
  console.log(`bra123: section attempt ${SECTION_ATTEMPT} — external-SIGKILL retry headroom starts at the recurrence-raised requirement, workdir namespaced ${IDENTITY_SUFFIX}`);
}
fs.mkdirSync(WORKDIR, { recursive: true });
const GOAL_DIR = "/home/hatch/workspace/goals/daily-ai-research-briefing";
const VENV_PYTHON = path.join(GOAL_DIR, "hidden_files", ".venv", "bin", "python");
const WORKFLOW = path.join(ROOT, "workflows", "dogfood", "daily-ai-briefing.ts");
const SCRATCH = path.join(WORKDIR, "scratch");
const FILES_DIR = path.join(SCRATCH, "files");

const FAILURES: string[] = [];
// Failure-cause accounting: every FAIL is tagged genuine (an
// assertion about behaviour) or kill-class (a check downstream
// of an external-SIGKILL exhaustion / headroom refusal in the
// same flow). Only an all-kill-class failure set with a recorded
// exhaustion may exit 137; any genuine FAIL pins exit 1.
type FailureKind = "genuine" | "kill-class";
const FAILURE_KINDS: FailureKind[] = [];
const KILL_CLASS_EXHAUSTIONS: string[] = [];
// Scoped per flow (§B run, §C builder): set when a leg of the
// current flow exhausts kill-class, reset at each flow entry, so
// downstream checks of THAT flow tag kill-class while a later
// independent flow stays genuine.
let killClassFlow = false;
function fail(msg: string, kind?: FailureKind): void {
  console.log(`FAIL: ${msg}`);
  FAILURES.push(msg);
  FAILURE_KINDS.push(kind ?? (killClassFlow ? "kill-class" : "genuine"));
}
function ok(msg: string): void {
  console.log(msg);
}
function check(cond: boolean, msg: string, kind?: FailureKind): void {
  if (cond) ok(msg);
  else fail(msg, kind);
}
const KILL_CLASS_EXIT_CODE = 137;
function soleKillClassExitCode(kinds: FailureKind[], exhaustions: number): number {
  return kinds.length > 0 && exhaustions > 0 && kinds.every((k) => k === "kill-class")
    ? KILL_CLASS_EXIT_CODE
    : 1;
}
// A harness throw is one more failure, tagged kill-class only
// when it lands inside the same flow's kill-class cascade;
// sole-cause accounting then decides 137 vs 1 exactly as for a
// failed check. Pure, so the hostile check can prove every
// combination without mutating the live accounting.
function harnessThrowExitCode(
  kinds: FailureKind[],
  exhaustions: number,
  inKillClassFlow: boolean,
): number {
  return soleKillClassExitCode(
    [...kinds, inKillClassFlow ? "kill-class" : "genuine"],
    exhaustions,
  );
}
process.on("uncaughtException", (e) => {
  const exitCode = harnessThrowExitCode(FAILURE_KINDS, KILL_CLASS_EXHAUSTIONS.length, killClassFlow);
  console.error(`FAIL: test-bra123 harness threw: ${e instanceof Error ? e.message : String(e)}`);
  if (exitCode === KILL_CLASS_EXIT_CODE) {
    console.log(
      `KILL-CLASS EXHAUSTION: sole failure cause is ${KILL_CLASS_EXHAUSTIONS.join(" ;; ")}; ` +
        `no genuine FAIL assertion — exiting ${KILL_CLASS_EXIT_CODE} for the section-level staged-headroom retry`,
    );
  }
  process.exit(exitCode);
});
const CLI_TIMEOUT_MS = 900_000;
type Cap = { status: number | null; signal: string | null; error: string; elapsed: number; stdout: string; stderr: string };
function isSigkill(c: Cap): boolean {
  return c.status !== 0 && c.signal === "SIGKILL" && !c.error && c.elapsed < CLI_TIMEOUT_MS;
}
function detail(c: Cap): string {
  return `status=${c.status} signal=${c.signal} error=${c.error || "-"} elapsed=${c.elapsed}ms stdoutTail=${c.stdout.trim().slice(-120)} stderrTail=${c.stderr.trim().slice(-200)}`;
}
function runCap(cmd: string, args: string[], opts: any): Cap {
  const t0 = Date.now();
  const r = spawnSync(cmd, args, { encoding: "utf8", timeout: CLI_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024, ...opts });
  return { status: r.status, signal: r.signal, error: r.error ? String(r.error.message ?? r.error) : "", elapsed: Date.now() - t0, stdout: String(r.stdout ?? ""), stderr: String(r.stderr ?? "") };
}
// After an external SIGKILL, wait for recurrence-raised
// sustained memory headroom before re-entering — an immediate
// retry, or one at a merely-met floor, re-enters the same episode
// that killed the attempt. Level 1 (first kill, section attempt
// 1): 2GiB sustained 30s, final floor 2GiB. Level 2+ (repeat kill
// in this section, or section attempt >1 — itself recurrence
// evidence): 3GiB floor, 2.5GiB final floor, 60s sustain. Bound
// 600s; a dip below the stage floor resets the sustain clock;
// expiry refuses the retry by name — never proceed below the
// final floor (the old void waitHeadroom proceeded below 1GiB on
// expiry). Refusal/exhaustion is kill-class (exit 137 sole-cause),
// handing the section to the section-level retry.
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
// Section-wide external-SIGKILL count: a repeat kill on a later
// leg is recurrence evidence and raises that leg's headroom.
let sectionSigkills = 0;
// Retry exactly once, only on the external-SIGKILL signature,
// behind recurrence-raised sustained headroom. A second SIGKILL
// exhausts the budget naming both kills; a headroom refusal
// returns the killed attempt without re-entering below the final
// floor. Both record kill-class exhaustion.
function runCapRetry(label: string, cmd: string, args: string[] | ((attempt: number) => string[]), opts: any): Cap {
  const a1 = typeof args === "function" ? args(1) : args;
  const c1 = runCap(cmd, a1, opts);
  if (!isSigkill(c1)) return c1;
  sectionSigkills++;
  const headroom = externalSigkillHeadroom(sectionSigkills, SECTION_ATTEMPT);
  console.log(
    `${label} RETRY: external SIGKILL (${detail(c1)}); ` +
      `waiting for sustained memory headroom (floor ${headroom.floorBytes}B, final floor ${headroom.finalFloorBytes}B, sustain ${headroom.sustainMs}ms, bound ${headroom.deadlineMs}ms), then one retry`,
  );
  const waited = waitForMemoryHeadroom(headroom);
  if (!waited.met) {
    KILL_CLASS_EXHAUSTIONS.push(
      `${label} headroom refusal after external SIGKILL (final floor ${waited.floorBytes}B sustained ${headroom.sustainMs}ms not met within ${headroom.deadlineMs}ms; first kill ${detail(c1)})`,
    );
    console.log(`${label} RETRY: headroom refusal — final floor ${waited.floorBytes}B sustained ${headroom.sustainMs}ms not met within bound ${headroom.deadlineMs}ms (waited ${waited.waitedMs}ms, available ${availableMemoryBytes()} bytes); retry refused below floor, leg fails by name`);
    killClassFlow = true;
    c1.stderr += `\nheadroom refusal: retry refused below final floor ${waited.floorBytes}B; first: ${detail(c1)}`;
    return c1;
  }
  console.log(`${label} RETRY: waited ${waited.waitedMs}ms for headroom (floor met ${waited.floorBytes}B sustained ${headroom.sustainMs}ms); re-running`);
  const a2 = typeof args === "function" ? args(2) : args;
  const c2 = runCap(cmd, a2, opts);
  if (isSigkill(c2)) {
    sectionSigkills++;
    KILL_CLASS_EXHAUSTIONS.push(
      `${label} external-SIGKILL budget exhausted (2 attempts); kill 1 (${detail(c1)}); kill 2 (${detail(c2)})`,
    );
    killClassFlow = true;
    c2.stderr += `\nsecond SIGKILL; first: ${detail(c1)}`;
  } else if (c2.status === 0) {
    c2.stderr += `\nrecovered after external SIGKILL on first attempt: ${detail(c1)}`;
  }
  return c2;
}

// ---------------------------------------------------------------- A. weekMonday
check(weekMonday("2026-11-18") === "2026-11-16", `A WED OK: weekMonday(2026-11-18 Wed) = ${weekMonday("2026-11-18")} (want 2026-11-16)`);
check(weekMonday("2026-11-16") === "2026-11-16", `A MON OK: weekMonday(2026-11-16 Mon) = ${weekMonday("2026-11-16")} (want 2026-11-16)`);
check(weekMonday("2026-11-22") === "2026-11-16", `A SUN OK: weekMonday(2026-11-22 Sun) = ${weekMonday("2026-11-22")} (want 2026-11-16)`);
check(weekMonday("2026-11-23") === "2026-11-23", `A NEXTMON OK: weekMonday(2026-11-23 Mon) = ${weekMonday("2026-11-23")} (want 2026-11-23)`);
check(weekMonday("2026-11-17") === "2026-11-16", `A TUE OK: weekMonday(2026-11-17 Tue) = ${weekMonday("2026-11-17")} (want 2026-11-16, not 2026-11-17 — the brief's case corrected)`);
check(weekMonday("2026-11-15") === "2026-11-09", `A PREVSUN OK: weekMonday(2026-11-15 Sun) = ${weekMonday("2026-11-15")} (want 2026-11-09)`);
check(weekMonday("2026-01-01") === "2025-12-29", `A YEAR OK: weekMonday(2026-01-01 Thu) = ${weekMonday("2026-01-01")} (want 2025-12-29, year boundary)`);

// The print and the return share one const — assert the source says so,
// and that the old edition-date computation is gone entirely.
const workflowSrc = fs.readFileSync(WORKFLOW, "utf8");
check(
  workflowSrc.includes("print(`week page: ${weekHtml}`)"),
  "A PRINT OK: the week-page print uses the shared weekHtml const",
);
check(
  workflowSrc.includes("htmlPath: weekHtml,"),
  "A RETURN OK: the returned htmlPath is the shared weekHtml const",
);
check(
  !workflowSrc.includes("ai-briefings-week-${EDITION_DATE}"),
  "A GONE OK: no ai-briefings-week-<editionDate> computation remains in the workflow",
);

// ---------------------------------------------------------------- B. run-level: CLI + briefing mock adapter
const DURABLETS_HOST = process.env.DURABLETS_HOST;
if (!DURABLETS_HOST) {
  fail("B HOST OK: DURABLETS_HOST is not set — run via run.sh or export it (a built C host)");
  console.log("\ntest-bra123: 1 FAILURE(S)");
  process.exit(1);
}
// No judgmentsPath (BRA-162): the mock run needs none — the mock
// judge fixture answers neutral 5 for every paper, and the workflow
// omits the key from the judge job input when it is absent.
const inputPath = path.join(WORKDIR, "input.json");
fs.writeFileSync(
  inputPath,
  JSON.stringify({
    dateLabel: "Wednesday, November 18, 2026",
    editionDate: "2026-11-18",
    mock: true,
    readCount: 5,
    scratchDir: SCRATCH,
    selectCount: 5,
    venvPython: VENV_PYTHON,
    windowDays: 7,
  }),
);
killClassFlow = false;
const cliRun = runCapRetry("B", BUN, (attempt: number) => [
    path.join(ROOT, "src", "cli.ts"), "run", WORKFLOW, "--adapter", "briefing",
    "--input-file", inputPath, "--state-dir",
    path.join(WORKDIR, attempt === 1 ? "state" : "state-retry"), "--wait",
  ], { env: { ...process.env, AGENTTS_BRIEFING_MOCK: "1", DURABLETS_HOST }, cwd: ROOT });
check(cliRun.status === 0, `B RC OK: CLI mock run exits 0 (${detail(cliRun)})`);
let result: any = null;
if (cliRun.status === 0) {
  const out = cliRun.stdout ?? "";
  const jsonText = out.slice(out.indexOf("{"), out.lastIndexOf("}") + 1);
  try {
    result = JSON.parse(jsonText);
  } catch {
    fail(`B JSON OK: CLI stdout parses as the result JSON (got ${JSON.stringify(out.slice(0, 200))})`);
  }
}
if (result) {
  check(result.editionDate === "2026-11-18", `B DATE OK: result editionDate is 2026-11-18 (got ${result.editionDate})`);
  check(
    result.htmlPath === `${FILES_DIR}/ai-briefings-week-2026-11-16.html`,
    `B HTML OK: htmlPath is the Monday file (got ${result.htmlPath})`,
  );
  check(
    !String(result.htmlPath ?? "").includes("2026-11-18"),
    "B NOTEDITION OK: htmlPath does not contain the edition date",
  );
  check(
    result.markdownPath === `${FILES_DIR}/ai-briefing-2026-11-18/2026-11-18-ai-research-briefing.md`,
    `B MD OK: markdownPath unchanged (got ${result.markdownPath})`,
  );
  check(
    result.indexPath === `${FILES_DIR}/ai-briefings.html`,
    `B INDEX OK: indexPath unchanged (got ${result.indexPath})`,
  );
}

// ---------------------------------------------------------------- C. builder reality
// Materialize the edition the mock run pretended to write, into the
// SAME scratch dir, then run the REAL builder and check the file the
// workflow returned exists.
killClassFlow = false;
const prep = runCapRetry("C PREP", BUN, [path.join(ROOT, "workflows", "dogfood", "briefing-prep.ts"), SCRATCH], { cwd: ROOT });
check(prep.status === 0, `C PREP OK: briefing-prep populates scratch (${detail(prep)})`);
const editionDir = path.join(FILES_DIR, "ai-briefing-2026-11-18");
fs.mkdirSync(editionDir, { recursive: true });
fs.writeFileSync(
  path.join(editionDir, "2026-11-18-ai-research-briefing.md"),
  [
    "# AI Research Briefing — Wednesday, November 18, 2026",
    "",
    "**TEST EDITION — produced by the AgentTS briefing workflow.**",
    "",
    "---",
    "",
    "## 1. Mock paper on quantization and attention",
    "",
    "**arXiv: [2611.90001](https://arxiv.org/abs/2611.90001)** · Mock Author · Submitted 2026-11-16",
    "",
    "**Why it matters:** Mock abstract.",
    "",
    "### Key findings",
    "",
    "- Mock result 42% vs baseline 40%, a 2 point gain.",
    "",
  ].join("\n"),
);
if (!fs.existsSync(VENV_PYTHON)) {
  fail(`C VENV OK: venv python is missing at ${VENV_PYTHON}`, "genuine");
} else {
  const builder = runCapRetry("C BUILD", VENV_PYTHON, [path.join(SCRATCH, "hidden_files", "build_briefings_html.py")], { cwd: SCRATCH });
  check(builder.status === 0, `C BUILD OK: real builder exits 0 (${detail(builder)})`);
}
const weekFile = path.join(FILES_DIR, "ai-briefings-week-2026-11-16.html");
const wrongFile = path.join(FILES_DIR, "ai-briefings-week-2026-11-18.html");
check(fs.existsSync(weekFile), `C MONDAY OK: builder wrote ${weekFile}`);
check(!fs.existsSync(wrongFile), `C NOEDITION OK: builder wrote no ${wrongFile}`);
check(
  fs.existsSync(weekFile) && fs.readFileSync(weekFile, "utf8").includes('id="day-2026-11-18"'),
  "C ANCHOR OK: the week file contains the Nov 18 day section",
);
check(fs.existsSync(path.join(FILES_DIR, "ai-briefings.html")), "C INDEXFILE OK: the builder rebuilt ai-briefings.html");
if (result) {
  check(
    fs.existsSync(result.htmlPath),
    `C EXISTS OK: the returned htmlPath exists on disk after the builder ran (got ${result.htmlPath})`,
  );
}

// Hostile + cross-shift +2
check(
  isSigkill({ status: null, signal: "SIGKILL", error: "", elapsed: 1000, stdout: "", stderr: "" }) &&
  !isSigkill({ status: 1, signal: null, error: "", elapsed: 1000, stdout: "", stderr: "" }) &&
  !isSigkill({ status: null, signal: "SIGKILL", error: "spawn", elapsed: 1000, stdout: "", stderr: "" }) &&
  !isSigkill({ status: null, signal: "SIGKILL", error: "", elapsed: CLI_TIMEOUT_MS, stdout: "", stderr: "" }) &&
  detail({ status: null, signal: "SIGKILL", error: "", elapsed: 5, stdout: "o", stderr: "e" }).includes("signal=SIGKILL"),
  "CAPTURE OK: hostile — classifier pins SIGKILL only, detail names signal/elapsed/tails",
  "genuine",
);
check(
  path.join(WORKDIR, "state") !== path.join(WORKDIR, "state-retry"),
  "CAPTURE CROSS-SHIFT OK: retry state identity differs, first attempt unchanged",
  "genuine",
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
      harnessThrowExitCode(["kill-class"], 1, true) === KILL_CLASS_EXIT_CODE &&
      harnessThrowExitCode([], 1, true) === KILL_CLASS_EXIT_CODE &&
      harnessThrowExitCode(["kill-class"], 1, false) === 1 &&
      harnessThrowExitCode(["genuine"], 1, true) === 1 &&
      harnessThrowExitCode([], 0, false) === 1 &&
      firstKill.floorBytes === 2 * GIB && firstKill.finalFloorBytes === 2 * GIB &&
      firstKill.sustainMs === 30_000 && firstKill.deadlineMs === 600_000 &&
      repeatKill.floorBytes === 3 * GIB && repeatKill.finalFloorBytes === 2.5 * GIB &&
      repeatKill.sustainMs === 60_000 && repeatKill.deadlineMs === 600_000 &&
      instant.met && instant.waitedMs >= 35,
    `KILLCLASS HOSTILE OK: sole-cause kill-class exhaustion exits ${KILL_CLASS_EXIT_CODE} including a harness throw downstream of it, any genuine FAIL or throw exits 1; repeat kill raises headroom ${firstKill.floorBytes}B/${firstKill.sustainMs}ms sustain -> ${repeatKill.floorBytes}B/${repeatKill.sustainMs}ms sustain (final floor ${repeatKill.finalFloorBytes}B), met floor still waits the sustain window (waited ${instant.waitedMs}ms)`,
    "genuine",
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
      identitySuffixFor(1) === "" && identitySuffixFor(2) === "-a2" &&
      dipped.met && dipped.waitedMs >= 35 &&
      !belowFinal.met && belowFinal.floorBytes === repeatKill.finalFloorBytes,
    `KILLCLASS CROSS-SHIFT OK: section attempt >1 starts raised (env/suffix, bogus -> 1, capped 3) under fresh identity ${identitySuffixFor(2)}, sustain resets on dip then passes (waited ${dipped.waitedMs}ms), available 2210082816B refuses at raised final floor ${belowFinal.floorBytes}B`,
    "genuine",
  );
}

// ---------------------------------------------------------------- verdict
if (FAILURES.length) {
  const exitCode = soleKillClassExitCode(FAILURE_KINDS, KILL_CLASS_EXHAUSTIONS.length);
  console.log(`\ntest-bra123: ${FAILURES.length} FAILURE(S)`);
  if (exitCode === KILL_CLASS_EXIT_CODE) {
    console.log(
      `KILL-CLASS EXHAUSTION: sole failure cause is ${KILL_CLASS_EXHAUSTIONS.join(" ;; ")}; ` +
        `no genuine FAIL assertion — exiting ${KILL_CLASS_EXIT_CODE} for the section-level staged-headroom retry`,
    );
  }
  process.exit(exitCode);
}
console.log(
  "\nPASS bra123 briefing htmlPath week Monday (weekMonday: Wed->Mon, Mon->itself, Sun->prior Mon, year boundary; CLI mock run returns the Monday file for a Nov 18 edition; the real builder writes exactly that file)",
);
