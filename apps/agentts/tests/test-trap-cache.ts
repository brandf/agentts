#!/usr/bin/env bun
/**
 * Cross-run trap result cache, exec-dedup first (backlog slice 3).
 *
 * An exec spec with `cache: true` opts into the host's persistent
 * result cache (<stateDir>/trap-cache/<key>.json, key = sha256 of
 * {v:1, type:"exec", adapter, cmd, args, cwd-resolved|null}): a
 * later run — including a later CLI process over the same state
 * dir (the cross-shift case) — with the identical exec is answered
 * from the cache without re-executing, and the journal names the
 * hit (cacheHit + cacheKey on trap-dispatched AND trap-result,
 * following the canned plumbing). Default off: no `cache` means
 * no lookup, no store. Only a validated attempt-0, non-canned,
 * exitCode-0 result is stored. A corrupt/mismatched entry is a
 * miss that re-executes and overwrites — never a throw.
 *
 * The workflow fixture (workflow-trap-cache-exec.ts) runs a
 * counter script: every REAL execution increments a counter file
 * and prints the new count, so "did not re-execute" is proven
 * from outside the journal (stdout repeats, counter unmoved).
 *
 *   A. Cross-shift hit: two CLI process pairs, same state dir,
 *      direct adapter — second run's stdout is identical, the
 *      counter does not move, the journal names cacheHit +
 *      cacheKey (the entry file's stem), first run unmarked.
 *   B. Changed arg re-executes (label in args): counter moves,
 *      no cacheHit, a second entry appears.
 *   C. Changed cwd re-executes; same cwd then hits.
 *   D. Hostile no-cache: cache absent (and explicit false)
 *      re-executes every time and writes no entry.
 *   E. Hostile corrupt entry: garbage bytes -> miss, re-execute,
 *      overwrite with a valid entry; the next run hits. A
 *      tampered entry (adapter field rewritten) is likewise a
 *      miss, never trusted.
 *   F. Nonzero exit is never stored: two cache:true runs with
 *      exitCode 3 both execute, no entry.
 *   G. Mock canned stores nothing: cache:true under mock is
 *      canned (marked, loud), writes no entry, and the second
 *      mock run is canned again — never a hit on a simulation.
 *
 *   DURABLETS_HOST=<built C host> bun tests/test-trap-cache.ts
 *   (run.sh sets DURABLETS_HOST and runs this in tier 1.)
 *   Exit 0 on PASS, 1 on any mismatch.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";

const WORKDIR = process.env.TRAP_CACHE_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "trap-cache-"));
fs.mkdirSync(WORKDIR, { recursive: true });

const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-trap-cache-exec.ts");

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

function cli(args: string[]): { rc: number; out: string; err: string } {
  const r = spawnSync(BUN, [path.join(ROOT, "src", "cli.ts"), ...args], {
    encoding: "utf8",
    env: { ...process.env },
  });
  return { rc: r.status ?? 1, out: r.stdout ?? "", err: r.stderr ?? "" };
}

function stateDirFor(name: string): string {
  const d = path.join(WORKDIR, name);
  fs.mkdirSync(d, { recursive: true });
  return d;
}

function journalEvents(stateDir: string, runId: string): any[] {
  const p = path.join(stateDir, "journals", `${runId}.journal`);
  if (!fs.existsSync(p)) return [];
  return fs
    .readFileSync(p, "utf8")
    .split("\n")
    .filter((l) => l.trim().length > 0)
    .map((l) => JSON.parse(l));
}

function execJournal(stateDir: string, runId: string): { dispatched: any; result: any } {
  const events = journalEvents(stateDir, runId);
  const trap = events.find((e) => e.event === "trap" && e.type === "exec");
  return {
    dispatched: events.find((e) => e.event === "trap-dispatched" && e.trapId === trap?.trapId),
    result: events.find((e) => e.event === "trap-result" && e.trapId === trap?.trapId),
  };
}

function cacheEntries(stateDir: string): string[] {
  const d = path.join(stateDir, "trap-cache");
  if (!fs.existsSync(d)) return [];
  return fs.readdirSync(d).filter((f) => f.endsWith(".json")).sort();
}

function counterValue(file: string): number {
  return fs.existsSync(file) ? Number(fs.readFileSync(file, "utf8")) : 0;
}

/** One full run through two fresh CLI processes (submit + drive),
 * so every leg is cross-process by construction. */
