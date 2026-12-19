#!/usr/bin/env bun
/**
 * Tests for the workflow-driven test-suite runner (Linear BRA-164).
 *
 * The suite used to run only from run.sh's bash section loop. BRA-164
 * moves the loop into the run-tests workflow
 * (workflows/library/run-tests.ts): the engine owns the loop, retry,
 * report, and resume; run.sh keeps only the leaf (`run.sh --bash
 * --only <slug>` per section). This test proves the new driver end to end:
 *
 *   A. The inventory check passes (suite-inventory.json agrees with
 *      run.sh's section definitions on slug + tier).
 *   B. `agentts check` passes on run-tests.ts (first-run gate).
 *   C. `parseSectionOutput` unit checks: pass / test-failure /
 *      crash-no-verdict / empty-exit-0 / the bash " OK:" counting rule.
 *   D. A live 2-section chunk (bra101 + bra103) through the CLI on
 *      direct, with the workflow's per-section OK counts cross-checked
 *      against a bash leaf run of bra103 (same rule, same count).
 *   E. A bogus-slug retry probe: `run.sh --bash --only nosuch` fails loudly
 *      with no verdict, so the workflow retries it 3 times and records
 *      it failed — never retried as a test failure, never passed.
 *   F. Progress-aware dispatch ([R-progress-aware-resume]): a section
 *      already green in the resume dir (latest progress row rc 0
 *      ok > 0 + .done marker agreeing) is not dispatched again on a
 *      re-drive; a torn/disagreeing record (hostile) is dispatched;
 *      a cross-shift resume dir seeded with one green section runs
 *      only the unfinished remainder. parseResumeGreen units too.
 *
 * Notes, stated plainly:
 * - A throwaway worker server runs on a random port and
 *   AGENTTS_WORKER_SERVER points at it before any submit: a
 *   Host's notifyEvent posts to the default port 18741 otherwise
 *   — the production server — and test events must never land
 *   there (BRA-133).
 * - The live chunk's leaf calls are real `run.sh --bash --only <slug>`
 *   invocations through the direct adapter's exec trap, so they
 *   need the same env run.sh itself needs: DQUICKTS (the C host
 *   build) and TMPDIR, inherited from this process, plus
 *   DURABLETS_HOST / AGENTTS_DURABLETS_DIR (set by run.sh).
 * - The bogus-slug probe depends on run.sh failing loudly on an
 *   unknown --only slug (BRA-164: the startup validation) — a
 *   typo'd --only used to silently run 0 sections and PASS.
 *
 *   DURABLETS_HOST=<built C host> AGENTTS_DURABLETS_DIR=<durablets>
 *   DQUICKTS=$HOME/workspace/dquickts-build-minimal
 *   bun tests/test-bra164.ts
 *   (run.sh sets DURABLETS_HOST and AGENTTS_DURABLETS_DIR and runs
 *   this in tier 1.)
 *   Exit 0 on PASS, 1 on any mismatch.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { spawn, type Subprocess } from "bun";
import { spawnSync } from "node:child_process";
import { parseSectionOutput, parseResumeGreen } from "../workflows/library/run-tests";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const RUN_TESTS = path.join(ROOT, "workflows", "library", "run-tests.ts");
const WORKDIR = process.env.BRA164_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "bra164-"));
fs.mkdirSync(WORKDIR, { recursive: true });
const STATE_DIR = path.join(WORKDIR, "state");
fs.mkdirSync(STATE_DIR, { recursive: true });
const PORT = 21000 + Math.floor(Math.random() * 8000);
const SERVER_URL = `http://127.0.0.1:${PORT}`;
// Point this process's notifyEvent (and every CLI subprocess's) at
// the TEST server: the default port is the production server.
process.env.AGENTTS_WORKER_SERVER = SERVER_URL;

const BUN = "/opt/hatch-image/bin/bun";
const RUN_D = "run-bra164-chunk";
const RUN_E = "run-bra164-bogus";
const RUN_F1 = "run-bra164-resume-all";
const RUN_F2 = "run-bra164-resume-partial";
const RUN_F3 = "run-bra164-resume-hostile";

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
const sleep = (ms: number): Promise<void> => Bun.sleep(ms);

function cli(args: string[]): { rc: number; out: string; err: string } {
  const r = spawnSync(BUN, [path.join(ROOT, "src", "cli.ts"), ...args], {
    encoding: "utf8",
    cwd: ROOT,
    env: { ...process.env },
  });
  return { rc: r.status ?? 1, out: r.stdout ?? "", err: r.stderr ?? "" };
}

let server: Subprocess | null = null;
async function startServer(): Promise<void> {
  server = spawn([BUN, path.join(ROOT, "src", "agentts-worker.ts"), "--state-dir", STATE_DIR, "--port", String(PORT)], {
    stdout: "ignore",
    stderr: "ignore",
    env: { ...process.env },
  });
  const deadline = Date.now() + 10_000;
  for (;;) {
    try {
      const res = await fetch(`${SERVER_URL}/health`);
      if (res.ok) return;
    } catch { /* not up yet */ }
    if (Date.now() > deadline) throw new Error("bra164 server did not come up");
    await sleep(50);
  }
}
async function stopServer(): Promise<void> {
  if (!server) return;
  const s = server;
  server = null;
  try {
    s.kill(9);
  } catch { /* already dead */ }
  await s.exited;
}

