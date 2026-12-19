#!/usr/bin/env bun
/**
 * Tests for `owner` resolution at dispatch (Linear BRA-211, Worker B).
 *
 * BRA-211 records the fields and resolves the pseudo-name; it does
 * NOT enforce routing (BRA-211 comment 00830b48, BRA-160 comment
 * 9801fe71). This file is the second half: a job whose spec carries
 * `target: "owner"` resolves at dispatch — in the Host's job-trap
 * path, before the adapter sees it — to the run's `owner` field
 * (the session that executes and drives the run, NOT `launchedBy`;
 * owner and launcher are different fields, settled Nov 20 with the
 * Exec). The resolution is journaled as `job-owner-resolved`
 * (runId, trapId, the resolved session) and rides the trap arg as
 * `targetSession`, so the enqueueing adapter stamps it on the Job
 * record — the owner tag on the shared queue, which BRA-160's
 * enforcement reads. A run with no `owner` recorded refuses an
 * owner-targeted job loudly (there is NO fallback to `launchedBy`:
 * a fallback would let the Director own by accident), and any
 * other target value is refused loudly (named targets belong to
 * BRA-50). An absent target means untargeted: today's behavior,
 * unchanged. `JobSpec` gains optional `target?: string` (the shape
 * is now `{ spec, input, target? }`); `Job` gains `target` (as
 * requested) and `targetSession` (resolved); `enqueue` accepts
 * both. Dedup stays (trapId, spec); the resolved target is
 * re-derived from the run on every dispatch, never adopted from a
 * stale record. The direct adapter runs the job in-process: the
 * resolution is recorded in the journal, no dispatch choice
 * exists to enforce. Tests assert the TAG, never routing — no test
 * here asserts which worker takes a targeted job (that is BRA-160's
 * enforcement to build and test).
 *
 *   A. The inventory check passes (suite-inventory.json agrees with
 *      run.sh's section definitions on slug + tier).
 *   B. `tsc --noEmit` is clean (the job trap is a host/server
 *      concern, not a workflow — tsc + tier 1 is the gate, stated
 *      explicitly).
 *   C. Host-level units, in-process against a scratch state dir
 *      (mock adapter, canned job handler capturing the trap arg):
 *      resolve owner → run.owner (Director→lead shape, and an
 *      owner-only run with a different owner, proving per-run
 *      re-derivation), refuse when no owner recorded, refuse a
 *      non-owner target, untargeted jobs carry no tag and emit no
 *      resolution event.
 *   D. Live runs against a throwaway worker server, asserting the
 *      Job record AND on-disk state: a run launched by session D
 *      with owner L targeting `owner` enqueues a job tagged
 *      targetSession=L (not D); a run with no owner fails loudly
 *      at dispatch and enqueues nothing; a named target fails
 *      loudly and enqueues nothing; the server accepts
 *      target/targetSession on a direct /enqueue and dedupes by
 *      trapId without changing the tag; a direct-adapter run
 *      records the resolution in the journal and completes.
 *
 * Notes, stated plainly:
 * - A throwaway worker server runs on a random port and
 *   AGENTTS_WORKER_SERVER points at it before any submit: a
 *   Host's notifyEvent posts to the default port 18741 otherwise
 *   — the production server — and test events must never land
 *   there (BRA-133). The state dir is wiped at startup so re-runs
 *   are hermetic (the queue registry keeps run IDs forever).
 *   The D-leg state dirs (state-d1..state-d5) persist under
 *   WORKDIR across a section-level rc137 retry, so they carry a
 *   per-attempt identity suffix derived from prior-attempt state
 *   (first unused of "", "-a2", "-a3", ... probing state-d1):
 *   attempt 1 keeps today's exact names, a retry's fixed runIds
 *   (d1-job etc.) land in fresh dirs and cannot collide with a
 *   queued run attempt 1 already submitted (closure73 triage 3).
 * - The live runs' leaf execs inherit this process's env, so
 *   DQUICKTS and TMPDIR must be set (run.sh sets DQUICKTS when
 *   it runs this test; TMPDIR is set here when absent).
 * - The muse-adapter drive in D1 blocks in waitForJobSync (the
 *   job waits for a worker that never comes), so it runs in a
 *   child process and the test polls /jobs for the tag, then
 *   cancels the run as its owner — the same child-drive pattern
 *   as bra211a D8.
 * - The muse adapter's async spawnJob/collectJob path is NOT
 *   covered here: it takes a `{ spec, trapId, runId }` JobSpec
 *   with no target field, and the host never calls it for job
 *   traps (the sync answer() path enqueues). Only enqueueJob
 *   forwards the tag.
 *
 *   DQUICKTS=$HOME/workspace/dquickts-build-minimal
 *   bun tests/test-bra211b.ts
 *   (run.sh sets DQUICKTS when it runs this in tier 1.)
 *   Exit 0 on PASS, 1 on any mismatch.
 *
 * Tier-1 delta (measured in the copy, post-Worker-A baseline
 * 48 sections / 1896 OK): +1 section (bra211b), +60 OK — the
 * standalone count and the tier-1 delta agree (60 ` OK:` lines in
 * the copy's tier-1 bra211b.log). Per-attempt identity prime
 * (closure73 triage 3) adds hostile + cross-shift +2: 62 OK
 * expected vs record 60.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { spawn, type Subprocess } from "bun";
import { spawnSync } from "node:child_process";
import { Host } from "../src/host";
import { MockAdapter } from "../plugins/mock/src/mock-adapter";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const JOB_OWNER = path.join(DIR, "workflows", "workflow-bra211b-job-owner.ts");
const JOB_NAMED = path.join(DIR, "workflows", "workflow-bra211b-job-named.ts");
const JOB_PLAIN = path.join(DIR, "workflows", "workflow-bra211b-job-plain.ts");
const WORKDIR = process.env.BRA211B_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "bra211b-"));
fs.mkdirSync(WORKDIR, { recursive: true });
fs.mkdirSync(path.join(WORKDIR, "tmp"), { recursive: true });
if (!process.env.TMPDIR) process.env.TMPDIR = path.join(WORKDIR, "tmp");
// Per-attempt identity (BACKLOG 12472/12533, closure73 triage 3):
// state-d1..state-d5 persist under WORKDIR across a section-level
// rc137 retry; attempt 1's D1 submit landed in state-d1 before the
// kill, so the retry re-submitting fixed runId d1-job collided
// ("already queued/running/held"). Derive the attempt suffix from
// prior-attempt state: first unused of "", "-a2", "-a3", ...
// probing state-d1<suffix>; the first attempt keeps today's exact
// names. State-dir namespacing alone suffices — the fixed runIds
// live inside those dirs, so literal assertions are unchanged
// (233rd P1 pattern, test-bra211a D8).
function deriveAttemptSuffix(workdir: string): string {
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? "" : `-a${n}`;
    if (!fs.existsSync(path.join(workdir, `state-d1${suffix}`))) return suffix;
  }
}
const ATTEMPT_SUFFIX = deriveAttemptSuffix(WORKDIR);
const STATE_DIR = path.join(WORKDIR, "state");
fs.rmSync(STATE_DIR, { recursive: true, force: true });
fs.mkdirSync(STATE_DIR, { recursive: true });
const PORT = 21000 + Math.floor(Math.random() * 8000);
const SERVER_URL = `http://127.0.0.1:${PORT}`;
// Point this process's notifyEvent (and every CLI subprocess's) at
// the TEST server: the default port is the production server.
process.env.AGENTTS_WORKER_SERVER = SERVER_URL;

const BUN = "/opt/hatch-image/bin/bun";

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

// Named bounds + capture (BACKLOG 12391): an unnamed spawnSync
// collapses a signal kill to rc1 and drops signal/error/elapsed,
// so a CLI leg dying under drive load is unnameable. Capture is
// appended to err ONLY on signal/error — clean-run text is
// unchanged, so every existing literal assertion still reads the
// same bytes.
const CLI_TIMEOUT_MS = 900_000;
const CLI_MAX_BUFFER_BYTES = 16 * 1024 * 1024;
const SERVER_UP_DEADLINE_MS = 120_000;

function cli(args: string[]): { rc: number; out: string; err: string } {
  const t0 = Date.now();
  const r = spawnSync(BUN, [path.join(ROOT, "src", "cli.ts"), ...args], {
    encoding: "utf8",
    cwd: ROOT,
    env: { ...process.env },
    timeout: CLI_TIMEOUT_MS,
    maxBuffer: CLI_MAX_BUFFER_BYTES,
  });
  const elapsedMs = Date.now() - t0;
  let err = r.stderr ?? "";
  if (r.signal || r.error) {
    const error = r.error ? String((r.error as any).code ?? r.error.message ?? r.error) : "none";
    err += `\n[cli capture] rc=${r.status ?? "null"} signal=${r.signal ?? "none"} error=${error} elapsedMs=${elapsedMs} boundMs=${CLI_TIMEOUT_MS} stdoutTail=${JSON.stringify((r.stdout ?? "").slice(-200))} stderrTail=${JSON.stringify((r.stderr ?? "").slice(-200))}`;
  }
  return { rc: r.status ?? 1, out: r.stdout ?? "", err };
}

let server: Subprocess | null = null;
async function startServer(): Promise<void> {
  server = spawn([BUN, path.join(ROOT, "src", "agentts-worker.ts"), "--state-dir", STATE_DIR, "--port", String(PORT)], {
    stdout: "ignore",
    stderr: "ignore",
    env: { ...process.env },
  });
  const deadline = Date.now() + SERVER_UP_DEADLINE_MS;
  for (;;) {
    try {
      const res = await fetch(`${SERVER_URL}/health`);
      if (res.ok) return;
    } catch { /* not up yet */ }
    if (server.exitCode !== null) {
      throw new Error(`bra211b server exited before coming up (exitCode=${server.exitCode}, SERVER_UP_DEADLINE_MS=${SERVER_UP_DEADLINE_MS})`);
    }
    if (Date.now() > deadline) {
      try { server.kill(9); } catch { /* already dead */ }
      throw new Error(`bra211b server did not come up within SERVER_UP_DEADLINE_MS=${SERVER_UP_DEADLINE_MS}`);
    }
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