function runOnce(
  stateDir: string,
  runId: string,
  input: Record<string, unknown>,
  adapter: "direct" | "mock",
): { output: any; err: string } {
  const sub = cli([
    "run", WORKFLOW,
    "--run-id", runId,
    "--adapter", adapter,
    "--input", JSON.stringify(input),
    "--state-dir", stateDir,
  ]);
  check(sub.rc === 0 && sub.out.includes(`RUN ${runId}`), `${runId} SUBMIT OK: submitted (rc ${sub.rc})`);
  const drive = cli(["queue", "run", "--adapter", adapter, "--state-dir", stateDir]);
  check(drive.rc === 0, `${runId} DRIVE OK: queue run exited 0 (got ${drive.rc})`);
  const res = cli(["result", runId, "--state-dir", stateDir]);
  let output: any = null;
  try {
    output = JSON.parse(res.out);
  } catch {
    /* asserted by caller */
  }
  check(output !== null, `${runId} RESULT OK: run completed with a JSON result (rc ${res.rc})`);
  return { output, err: drive.err };
}

// ---------------------------------------------------------------- A. cross-shift hit
{
  const sd = stateDirFor("a-state");
  const counter = path.join(WORKDIR, "a-counter.txt");
  const input = { counterFile: counter, label: "alpha", cache: true };

  const first = runOnce(sd, "trap-cache-a1", input, "direct");
  check(first.output?.stdout === "count=1 label=alpha\n" && first.output?.exitCode === 0,
    `A FIRST OK: first run executed, stdout count=1 (got ${JSON.stringify(first.output)})`);
  check(counterValue(counter) === 1, `A FIRST OK: counter is 1 after first run (got ${counterValue(counter)})`);
  const j1 = execJournal(sd, "trap-cache-a1");
  check(j1.dispatched?.cacheHit !== true && j1.result?.cacheHit !== true,
    `A FIRST OK: first run's journal carries no cacheHit (dispatched=${j1.dispatched?.cacheHit}, result=${j1.result?.cacheHit})`);
  const entries = cacheEntries(sd);
  check(entries.length === 1, `A STORE OK: exactly one trap-cache entry stored (got ${entries.length})`);
  const key = entries[0]?.replace(/\.json$/, "");
  const entry = entries.length ? JSON.parse(fs.readFileSync(path.join(sd, "trap-cache", entries[0]), "utf8")) : {};
  check(entry.key === key && entry.type === "exec" && entry.adapter === "direct" && entry.cmd === "sh" && entry.cwd === null,
    `A STORE OK: entry records its key material (key/type/adapter/cmd/cwd)`);
  check(entry.value?.stdout === "count=1 label=alpha\n" && entry.value?.exitCode === 0,
    `A STORE OK: entry value is the validated result (got ${JSON.stringify(entry.value)})`);

  // Second identical run, fresh CLI processes, same state dir.
  const second = runOnce(sd, "trap-cache-a2", input, "direct");
  check(second.output?.stdout === first.output?.stdout && second.output?.exitCode === 0,
    `A HIT OK: second run's stdout is identical to the first (got ${JSON.stringify(second.output)})`);
  check(counterValue(counter) === 1,
    `A HIT OK: counter unchanged at 1 — the exec did not re-run (got ${counterValue(counter)})`);
  const j2 = execJournal(sd, "trap-cache-a2");
  check(j2.dispatched?.cacheHit === true && j2.dispatched?.cacheKey === key,
    `A NAMED OK: trap-dispatched names cacheHit + cacheKey ${key?.slice(0, 12)}… (got cacheHit=${j2.dispatched?.cacheHit}, cacheKey=${j2.dispatched?.cacheKey})`);
  check(j2.result?.cacheHit === true && j2.result?.cacheKey === key,
    `A NAMED OK: trap-result names cacheHit + cacheKey (got cacheHit=${j2.result?.cacheHit}, cacheKey=${j2.result?.cacheKey})`);
  check(j2.dispatched?.result?.cacheHit === true && j2.dispatched?.result?.cacheKey === key,
    `A NAMED OK: the dispatched answer itself carries the marking (recorded-answer rebuild source)`);
  check(!("cacheHit" in (second.output ?? {})) && !("cacheKey" in (second.output ?? {})),
    `A SHAPE OK: the marking never crosses into the workflow result`);

  // -------------------------------------------------------------- B. changed arg
  const changed = runOnce(sd, "trap-cache-b1", { counterFile: counter, label: "beta", cache: true }, "direct");
  check(changed.output?.stdout === "count=2 label=beta\n",
    `B CHANGED-ARG OK: changed label re-executed, stdout count=2 label=beta (got ${JSON.stringify(changed.output)})`);
  check(counterValue(counter) === 2, `B CHANGED-ARG OK: counter moved to 2 (got ${counterValue(counter)})`);
  const jb = execJournal(sd, "trap-cache-b1");
  check(jb.dispatched?.cacheHit !== true && jb.result?.cacheHit !== true,
    `B CHANGED-ARG OK: no cacheHit on the changed-arg run`);
  check(cacheEntries(sd).length === 2, `B CHANGED-ARG OK: a second entry stored for the new key (got ${cacheEntries(sd).length})`);

  // -------------------------------------------------------------- C. changed cwd
  const cwdA = stateDirFor("c-cwd-a");
  const cwdB = stateDirFor("c-cwd-b");
  const cwdInput = { counterFile: counter, label: "alpha", cache: true, cwd: cwdA };
  const cwdFirst = runOnce(sd, "trap-cache-c1", cwdInput, "direct");
  check(cwdFirst.output?.stdout === "count=3 label=alpha\n",
    `C CWD OK: exec with an explicit cwd executed (no hit on the cwd-less entry), count=3 (got ${JSON.stringify(cwdFirst.output)})`);
  const cwdHit = runOnce(sd, "trap-cache-c2", cwdInput, "direct");
  check(cwdHit.output?.stdout === "count=3 label=alpha\n" && counterValue(counter) === 3,
    `C CWD OK: same cwd hits — stdout repeats, counter stays 3 (got ${JSON.stringify(cwdHit.output)}, counter ${counterValue(counter)})`);
  const jc2 = execJournal(sd, "trap-cache-c2");
  check(jc2.dispatched?.cacheHit === true && jc2.result?.cacheHit === true,
    `C CWD OK: the same-cwd hit is named in the journal`);
  const cwdChanged = runOnce(sd, "trap-cache-c3", { ...cwdInput, cwd: cwdB }, "direct");
  check(cwdChanged.output?.stdout === "count=4 label=alpha\n" && counterValue(counter) === 4,
    `C CWD OK: changed cwd re-executed, count=4 (got ${JSON.stringify(cwdChanged.output)}, counter ${counterValue(counter)})`);
  const jc3 = execJournal(sd, "trap-cache-c3");
  check(jc3.dispatched?.cacheHit !== true, `C CWD OK: no cacheHit on the changed-cwd run`);
}

