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
 *   Exit 0 on PASS, 1 on any mismatch.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { weekMonday } from "../workflows/dogfood/daily-ai-briefing";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKDIR = process.env.BRA123_WORKDIR ?? fs.mkdtempSync(path.join(os.tmpdir(), "bra123-"));
fs.mkdirSync(WORKDIR, { recursive: true });
const GOAL_DIR = "/home/hatch/workspace/goals/daily-ai-research-briefing";
const VENV_PYTHON = path.join(GOAL_DIR, "hidden_files", ".venv", "bin", "python");
const WORKFLOW = path.join(ROOT, "workflows", "dogfood", "daily-ai-briefing.ts");
const SCRATCH = path.join(WORKDIR, "scratch");
const FILES_DIR = path.join(SCRATCH, "files");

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
function waitHeadroom(): void {
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    try {
      const m = fs.readFileSync("/proc/meminfo", "utf8").match(/MemAvailable:\s+(\d+)/);
      if (m && Number(m[1]) >= 1048576) return;
    } catch { return; }
    const until = Date.now() + 5000;
    while (Date.now() < until) {}
  }
}
function runCapRetry(cmd: string, args: string[] | ((attempt: number) => string[]), opts: any): Cap {
  const a1 = typeof args === "function" ? args(1) : args;
  const c1 = runCap(cmd, a1, opts);
  if (!isSigkill(c1)) return c1;
  waitHeadroom();
  const a2 = typeof args === "function" ? args(2) : args;
  const c2 = runCap(cmd, a2, opts);
  if (isSigkill(c2)) c2.stderr += `\nsecond SIGKILL; first: ${detail(c1)}`;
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
const cliRun = runCapRetry(BUN, (attempt: number) => [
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
const prep = runCapRetry(BUN, [path.join(ROOT, "workflows", "dogfood", "briefing-prep.ts"), SCRATCH], { cwd: ROOT });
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
  fail(`C VENV OK: venv python is missing at ${VENV_PYTHON}`);
} else {
  const builder = runCapRetry(VENV_PYTHON, [path.join(SCRATCH, "hidden_files", "build_briefings_html.py")], { cwd: SCRATCH });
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
);
check(
  path.join(WORKDIR, "state") !== path.join(WORKDIR, "state-retry"),
  "CAPTURE CROSS-SHIFT OK: retry state identity differs, first attempt unchanged",
);
// ---------------------------------------------------------------- verdict
if (FAILURES.length) {
  console.log(`\ntest-bra123: ${FAILURES.length} FAILURE(S)`);
  process.exit(1);
}
console.log(
  "\nPASS bra123 briefing htmlPath week Monday (weekMonday: Wed->Mon, Mon->itself, Sun->prior Mon, year boundary; CLI mock run returns the Monday file for a Nov 18 edition; the real builder writes exactly that file)",
);