function readJson(p: string): any | null {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}

async function getJobs(): Promise<any[]> {
  const res = await fetch(`${SERVER_URL}/jobs`);
  const body = (await res.json()) as any;
  return Array.isArray(body?.jobs) ? body.jobs : [];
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
        timeout: CLI_TIMEOUT_MS,
        maxBuffer: CLI_MAX_BUFFER_BYTES,
      });
      check(r.status === 0, `INVENTORY OK: suite-inventory check exits 0 (got ${r.status}: ${(r.stdout + r.stderr).slice(0, 200)})`);
      check(
        /inventory check passed: \d+ sections, run\.sh agrees/.test(r.stdout ?? ""),
        `INVENTORY OK: check prints the agreement line (got ${JSON.stringify((r.stdout ?? "").slice(0, 120))})`,
      );
      const inv = readJson(path.join(ROOT, "suite-inventory.json"));
      const slugs = Array.isArray(inv?.sections) ? inv.sections.map((s: any) => s.slug) : [];
      check(slugs.includes("bra211b"), `INVENTORY OK: suite-inventory.json lists bra211b`);
      const runSh = fs.readFileSync(path.join(ROOT, "run.sh"), "utf8");
      check(runSh.includes("section bra211b "), `INVENTORY OK: run.sh defines section bra211b`);
    }

    // --------------------------------------------- §B tsc
    console.log("\n=== §B tsc ===");
    {
      const r = spawnSync(BUN, ["x", "tsc", "--noEmit"], {
        encoding: "utf8",
        cwd: ROOT,
        env: { ...process.env },
        timeout: CLI_TIMEOUT_MS,
        maxBuffer: CLI_MAX_BUFFER_BYTES,
      });
      check(r.status === 0, `TSC OK: tsc --noEmit exits 0 (got ${r.status}: ${(r.stdout + r.stderr).slice(0, 500)})`);
    }

    // --------------------------------------------- §C Host-level units
    console.log("\n=== §C Host-level units ===");
    const host = new Host({ stateDir: STATE_DIR, adapter: new MockAdapter({ gates: "hold" }) });
    // Capture every trap arg the mock adapter receives: the host
    // rewrites an owner-targeted arg with the resolved
    // `targetSession` before the adapter sees it, so the captured
    // arg IS the resolved tag as it rides to the enqueue.
    const captured: any[] = [];
    host.setCanned("job", (_type, arg) => {
      captured.push(JSON.parse(JSON.stringify(arg ?? null)));
      return { value: { value: "hi" } };
    });
    const resolvedEvents = (runId: string) =>
      host.journal(runId).filter((e: any) => e.event === "job-owner-resolved");
    {
      // C1: resolve owner → run.owner. Director→lead shape:
      // launched by session-d, owned by session-l1.
      host.submit(JOB_OWNER, { runId: "c1-job", input: { value: "hi" }, launchedBy: "session-d", owner: "session-l1" });
      await host.runQueue();
      check(host.result("c1-job").status === "done", `C1 OK: owner-targeted run completes done (got ${host.result("c1-job").status})`);
      check(captured.length === 1, `C1 OK: the job trap dispatched once (got ${captured.length})`);
      check(captured[0]?.target === "owner", `C1 OK: the trap arg carries target "owner" (got ${JSON.stringify(captured[0]?.target)})`);
      check(captured[0]?.targetSession === "session-l1", `C1 OK: the trap arg carries targetSession session-l1 (got ${JSON.stringify(captured[0]?.targetSession)})`);
      const evs = resolvedEvents("c1-job");
      check(evs.length === 1, `C1 OK: exactly one job-owner-resolved event (got ${evs.length})`);
      check(evs[0]?.targetSession === "session-l1", `C1 OK: the event names targetSession session-l1`);
      check(evs[0]?.target === "owner", `C1 OK: the event names target "owner"`);
      check(typeof evs[0]?.trapId === "string" && evs[0].trapId.startsWith("c1-job/"), `C1 OK: the event names the run's trap (got ${JSON.stringify(evs[0]?.trapId)})`);
    }
    {
      // C2: per-run re-derivation — a different owner resolves
      // differently (no cached value, no launcher fallback: this
      // run has no launcher at all).
      host.submit(JOB_OWNER, { runId: "c2-job", input: { value: "hi" }, owner: "session-l2" });
      await host.runQueue();
      check(host.result("c2-job").status === "done", `C2 OK: owner-only run completes done (got ${host.result("c2-job").status})`);
      check(captured[captured.length - 1]?.targetSession === "session-l2", `C2 OK: the trap arg carries targetSession session-l2 (got ${JSON.stringify(captured[captured.length - 1]?.targetSession)})`);
      check(resolvedEvents("c2-job")[0]?.targetSession === "session-l2", `C2 OK: the event names targetSession session-l2`);
    }
    {
      // C3: refuse when no owner recorded — no fallback to
      // launchedBy (this run HAS a launcher, session-d, and still
      // refuses: the launcher is not the owner).
      const before = captured.length;
      host.submit(JOB_OWNER, { runId: "c3-job", input: { value: "hi" }, launchedBy: "session-d" });
      await host.runQueue();
      const res = host.result("c3-job") as any;
      check(res.status === "failed", `C3 OK: an owner-targeted run with no owner fails (got ${res.status})`);
      // The error is a string; stringify it only when it is not, so
      // quoted phrases (C4's 'only "owner"') match unescaped.
      const errText3 = typeof res.error === "string" ? res.error : JSON.stringify(res.error ?? "");
      check(errText3.includes("no owner"), `C3 OK: the failure names no owner (got ${JSON.stringify(errText3.slice(0, 200))})`);
      check(captured.length === before, `C3 OK: the refused trap never reached the adapter (captured ${captured.length}, was ${before})`);
      check(resolvedEvents("c3-job").length === 0, `C3 OK: no job-owner-resolved event for the refused run`);
    }
    {
      // C4: refuse a non-owner target loudly (named targets belong
      // to BRA-50).
      const before = captured.length;
      host.submit(JOB_NAMED, { runId: "c4-job", input: { value: "hi" }, launchedBy: "session-d", owner: "session-l1" });
      await host.runQueue();
      const res = host.result("c4-job") as any;
      check(res.status === "failed", `C4 OK: a named-target run fails (got ${res.status})`);
      const errText4 = typeof res.error === "string" ? res.error : JSON.stringify(res.error ?? "");
      check(errText4.includes('only "owner"'), `C4 OK: the failure names only "owner" (got ${JSON.stringify(errText4.slice(0, 200))})`);
      check(captured.length === before, `C4 OK: the refused trap never reached the adapter (captured ${captured.length}, was ${before})`);
      check(resolvedEvents("c4-job").length === 0, `C4 OK: no job-owner-resolved event for the refused run`);
    }
    {
      // C5: untargeted jobs carry no tag and emit no event.
      host.submit(JOB_PLAIN, { runId: "c5-job", input: { value: "hi" }, launchedBy: "session-d", owner: "session-l1" });
      await host.runQueue();
      check(host.result("c5-job").status === "done", `C5 OK: untargeted run completes done (got ${host.result("c5-job").status})`);
      const last = captured[captured.length - 1];
      check(last?.target === undefined, `C5 OK: the untargeted trap arg carries no target (got ${JSON.stringify(last?.target)})`);
      check(last?.targetSession === undefined, `C5 OK: the untargeted trap arg carries no targetSession (got ${JSON.stringify(last?.targetSession)})`);
      check(resolvedEvents("c5-job").length === 0, `C5 OK: no job-owner-resolved event for the untargeted run`);
    }

    // --------------------------------------------- §D live runs
    console.log("\n=== §D live runs ===");
    {
      // D1: Director→lead, end to end — a run launched by
      // session-d with owner session-l1 targeting `owner`
      // enqueues a job tagged targetSession session-l1 (NOT
      // session-d). The drive blocks in the muse adapter's
      // waitForJobSync (no worker ever takes the job), so it
      // runs in a child process; the test polls /jobs for the
      // tag, then cancels the run as its owner.
      const dir1 = path.join(WORKDIR, `state-d1${ATTEMPT_SUFFIX}`);
      fs.mkdirSync(dir1, { recursive: true });
      const sub = cli(["run", JOB_OWNER, "--run-id", "d1-job", "--input", '{"value":"hi"}', "--state-dir", dir1, "--adapter", "muse", "--clock", "real", "--launched-by", "session-d", "--owner", "session-l1"]);
      check(sub.rc === 0, `D1 OK: submit with --launched-by + --owner exits 0 (got ${sub.rc}: ${(sub.out + sub.err).slice(0, 200)})`);
      check(sub.out.includes("RUN d1-job"), `D1 OK: submit prints RUN d1-job`);
      const child = spawn([BUN, path.join(ROOT, "src", "cli.ts"), "queue", "run", "--state-dir", dir1], {
        stdout: "ignore",
        stderr: "ignore",
        env: { ...process.env },
      });
      try {
        let job: any = null;
        const deadline = Date.now() + 30_000;
        while (Date.now() < deadline) {
          job = (await getJobs()).find((j) => j.runId === "d1-job");
          if (job) break;
          await sleep(100);
        }
        check(!!job, `D1 OK: the owner-targeted job reached the server queue`);
        if (job) {
          check(job.target === "owner", `D1 OK: the job record carries target "owner" (got ${JSON.stringify(job.target)})`);
          check(job.targetSession === "session-l1", `D1 OK: the job record carries targetSession session-l1 (got ${JSON.stringify(job.targetSession)})`);
          check(job.targetSession !== "session-d", `D1 OK: the tag is the owner, not the launcher`);
          check(job.status === "queued", `D1 OK: the job waits queued — no worker took it (got ${job.status})`);
        }
        const cancel = cli(["cancel", "d1-job", "--reason", "test done", "--owner", "session-l1", "--state-dir", dir1, "--server", SERVER_URL]);
        check(cancel.rc === 0, `D1 OK: cancel as owner exits 0 (got ${cancel.rc}: ${(cancel.out + cancel.err).slice(0, 200)})`);
        check(cancel.out.includes("CANCELLED d1-job"), `D1 OK: cancel prints CANCELLED d1-job`);
        const exited = await Promise.race([
          child.exited.then(() => true),
          sleep(15000).then(() => false),
        ]);
        check(exited, `D1 OK: the child drive exits after the cancel (did not hang)`);
        const st = cli(["status", "d1-job", "--state-dir", dir1]);
        check(st.out.includes("status: cancelled"), `D1 OK: status reads cancelled (got ${JSON.stringify(st.out.slice(0, 120))})`);
      } finally {
        try {
          child.kill(9);
        } catch { /* already exited */ }
        await child.exited;
      }
    }
    {
      // D2: no owner → the run fails loudly at dispatch and
      // enqueues nothing. The drive is synchronous: the trap
      // throws before the adapter is called, so nothing blocks.
      const dir2 = path.join(WORKDIR, `state-d2${ATTEMPT_SUFFIX}`);
      fs.mkdirSync(dir2, { recursive: true });
      const sub = cli(["run", JOB_OWNER, "--run-id", "d2-job", "--input", '{"value":"hi"}', "--state-dir", dir2, "--adapter", "muse", "--clock", "real", "--launched-by", "session-d"]);
      check(sub.rc === 0, `D2 OK: legacy-ownerless submit exits 0 (got ${sub.rc})`);
      const drive = cli(["queue", "run", "--state-dir", dir2]);
      check(drive.rc === 1, `D2 OK: the drive exits 1 for the failed run (got ${drive.rc})`);
      check((drive.out + drive.err).includes("no owner"), `D2 OK: the drive failure names no owner (got ${JSON.stringify((drive.out + drive.err).slice(0, 300))})`);
      check(!(await getJobs()).some((j) => j.runId === "d2-job"), `D2 OK: no job enqueued for the refused run`);
    }
    {
      // D3: named target → the run fails loudly at dispatch and
      // enqueues nothing.
      const dir3 = path.join(WORKDIR, `state-d3${ATTEMPT_SUFFIX}`);
      fs.mkdirSync(dir3, { recursive: true });
      const sub = cli(["run", JOB_NAMED, "--run-id", "d3-job", "--input", '{"value":"hi"}', "--state-dir", dir3, "--adapter", "muse", "--clock", "real", "--launched-by", "session-d", "--owner", "session-l1"]);
      check(sub.rc === 0, `D3 OK: named-target submit exits 0 (got ${sub.rc})`);
      const drive = cli(["queue", "run", "--state-dir", dir3]);
      check(drive.rc === 1, `D3 OK: the drive exits 1 for the failed run (got ${drive.rc})`);
      check((drive.out + drive.err).includes('only "owner"'), `D3 OK: the drive failure names only "owner" (got ${JSON.stringify((drive.out + drive.err).slice(0, 300))})`);
      check(!(await getJobs()).some((j) => j.runId === "d3-job"), `D3 OK: no job enqueued for the refused run`);
    }
    {
      // D4: the server accepts target/targetSession on a direct
      // /enqueue, and trapId dedup adopts the existing job without
      // changing the tag.
      const enq = await fetch(`${SERVER_URL}/enqueue`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ spec: "bra211b-echo", input: { value: "hi" }, runId: "d4-direct", trapId: "d4-direct/trap-0", target: "owner", targetSession: "session-l1" }),
      });
      check(enq.ok, `D4 OK: direct enqueue with target exits ${enq.status}`);
      const enqBody = (await enq.json()) as any;
      check(typeof enqBody.jobId === "string", `D4 OK: enqueue returns a jobId`);
      const found = (await getJobs()).find((j) => j.jobId === enqBody.jobId);
      check(found?.target === "owner", `D4 OK: the job record carries target "owner" (got ${JSON.stringify(found?.target)})`);
      check(found?.targetSession === "session-l1", `D4 OK: the job record carries targetSession session-l1 (got ${JSON.stringify(found?.targetSession)})`);
      const dup = await fetch(`${SERVER_URL}/enqueue`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ spec: "bra211b-echo", input: { value: "hi" }, runId: "d4-direct", trapId: "d4-direct/trap-0", target: "owner", targetSession: "session-l1" }),
      });
      const dupBody = (await dup.json()) as any;
      check(dupBody.deduped === true && dupBody.jobId === enqBody.jobId, `D4 OK: re-enqueue of the same trapId dedupes to the same job (got ${JSON.stringify(dupBody).slice(0, 120)})`);
      const again = (await getJobs()).find((j) => j.jobId === enqBody.jobId);
      check(again?.targetSession === "session-l1", `D4 OK: the deduped job keeps its tag`);
      const plain = await fetch(`${SERVER_URL}/enqueue`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ spec: "bra211b-echo", input: { value: "hi" }, runId: "d4-plain", trapId: "d4-plain/trap-0" }),
      });
      check(plain.ok, `D4 OK: direct enqueue without target exits ${plain.status}`);
      const plainBody = (await plain.json()) as any;
      const plainJob = (await getJobs()).find((j) => j.jobId === plainBody.jobId);
      check(plainJob?.target === null && plainJob?.targetSession === null, `D4 OK: an untargeted job carries nulls (got ${JSON.stringify(plainJob?.target)}/${JSON.stringify(plainJob?.targetSession)})`);
    }
    {
      // D5: direct adapter — the resolution is recorded in the
      // journal and the run completes in-process; there is no
      // dispatch choice to enforce. The echo worker is written
      // by the test and registered via --workers-config.
      const dir5 = path.join(WORKDIR, `state-d5${ATTEMPT_SUFFIX}`);
      fs.mkdirSync(dir5, { recursive: true });
      const workerScript = path.join(WORKDIR, `echo-worker${ATTEMPT_SUFFIX}.ts`);
      fs.writeFileSync(
        workerScript,
        `#!/usr/bin/env bun\n// Echo worker for BRA-211b D5: returns { value: input.value }.\nimport * as fs from "node:fs";\nfunction readPayloadArg(raw) { const t = raw ?? "{}"; if (!t.startsWith("agentts-file:")) return JSON.parse(t); return JSON.parse(fs.readFileSync(t.slice("agentts-file:".length), "utf8")); }\nconst payload = readPayloadArg(process.argv[2]);\nconst input = payload.input ?? {};\nconsole.log(JSON.stringify({ value: typeof input.value === "string" ? input.value : "" }));\n`,
      );
      const workersJson = path.join(WORKDIR, `workers-d5${ATTEMPT_SUFFIX}.json`);
      fs.writeFileSync(workersJson, JSON.stringify({ "bra211b-echo": workerScript }));
      const sub = cli(["run", JOB_OWNER, "--run-id", "d5-job", "--input", '{"value":"hi"}', "--state-dir", dir5, "--adapter", "direct", "--clock", "real", "--workers-config", workersJson, "--launched-by", "session-d", "--owner", "session-l1"]);
      check(sub.rc === 0, `D5 OK: direct submit exits 0 (got ${sub.rc}: ${(sub.out + sub.err).slice(0, 200)})`);
      const drive = cli(["queue", "run", "--adapter", "direct", "--workers-config", workersJson, "--state-dir", dir5]);
      check(drive.rc === 0, `D5 OK: direct drive exits 0 (got ${drive.rc}: ${(drive.out + drive.err).slice(0, 300)})`);
      const res = cli(["result", "d5-job", "--state-dir", dir5]);
      check(res.rc === 0 && JSON.parse(res.out).value === "hi", `D5 OK: result returns the echoed value (got ${JSON.stringify(res.out.slice(0, 120))})`);
      const reader = new Host({ stateDir: dir5, adapter: new MockAdapter({ gates: "hold" }) });
      const evs = reader.journal("d5-job").filter((e: any) => e.event === "job-owner-resolved");
      check(evs.length === 1, `D5 OK: exactly one job-owner-resolved event (got ${evs.length})`);
      check(evs[0]?.targetSession === "session-l1", `D5 OK: the event names targetSession session-l1`);
    }
    {
      // Identity hostile + cross-shift (+2): seeded prior-attempt
      // dirs derive the next unused suffix; empty derives "".
      const probe = fs.mkdtempSync(path.join(WORKDIR, "identity-probe-"));
      const emptyDerives = deriveAttemptSuffix(probe) === "";
      fs.mkdirSync(path.join(probe, "state-d1"));
      fs.mkdirSync(path.join(probe, "state-d1-a2"));
      check(
        emptyDerives && deriveAttemptSuffix(probe) === "-a3",
        `IDENTITY HOSTILE OK: seeded state-d1+state-d1-a2 derives -a3, empty derives ""`,
      );
      // Cross-shift: this attempt's namespaced dirs are distinct
      // and all exist under the carried WORKDIR, re-derivation
      // over that WORKDIR moves to the next suffix (a retry never
      // reuses this attempt's dirs), and the fixed runId literal
      // inside the namespaced dir is unchanged.
      const dirs = ["state-d1", "state-d2", "state-d3", "state-d5"].map((d) => `${d}${ATTEMPT_SUFFIX}`);
      const reader = new Host({ stateDir: path.join(WORKDIR, dirs[0]), adapter: new MockAdapter({ gates: "hold" }) });
      check(
        new Set(dirs).size === dirs.length &&
          dirs.every((d) => fs.existsSync(path.join(WORKDIR, d))) &&
          deriveAttemptSuffix(WORKDIR) !== ATTEMPT_SUFFIX &&
          reader.result("d1-job").status === "cancelled",
        `IDENTITY CROSS-SHIFT OK: namespaced dirs ${JSON.stringify(dirs)} distinct+present, next derivation differs from ${JSON.stringify(ATTEMPT_SUFFIX)}, runId d1-job literal unchanged (cancelled)`,
      );
    }
  } finally {
    await stopServer();
  }
  const n = FAILURES.length;
  console.log(n === 0 ? "\nPASS bra211b" : `\nFAIL bra211b: ${n} failure(s)`);
  if (n > 0) for (const f of FAILURES) console.log(`  - ${f}`);
  return n === 0 ? 0 : 1;
}

process.exit(await main());