// ---------------------------------------------------------------- D. hostile no-cache
{
  const sd = stateDirFor("d-state");
  const counter = path.join(WORKDIR, "d-counter.txt");
  const first = runOnce(sd, "trap-cache-d1", { counterFile: counter, label: "nocache" }, "direct");
  const second = runOnce(sd, "trap-cache-d2", { counterFile: counter, label: "nocache" }, "direct");
  check(first.output?.stdout === "count=1 label=nocache\n" && second.output?.stdout === "count=2 label=nocache\n",
    `D NO-CACHE OK: identical exec without cache:true re-executed both times (got ${JSON.stringify(first.output)}, ${JSON.stringify(second.output)})`);
  const third = runOnce(sd, "trap-cache-d3", { counterFile: counter, label: "nocache", cache: false }, "direct");
  check(third.output?.stdout === "count=3 label=nocache\n",
    `D NO-CACHE OK: explicit cache:false also re-executed (got ${JSON.stringify(third.output)})`);
  check(cacheEntries(sd).length === 0,
    `D NO-CACHE OK: no trap-cache entry written without the opt-in (got ${cacheEntries(sd).length})`);
  const jd = execJournal(sd, "trap-cache-d2");
  check(jd.dispatched?.cacheHit !== true && jd.result?.cacheHit !== true,
    `D NO-CACHE OK: no cacheHit marking without the opt-in`);
}