/** Drive one run-tests input through the CLI (submit + queue run +
 * result) and return the parsed result JSON, or null on a CLI failure
 * (the failure is already recorded as a check). */
function driveRun(runId: string, input: unknown): Record<string, any> | null {
  const inputFile = path.join(WORKDIR, `input-${runId}.json`);
  fs.writeFileSync(inputFile, JSON.stringify(input));
  const sub = cli([
    "run", RUN_TESTS,
    "--run-id", runId,
    "--input-file", inputFile,
    "--state-dir", STATE_DIR,
    "--adapter", "direct", "--clock", "real", "--gates", "hold",
  ]);
  check(sub.rc === 0, `SUBMIT OK: CLI run exits 0 for ${runId} (got ${sub.rc}: ${(sub.out + sub.err).slice(0, 200)})`);
  check(sub.out.includes(`RUN ${runId}`), `SUBMIT OK: submit prints RUN ${runId} (got ${JSON.stringify(sub.out.slice(0, 120))})`);
  if (sub.rc !== 0) return null;
  const drive = cli(["queue", "run", "--state-dir", STATE_DIR, "--gates", "hold"]);
  check(drive.rc === 0, `DRIVE OK: queue run exits 0 for ${runId} (got ${drive.rc}: ${(drive.out + drive.err).slice(0, 200)})`);
  if (drive.rc !== 0) return null;
  const res = cli(["result", runId, "--state-dir", STATE_DIR]);
  check(res.rc === 0, `RESULT OK: result exits 0 for ${runId} (got ${res.rc}: ${(res.out + res.err).slice(0, 200)})`);
  if (res.rc !== 0) return null;
  try {
    return JSON.parse(res.out) as Record<string, any>;
  } catch {
    fail(`RESULT OK: result for ${runId} is not JSON (got ${JSON.stringify(res.out.slice(0, 200))})`);
    return null;
  }
}