// ---------------------------------------------------------------- E. hostile corrupt / tampered entry
{
  const sd = stateDirFor("e-state");
  const counter = path.join(WORKDIR, "e-counter.txt");
  const input = { counterFile: counter, label: "corrupt", cache: true };
  const first = runOnce(sd, "trap-cache-e1", input, "direct");
  check(first.output?.stdout === "count=1 label=corrupt\n", `E FIRST OK: first run executed count=1`);
  const entries = cacheEntries(sd);
  check(entries.length === 1, `E FIRST OK: one entry stored (got ${entries.length})`);
  const entryPath = path.join(sd, "trap-cache", entries[0]);

  fs.writeFileSync(entryPath, "this is not json {{{");
  const afterCorrupt = runOnce(sd, "trap-cache-e2", input, "direct");
  check(afterCorrupt.output?.stdout === "count=2 label=corrupt\n" && counterValue(counter) === 2,
    `E CORRUPT OK: corrupt entry was a miss — re-executed count=2, no throw (got ${JSON.stringify(afterCorrupt.output)})`);
  const je2 = execJournal(sd, "trap-cache-e2");
  check(je2.dispatched?.cacheHit !== true, `E CORRUPT OK: no cacheHit on the corrupt-entry run`);
  const overwritten = JSON.parse(fs.readFileSync(entryPath, "utf8"));
  check(overwritten.value?.stdout === "count=2 label=corrupt\n",
    `E CORRUPT OK: the corrupt entry was overwritten with the fresh result (got ${JSON.stringify(overwritten.value)})`);

  const hit = runOnce(sd, "trap-cache-e3", input, "direct");
  check(hit.output?.stdout === "count=2 label=corrupt\n" && counterValue(counter) === 2,
    `E CORRUPT OK: the overwritten entry hits on the next run (counter stays 2)`);
  const je3 = execJournal(sd, "trap-cache-e3");
  check(je3.dispatched?.cacheHit === true && je3.result?.cacheHit === true,
    `E CORRUPT OK: the post-overwrite hit is named in the journal`);

  // Tampered key material: valid JSON, wrong adapter — never trusted.
  const tampered = JSON.parse(fs.readFileSync(entryPath, "utf8"));
  tampered.adapter = "mock";
  tampered.value = { stdout: "count=999 label=forged\n", stderr: "", exitCode: 0 };
  fs.writeFileSync(entryPath, JSON.stringify(tampered));
  const afterTamper = runOnce(sd, "trap-cache-e4", input, "direct");
  check(afterTamper.output?.stdout === "count=3 label=corrupt\n" && counterValue(counter) === 3,
    `E TAMPER OK: mismatched entry was a miss — forged value never served, re-executed count=3 (got ${JSON.stringify(afterTamper.output)})`);
}

// ---------------------------------------------------------------- F. nonzero never stored
{
  const sd = stateDirFor("f-state");
  const counter = path.join(WORKDIR, "f-counter.txt");
  const input = { counterFile: counter, label: "fail", cache: true, exitCode: 3 };
  const first = runOnce(sd, "trap-cache-f1", input, "direct");
  check(first.output?.stdout === "count=1 label=fail\n" && first.output?.exitCode === 3,
    `F NONZERO OK: first run executed with exitCode 3 (got ${JSON.stringify(first.output)})`);
  check(cacheEntries(sd).length === 0, `F NONZERO OK: nonzero result stored nothing (got ${cacheEntries(sd).length})`);
  const second = runOnce(sd, "trap-cache-f2", input, "direct");
  check(second.output?.stdout === "count=2 label=fail\n" && second.output?.exitCode === 3 && counterValue(counter) === 2,
    `F NONZERO OK: second run re-executed — the failure did not pin itself in the cache (got ${JSON.stringify(second.output)})`);
  check(cacheEntries(sd).length === 0, `F NONZERO OK: still no entry after the second nonzero run`);
}

// ---------------------------------------------------------------- G. mock canned stores nothing
{
  const sd = stateDirFor("g-state");
  const counter = path.join(WORKDIR, "g-counter.txt");
  const input = { counterFile: counter, label: "mocked", cache: true };
  const first = runOnce(sd, "trap-cache-g1", input, "mock");
  check(first.output?.stdout === "" && first.output?.exitCode === 0,
    `G CANNED OK: mock answered the cached exec canned {stdout:"",exitCode:0} (got ${JSON.stringify(first.output)})`);
  check(counterValue(counter) === 0, `G CANNED OK: the command never ran under mock (counter 0)`);
  const jg1 = execJournal(sd, "trap-cache-g1");
  check(jg1.dispatched?.canned === true && jg1.result?.canned === true,
    `G CANNED OK: journal marks the answer canned`);
  check(jg1.dispatched?.cacheHit !== true, `G CANNED OK: no cacheHit on the canned answer`);
  check(cacheEntries(sd).length === 0,
    `G CANNED OK: a canned answer stored nothing (got ${cacheEntries(sd).length})`);
  const second = runOnce(sd, "trap-cache-g2", input, "mock");
  const jg2 = execJournal(sd, "trap-cache-g2");
  check(second.output?.stdout === "" && jg2.dispatched?.canned === true && jg2.dispatched?.cacheHit !== true,
    `G CANNED OK: second mock run canned again — never a hit on a simulation`);
  check(cacheEntries(sd).length === 0, `G CANNED OK: still no entry after the second canned run`);
}

// ---------------------------------------------------------------- verdict
if (FAILURES.length) {
  console.log(`\nFAIL trap-cache cross-run exec dedup (${FAILURES.length} failures)`);
  process.exit(1);
}
console.log(`\nPASS trap-cache cross-run exec dedup (second identical cache:true exec in fresh CLI processes hits — stdout repeats, counter unmoved, journal names cacheHit+cacheKey; changed arg/cwd re-execute; no-cache re-executes with no entry; corrupt/tampered entry misses and overwrites; nonzero and mock-canned store nothing)`);