async function main(): Promise<number> {
  await startServer();
  try {
    // --------------------------------------------- §A inventory check
    console.log("\n=== §A inventory check ===");
    {
      const r = spawnSync(BUN, [path.join(ROOT, "scripts", "suite-inventory.ts"), "check"], {
        encoding: "utf8",
        cwd: ROOT,
        env: { ...process.env },
      });
      check(r.status === 0, `INVENTORY OK: suite-inventory check exits 0 (got ${r.status}: ${(r.stdout + r.stderr).slice(0, 200)})`);
      check(
        /inventory check passed: \d+ sections, run\.sh agrees/.test(r.stdout ?? ""),
        `INVENTORY OK: check prints the agreement line (got ${JSON.stringify((r.stdout ?? "").slice(0, 120))})`,
      );
    }

    // --------------------------------------------- §B agentts check
    console.log("\n=== §B agentts check ===");
    {
      const r = cli(["check", RUN_TESTS, "--state-dir", STATE_DIR]);
      check(r.rc === 0, `CHECK OK: agentts check exits 0 on run-tests.ts (got ${r.rc}: ${(r.out + r.err).slice(0, 200)})`);
      check(r.out.includes("CHECK OK"), `CHECK OK: check prints CHECK OK (got ${JSON.stringify(r.out.slice(0, 160))})`);
      check(r.out.includes("runTests(RunTestsInput)"), `CHECK OK: entry is runTests(RunTestsInput) (got ${JSON.stringify(r.out.slice(0, 160))})`);
    }

    // --------------------------------------------- §C parseSectionOutput
    console.log("\n=== §C parseSectionOutput ===");
    {
      const p = parseSectionOutput("--- bra103 ---\n OK: a\n OK: b\nPASS bra103 durablets-dir suite\n", 0);
      check(p.ok === 2, `PARSE OK: pass case counts 2 OK lines (got ${p.ok})`);
      check(p.executed === true, `PARSE OK: pass case executed (got ${p.executed})`);
      check(p.passed === true, `PARSE OK: pass case passed (got ${p.passed})`);

      const f = parseSectionOutput("--- bra103 ---\nFAIL: something broke\n", 1);
      check(f.executed === true, `PARSE OK: test-failure case executed (got ${f.executed})`);
      check(f.passed === false, `PARSE OK: test-failure case not passed (got ${f.passed})`);

      // A FAIL line makes the case executed even with a PASS line
      // present: the section's tests ran and one failed, so the
      // workflow records it (never retries it).
      const fp = parseSectionOutput(" OK: a\nFAIL: b broke\nPASS bra103\n", 1);
      check(fp.executed === true && fp.passed === false, `PARSE OK: FAIL + PASS case executed and not passed (got executed=${fp.executed}, passed=${fp.passed})`);

      // The FAILURE(S) summary line is a verdict too.
      const fs = parseSectionOutput("FAILURE(S): 2 checks\n", 1);
      check(fs.executed === true && fs.passed === false, `PARSE OK: FAILURE(S) case executed and not passed (got executed=${fs.executed}, passed=${fs.passed})`);

      const c = parseSectionOutput("bun: command not found\n", 127);
      check(c.executed === false, `PARSE OK: crash case did not execute (got ${c.executed})`);
      check(c.passed === false, `PARSE OK: crash case not passed (got ${c.passed})`);

      // Empty exit-0: no verdict, but the leaf's exit code is
      // authoritative, so passed is true. Unreachable from a real
      // leaf — run.sh always prints its PASS summary on success,
      // which is itself a verdict line — but the parser must match
      // the bash loop (success iff rc == 0), quirk and all.
      const e = parseSectionOutput("", 0);
      check(e.executed === false, `PARSE OK: empty exit-0 case did not execute (got ${e.executed})`);
      check(e.passed === true, `PARSE OK: empty exit-0 case passed on the exit code (got ${e.passed})`);

      // The bash rule is `grep -cE " OK:"` — a "NOT OK:" line
      // contains " OK:" and counts, exactly as the bash loop counts
      // it. The workflow must match bash, quirk and all.
      const n = parseSectionOutput(" OK: a\nNOT OK: b\n", 0);
      check(n.ok === 2, `PARSE OK: NOT OK: counts under the bash rule (got ${n.ok})`);
    }

    // --------------------------------------------- §D live 2-section chunk
    console.log("\n=== §D live 2-section chunk ===");
    const resumeD = path.join(WORKDIR, "resume");
    const outD = driveRun(RUN_D, {
      tier: 1,
      sections: [
        { slug: "bra101", label: "HOLD-identity suite (BRA-101)" },
        { slug: "bra103", label: "durablets-dir suite (BRA-103)" },
      ],
      repoRoot: path.resolve(ROOT, ".."),
      runSh: path.join(ROOT, "run.sh"),
      resumeDir: resumeD,
      chunkIndex: 0,
      chunkCount: 1,
    });
    if (outD) {
      check(outD.ran === 2, `CHUNK OK: 2 sections ran (got ${outD.ran})`);
      check(outD.passed === 2, `CHUNK OK: 2 sections passed (got ${outD.passed})`);
      check(outD.failed === 0, `CHUNK OK: 0 sections failed (got ${outD.failed})`);
      check(outD.totalOk > 0, `CHUNK OK: totalOk > 0 (got ${outD.totalOk})`);
      check(Array.isArray(outD.flaky) && outD.flaky.length === 0, `CHUNK OK: nothing flaky (got ${JSON.stringify(outD.flaky)})`);
      check(Array.isArray(outD.failedSlugs) && outD.failedSlugs.length === 0, `CHUNK OK: no failed slugs (got ${JSON.stringify(outD.failedSlugs)})`);
      check(Array.isArray(outD.sections) && outD.sections.length === 2, `CHUNK OK: 2 per-section results (got ${outD.sections?.length})`);
      const attemptsD = (outD.sections as any[]).flatMap((s) => s.attempts ?? []);
      check(attemptsD.length === 2, `CHUNK OK: 2 attempts recorded (got ${attemptsD.length})`);
      const bySlug = new Map<string, any>((outD.sections as any[]).map((r) => [r.slug, r]));
      const r101 = bySlug.get("bra101");
      const r103 = bySlug.get("bra103");
      check(r101?.passed === true && r101?.attempts?.length === 1, `CHUNK OK: bra101 passed in 1 attempt (got passed=${r101?.passed}, attempts=${r101?.attempts?.length})`);
      check(r103?.passed === true && r103?.attempts?.length === 1, `CHUNK OK: bra103 passed in 1 attempt (got passed=${r103?.passed}, attempts=${r103?.attempts?.length})`);
      check(r103?.ok === 5, `CHUNK OK: bra103 counted 5 OK (got ${r103?.ok})`);
      check(outD.totalOk === (r101?.ok ?? 0) + (r103?.ok ?? 0), `CHUNK OK: totalOk is the sum of the sections (got ${outD.totalOk})`);
      check(outD.resumed === 0, `CHUNK OK: fresh resume dir resumes nothing (got ${outD.resumed})`);

      // Cross-check against the bash leaf: the workflow's count for
      // bra103 must equal the bash loop's count for the same section.
      const bashDir = path.join(WORKDIR, "bash-leaf");
      const leaf = spawnSync(path.join(ROOT, "run.sh"), ["--bash", "--only", "bra103", "--resume-dir", bashDir], {
        encoding: "utf8",
        cwd: ROOT,
        env: { ...process.env },
      });
      check(leaf.status === 0, `CHUNK OK: bash leaf --only bra103 exits 0 (got ${leaf.status}: ${(leaf.stdout + leaf.stderr).slice(-200)})`);
      const markFile = path.join(bashDir, ".done", "bra103");
      const mark = fs.existsSync(markFile) ? fs.readFileSync(markFile, "utf8") : "";
      const bashOk = Number((mark.match(/^ok=(\d+)/m) ?? [])[1] ?? NaN);
      check(
        Number.isFinite(bashOk) && bashOk === r103?.ok,
        `CHUNK OK: workflow count for bra103 (${r103?.ok}) equals the bash leaf count (${bashOk})`,
      );
    }

    // --------------------------------------------- §E bogus-slug retry probe
    console.log("\n=== §E bogus-slug retry probe ===");
    const outE = driveRun(RUN_E, {
      tier: 1,
      sections: [{ slug: "nosuch", label: "bogus slug (BRA-164 probe)" }],
      repoRoot: path.resolve(ROOT, ".."),
      runSh: path.join(ROOT, "run.sh"),
      resumeDir: path.join(WORKDIR, "resume2"),
      chunkIndex: 0,
      chunkCount: 1,
    });
    if (outE) {
      check(outE.ran === 1, `BOGUS OK: 1 section ran (got ${outE.ran})`);
      check(outE.passed === 0, `BOGUS OK: 0 sections passed (got ${outE.passed})`);
      check(outE.failed === 1, `BOGUS OK: 1 section failed (got ${outE.failed})`);
      check(
        Array.isArray(outE.failedSlugs) && outE.failedSlugs.length === 1 && outE.failedSlugs[0] === "nosuch",
        `BOGUS OK: failedSlugs is [nosuch] (got ${JSON.stringify(outE.failedSlugs)})`,
      );
      check(Array.isArray(outE.flaky) && outE.flaky.length === 0, `BOGUS OK: nothing flaky — a no-verdict section never passes on retry (got ${JSON.stringify(outE.flaky)})`);
      const r = (outE.sections as any[])[0];
      check(r?.attempts?.length === 3, `BOGUS OK: nosuch was attempted 3 times (got ${r?.attempts?.length})`);
      check(r?.ok === 0, `BOGUS OK: nosuch counted 0 OK (got ${r?.ok})`);
      check(r?.flaky === false, `BOGUS OK: nosuch is not flagged flaky (got ${r?.flaky})`);
      const attemptsE = (outE.sections as any[]).flatMap((s) => s.attempts ?? []);
      check(attemptsE.length === 3, `BOGUS OK: 3 attempts recorded (got ${attemptsE.length})`);
      check(
        attemptsE.every((a) => a.exitCode === 1),
        `BOGUS OK: every attempt exited 1 (got ${JSON.stringify(attemptsE.map((a) => a.exitCode))})`,
      );
      check(
        attemptsE.every((a) => a.executed === false),
        `BOGUS OK: every attempt recorded as not executed (got ${JSON.stringify(attemptsE.map((a) => a.executed))})`,
      );
    }
    // --------------------------------------------- §F progress-aware dispatch
    console.log("\n=== §F progress-aware dispatch ===");
    {
      // parseResumeGreen units: doubt never skips.
      const g = parseResumeGreen('{"bra101": 7, "bra103": 5}');
      check(g.bra101 === 7 && g.bra103 === 5, `RESUME OK: parseResumeGreen keeps positive integer ok (got ${JSON.stringify(g)})`);
      check(Object.keys(parseResumeGreen("not json")).length === 0, `RESUME OK: parseResumeGreen garbage -> empty`);
      check(Object.keys(parseResumeGreen('{"a": 0, "b": -1, "c": 1.5, "d": "5"}')).length === 0, `RESUME OK: parseResumeGreen drops zero/negative/fractional/string ok`);
      check(Object.keys(parseResumeGreen("[1,2]")).length === 0, `RESUME OK: parseResumeGreen array -> empty`);

      const chunkInput = (resumeDir: string) => ({
        tier: 1,
        sections: [
          { slug: "bra101", label: "HOLD-identity suite (BRA-101)" },
          { slug: "bra103", label: "durablets-dir suite (BRA-103)" },
        ],
        repoRoot: path.resolve(ROOT, ".."),
        runSh: path.join(ROOT, "run.sh"),
        resumeDir,
        chunkIndex: 0,
        chunkCount: 1,
      });

      // F1: re-drive over §D's resume dir — both sections green,
      // neither leaf dispatched, recorded counts stand.
      const outF1 = driveRun(RUN_F1, chunkInput(resumeD));
      if (outF1) {
        check(outF1.passed === 2 && outF1.failed === 0, `RESUME OK: re-drive passes both sections (got passed=${outF1.passed} failed=${outF1.failed})`);
        check(outF1.resumed === 2, `RESUME OK: both sections resumed, none dispatched (got resumed=${outF1.resumed})`);
        const attemptsF1 = (outF1.sections as any[]).flatMap((x) => x.attempts ?? []);
        check(attemptsF1.length === 0, `RESUME OK: zero leaf attempts on re-drive (got ${attemptsF1.length})`);
        check(outF1.totalOk === outD?.totalOk, `RESUME OK: recorded totalOk stands (${outF1.totalOk} vs ${outD?.totalOk})`);
        check((outF1.sections as any[]).every((x) => x.resumed === true), `RESUME OK: per-section resumed flags set`);
      }

      // F2 cross-shift: a resume dir seeded with only bra101's
      // completion record (as a kill mid-chunk leaves it) runs only
      // the unfinished bra103.
      const resumeF = path.join(WORKDIR, "resume-partial");
      fs.mkdirSync(path.join(resumeF, ".done"), { recursive: true });
      fs.copyFileSync(path.join(resumeD, ".done", "bra101"), path.join(resumeF, ".done", "bra101"));
      const rows101 = fs.readFileSync(path.join(resumeD, "progress.jsonl"), "utf8")
        .split("\n").filter((l) => l.includes('"section":"bra101"'));
      fs.writeFileSync(path.join(resumeF, "progress.jsonl"), rows101.join("\n") + "\n");
      const outF2 = driveRun(RUN_F2, chunkInput(resumeF));
      if (outF2) {
        const bySlugF2 = new Map<string, any>((outF2.sections as any[]).map((r) => [r.slug, r]));
        check(outF2.resumed === 1, `RESUME OK: cross-shift resumes exactly the finished section (got ${outF2.resumed})`);
        check(bySlugF2.get("bra101")?.resumed === true && bySlugF2.get("bra101")?.attempts?.length === 0, `RESUME OK: bra101 not dispatched cross-shift`);
        check(bySlugF2.get("bra103")?.resumed === false && bySlugF2.get("bra103")?.attempts?.length === 1, `RESUME OK: bra103 dispatched once cross-shift`);
        check(outF2.passed === 2 && outF2.totalOk === outD?.totalOk, `RESUME OK: cross-shift total matches fresh run (${outF2.totalOk} vs ${outD?.totalOk})`);
      }

      // F3 hostile: bra103's marker torn to disagree with its
      // progress row — doubt re-runs it; bra101 still resumes.
      const resumeH = path.join(WORKDIR, "resume-hostile");
      fs.cpSync(resumeD, resumeH, { recursive: true });
      fs.writeFileSync(path.join(resumeH, ".done", "bra103"), "ok=999\nelapsed_s=1\nts=torn\n");
      const outF3 = driveRun(RUN_F3, chunkInput(resumeH));
      if (outF3) {
        const bySlugF3 = new Map<string, any>((outF3.sections as any[]).map((r) => [r.slug, r]));
        check(outF3.resumed === 1, `RESUME OK: hostile torn marker resumes only the sound section (got ${outF3.resumed})`);
        check(bySlugF3.get("bra103")?.resumed === false && bySlugF3.get("bra103")?.attempts?.length === 1, `RESUME OK: torn-record bra103 dispatched, not skipped`);
        check(bySlugF3.get("bra103")?.ok === 5, `RESUME OK: re-run bra103 counts its real 5 OK, not the torn 999 (got ${bySlugF3.get("bra103")?.ok})`);
        check(outF3.passed === 2 && outF3.failed === 0, `RESUME OK: hostile re-drive still passes both (got passed=${outF3.passed})`);
      }
    }
  } finally {
    await stopServer();
  }

  console.log("");
  if (FAILURES.length) {
    console.log(`BRA164 FAIL: ${FAILURES.length} check(s) failed`);
    for (const f of FAILURES) console.log(`  - ${f}`);
    return 1;
  }
  console.log("PASS bra164 run-tests workflow driver (inventory check, agentts check, parseSectionOutput units, live 2-section chunk, bogus-slug retry probe, progress-aware dispatch — all through the CLI on direct)");
  return 0;
}

process.exit(await main());
