#!/usr/bin/env bun
/**
 * Tests for launch attribution + run visibility + run cancel
 * (Linear BRA-211, Worker A).
 *
 * BRA-211 records who launched a workflow AND who owns it — two
 * fields, not one (addendum, Nov 20 21:03 PST, settled with the
 * Exec). `launchedBy` is provenance: the session that submitted the
 * run. `owner` is the session that executes and drives it; only a
 * job-looping session (a lead) can be an owner, and the engine
 * records the owner as given without validating lead-ness — the
 * launcher names a lead as owner, and the Director launches with
 * owner set to the lead and never owns. `host.submit()` takes both
 * (CLI `--launched-by` / `--owner`, env $AGENTTS_LAUNCHED_BY /
 * $AGENTTS_OWNER fallbacks), stored on the queue entry and stamped
 * on the run entry at start; run/call children and fork branches
 * inherit both from the parent. `agentts status` shows both;
 * `agentts runs [--owner S] [--launched-by S]` lists runs (newest
 * first, default 50 rows) — filtering by owner is the primary
 * query (the runs a lead drives), by launchedBy the provenance
 * query. Visibility is pull-only: no push/notification path, no
 * long-poll progress-watch command. `agentts cancel <runId>` flips
 * the queue entry to "cancelled" and journals a `run-cancelled`
 * event, and the driver never drives a cancelled run again — a
 * cancel landing mid-drive wins over the drive's outcome. Cancel
 * is check-then-act: before advancing a run (each drive step),
 * the driver re-reads the run's cancelled flag from the live queue
 * (runQueue checks before the first slice, driveToCompletion
 * checks before each step); the run's state is the source of
 * truth. A slice already in flight when the cancel lands finishes,
 * then the drive stops — the final flip is the backstop that
 * discards its outcome. The owner
 * OR the launcher may cancel an attributed run; any other session
 * is refused. A run with neither recorded takes the legacy operator
 * path. `runStatusFromJournal` treats a run-cancelled event as
 * terminal and sticky within its drive segment (a segment starts
 * at a lifecycle "started" event, so a re-submitted runId starts a
 * fresh segment and an old cancel does not stick to the new run).
 * Scope line (BRA-211 comment 00830b48, BRA-160 comment 9801fe71):
 * this issue RECORDS the fields and resolves the pseudo-name; it
 * does NOT enforce routing — owner-routed dispatch, owner
 * failure/reassignment, and dead-owner detection are the
 * scheduler's job (BRA-160). Worker B tags + resolves only.
 *
 *   A. The inventory check passes (suite-inventory.json agrees with
 *      run.sh's section definitions on slug + tier).
 *   B. `tsc --noEmit` is clean (CLI/host are not workflows, so there
 *      is no `agentts check` gate — tsc + tier 1 is the gate, stated
 *      explicitly).
 *   C. Host-level units, in-process against a scratch state dir
 *      (mock adapter): submit records launchedBy + owner (queue
 *      entry, run entry after start, runAttribution), owner-only
 *      submit, legacy submit records neither, runStatusFromJournal
 *      (every lifecycle value, the run-cancelled cases, the
 *      fresh-segment rule), cancel refuses terminal runs and
 *      foreign/anonymous sessions, cancel by owner and by launcher
 *      both succeed, cancel flips + journals + result() reports
 *      cancelled, legacy cancel, cancel of an unknown run,
 *      run/call-child inheritance of launchedBy + owner (via the
 *      BRA-105 parent-gate fixture: the held child's run entry
 *      carries the parent's launcher and owner).
 *   D. Live runs through the CLI on direct against a scratch state
 *      dir, asserting outputs AND on-disk state: submit with/without
 *      --launched-by/--owner (status shows both, result completes),
 *      runs list (all, filtered by owner, filtered by launcher,
 *      both filters combined, --json, --limit), cancel mid-flight
 *      (gate-held run: cancel as owner, re-drive, still cancelled;
 *      result + status report cancelled), cancel refusals (already
 *      cancelled, already done, foreign session, anonymous),
 *      cancel by the launcher (not the owner) succeeds,
 *      server-job cancellation (a job enqueued for the run is
 *      cancelled by the CLI cancel), size regression (200 runs: the
 *      default list stays 50 rows and under the ~60KB trap cap),
 *      check-then-act mid-drive cancel (a 10-sleep run driven in a
 *      child process, cancelled as owner after the first sleep:
 *      the drive stops early — fewer than 10 trap-dispatches, no
 *      lifecycle completed, status cancelled, no ledger entry).
 *      The pre-first-slice check in runQueue is the same helper
 *      (isRunCancelled) as the per-step check; it has no
 *      deterministic in-process test — the window is an await
 *      inside runQueue that the test cannot interleave with — so
 *      D8 proves the loop check and the helper is shared.
 *   F. Idempotency key on submit (gap backlog #1, added Dec 22):
 *      Host.submit + CLI --idempotency-key — duplicate submit
 *      returns the existing run (DUPLICATE, named) with exactly
 *      one queue entry and the key persisted on it; same key with
 *      a different workflow/input refuses by name; a fresh Host
 *      replays a done/cancelled keyed run from the persisted key
 *      (cross-shift); enqueue dedups on canonical input (key
 *      order is not identity); empty/whitespace/over-long keys and
 *      a valueless CLI flag refuse instead of submitting unkeyed;
 *      unkeyed submits are unchanged.
 *
 * Notes, stated plainly:
 * - A throwaway worker server runs on a random port and
 *   AGENTTS_WORKER_SERVER points at it before any submit: a
 *   Host's notifyEvent posts to the default port 18741 otherwise
 *   — the production server — and test events must never land
 *   there (BRA-133). The state dir is wiped at startup so re-runs
 *   are hermetic (the queue registry keeps run IDs forever).
 * - The live runs' leaf execs inherit this process's env, so
 *   DQUICKTS and TMPDIR must be set (run.sh sets DQUICKTS when
 *   it runs this test; TMPDIR is set here when absent).
 * - Re-submitting a runId after a terminal state leaves TWO queue
 *   entries with that id, and result()/runAttribution() read the
 *   FIRST — that is pre-existing behavior for done/failed runs
 *   too (re-using runIds is discouraged; the CLI generates unique
 *   ones), not something BRA-211 changes. The segment rule in
 *   runStatusFromJournal is what keeps the *journal* view correct
 *   across a re-submit; the queue-entry view still reads the first
 *   entry.
 * - Trap-stdout budget: exec-trap stdout caps at ~60KB (Quality probe:
 *   59,561 B passes, 64,111 B crashes). `agentts runs` therefore
 *   defaults to 50 rows; case D-size proves the bound with 200
 *   runs in the queue.
 *
 *   DQUICKTS=$HOME/workspace/dquickts-build-minimal
 *   bun tests/test-bra211a.ts
 *   (run.sh sets DQUICKTS when it runs this in tier 1.)
 *   Exit 0 on PASS, 1 on any mismatch.
 *
 * Tier-1 delta (measured in the copy, post-BRA-159 baseline
 * 47 sections / 1759 OK): +1 section (bra211a), +137 OK — the
 * standalone count and the tier-1 delta agree (137 ` OK:` lines in
 * the copy's tier-1 bra211a.log).
 */
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { spawn, type Subprocess } from "bun";
import { spawnSync } from "node:child_process";
import { Host } from "../src/host";
import { MockAdapter } from "../plugins/mock/src/mock-adapter";
import { runStatusFromJournal } from "../src/task-backend";
import { summarizeRun } from "../src/run-summary";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const HELLO = path.join(ROOT, "workflows", "library", "hello.ts");
const GATE = path.join(DIR, "workflows", "workflow-bra211a-gate.ts");
const SLEEPS = path.join(DIR, "workflows", "workflow-bra211a-sleeps.ts");
const PARENT_GATE = path.join(DIR, "workflows", "workflow-bra105-parent-gate.ts");
const WORKDIR = process.env.BRA211A_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "bra211a-"));
fs.mkdirSync(WORKDIR, { recursive: true });
fs.mkdirSync(path.join(WORKDIR, "tmp"), { recursive: true });
if (!process.env.TMPDIR) process.env.TMPDIR = path.join(WORKDIR, "tmp");
// Per-attempt identity (BACKLOG 12469/12528): D8's state-d8 dirs
// persist under WORKDIR across a section-level rc137 retry, and the
// fixed d8-sleeps runId then collides with attempt 1's settled run.
// Derive the attempt suffix from prior-attempt state: first unused
// of "", "-a2", "-a3", ... probing state-d8<suffix>; the first
// attempt keeps today's exact state-d8 / d8-sleeps names. State-dir
// namespacing alone suffices — the runId lives inside that dir.
function deriveAttemptSuffix(workdir: string): string {
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? "" : `-a${n}`;
    if (!fs.existsSync(path.join(workdir, `state-d8${suffix}`))) return suffix;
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

// Named bounds: a CLI leg under drive load can take minutes to
// spawn; an unnamed spawnSync collapses a signal kill to rc1 and
// drops signal/error/elapsed (rotation 71 D8: the late cancel
// named neither half of its own latency). Capture all three.
const CLI_TIMEOUT_MS = 900_000;
const CLI_MAX_BUFFER_BYTES = 16 * 1024 * 1024;
const SERVER_UP_DEADLINE_MS = 120_000;

function cli(args: string[]): { rc: number; out: string; err: string; signal: string | null; error: string | null; elapsedMs: number; detail: string } {
  const t0 = Date.now();
  const r = spawnSync(BUN, [path.join(ROOT, "src", "cli.ts"), ...args], {
    encoding: "utf8",
    cwd: ROOT,
    env: { ...process.env },
    timeout: CLI_TIMEOUT_MS,
    maxBuffer: CLI_MAX_BUFFER_BYTES,
  });
  const elapsedMs = Date.now() - t0;
  const signal = r.signal ?? null;
  const error = r.error ? String((r.error as any).code ?? r.error.message ?? r.error) : null;
  const detail = `rc=${r.status ?? "null"} signal=${signal ?? "none"} error=${error ?? "none"} elapsedMs=${elapsedMs} boundMs=${CLI_TIMEOUT_MS} stdoutTail=${JSON.stringify((r.stdout ?? "").slice(-200))} stderrTail=${JSON.stringify((r.stderr ?? "").slice(-200))}`;
  return { rc: r.status ?? 1, out: r.stdout ?? "", err: r.stderr ?? "", signal, error, elapsedMs, detail };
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
    if (Date.now() > deadline) {
      try { server.kill(9); } catch { /* already dead */ }
      throw new Error(`bra211a server did not come up within SERVER_UP_DEADLINE_MS=${SERVER_UP_DEADLINE_MS}`);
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
      const inv = readJson(path.join(ROOT, "suite-inventory.json"));
      const slugs = Array.isArray(inv?.sections) ? inv.sections.map((s: any) => s.slug) : [];
      check(slugs.includes("bra211a"), `INVENTORY OK: suite-inventory.json lists bra211a`);
      const runSh = fs.readFileSync(path.join(ROOT, "run.sh"), "utf8");
      check(runSh.includes("section bra211a "), `INVENTORY OK: run.sh defines section bra211a`);
    }

    // --------------------------------------------- §B tsc
    console.log("\n=== §B tsc ===");
    {
      const r = spawnSync(BUN, ["x", "tsc", "--noEmit"], {
        encoding: "utf8",
        cwd: ROOT,
        env: { ...process.env },
      });
      check(r.status === 0, `TSC OK: tsc --noEmit exits 0 (got ${r.status}: ${(r.stdout + r.stderr).slice(0, 500)})`);
    }

    // --------------------------------------------- §C Host-level units
    console.log("\n=== §C Host-level units ===");
    const host = new Host({ stateDir: STATE_DIR, adapter: new MockAdapter({ gates: "hold" }) });
    const queueEntry = (runId: string) =>
      (host.readQueue() as any[]).find((e) => e.runId === runId);
    {
      // C1: submit records launchedBy + owner (queue entry +
      // runAttribution). The Director→lead shape: launched by the
      // Director session, owned by the lead session.
      const { runId } = host.submit(HELLO, { runId: "c1-hello", input: { name: "World" }, launchedBy: "session-d", owner: "session-l1" });
      check(runId === "c1-hello", `C1 OK: submit returns the requested runId`);
      check(queueEntry("c1-hello")?.launchedBy === "session-d", `C1 OK: queue entry carries launchedBy session-d`);
      check(queueEntry("c1-hello")?.owner === "session-l1", `C1 OK: queue entry carries owner session-l1`);
      const attr = host.runAttribution("c1-hello") as any;
      check(attr?.launchedBy === "session-d", `C1 OK: runAttribution returns launchedBy session-d`);
      check(attr?.owner === "session-l1", `C1 OK: runAttribution returns owner session-l1`);
      // Drive it: hello completes, so its registry entry is deleted
      // on the terminal first slice (BRA-70) — the run entry is only
      // observable while a run is non-terminal. The gate fixture
      // below proves the stamp: it suspends held, so its entry
      // persists.
      await host.runQueue();
      check(host.result("c1-hello").status === "done", `C1 OK: hello completes done (got ${host.result("c1-hello").status})`);
      const { runId: heldId } = host.submit(GATE, { runId: "c1-gate", launchedBy: "session-d", owner: "session-l1" });
      check(heldId === "c1-gate", `C1 OK: gate run submits`);
      await host.runQueue();
      check(queueEntry("c1-gate")?.status === "held", `C1 OK: gate run suspends held (got ${queueEntry("c1-gate")?.status})`);
      const runEntry = readJson(path.join(STATE_DIR, "runs", "c1-gate.json"));
      check(runEntry?.launchedBy === "session-d", `C1 OK: run entry stamped launchedBy session-d (got ${JSON.stringify(runEntry?.launchedBy)})`);
      check(runEntry?.owner === "session-l1", `C1 OK: run entry stamped owner session-l1 (got ${JSON.stringify(runEntry?.owner)})`);
    }
    {
      // C1b: owner-only submit — an owner with no launcher recorded.
      host.submit(HELLO, { runId: "c1b-hello", input: { name: "World" }, owner: "session-l1" });
      check(queueEntry("c1b-hello")?.owner === "session-l1", `C1b OK: queue entry carries owner without a launcher`);
      check(queueEntry("c1b-hello")?.launchedBy === undefined, `C1b OK: queue entry has no launchedBy without --launched-by`);
      const attr = host.runAttribution("c1b-hello") as any;
      check(attr?.owner === "session-l1" && attr?.launchedBy === undefined, `C1b OK: runAttribution returns owner only`);
      await host.runQueue();
      check(host.result("c1b-hello").status === "done", `C1b OK: owner-only run completes done`);
    }
    {
      // C2: legacy submit records no launcher and no owner.
      host.submit(HELLO, { runId: "c2-hello", input: { name: "World" } });
      check(queueEntry("c2-hello")?.launchedBy === undefined, `C2 OK: queue entry has no launchedBy without --launched-by`);
      check(queueEntry("c2-hello")?.owner === undefined, `C2 OK: queue entry has no owner without --owner`);
      check(
        (host.runAttribution("c2-hello") as any)?.launchedBy === undefined,
        `C2 OK: runAttribution has no launchedBy for a legacy run`,
      );
      check(
        (host.runAttribution("c2-hello") as any)?.owner === undefined,
        `C2 OK: runAttribution has no owner for a legacy run`,
      );
      check(host.runAttribution("no-such-run") === null, `C2 OK: runAttribution returns null for an unknown run`);
      await host.runQueue();
    }
    {
      // C3: runStatusFromJournal — every lifecycle value + the
      // run-cancelled cases + the fresh-segment rule.
      const L = (lifecycle: string) => ({ event: "lifecycle", lifecycle });
      const C = { event: "run-cancelled", runId: "x", reason: "test" };
      const cases: Array<[any[], string, string]> = [
        [[], "unknown", "empty journal"],
        [[L("started")], "started", "just started"],
        [[L("started"), L("suspended")], "suspended", "suspended"],
        [[L("started"), L("completed")], "done", "completed"],
        [[L("started"), L("failed")], "failed", "failed"],
        [[{ event: "run-cancelled", runId: "x", reason: "t" }], "cancelled", "cancel alone, no lifecycle"],
        [[L("started"), C], "cancelled", "cancel after start"],
        [[L("started"), C, L("completed")], "cancelled", "cancel sticky: slice completes after the cancel"],
        [[L("started"), C, L("started"), L("completed")], "done", "fresh segment: re-submitted run completes"],
        [[L("started"), C, L("started"), L("suspended")], "suspended", "fresh segment: re-submitted run suspends"],
        [[L("started"), L("suspended"), C], "cancelled", "cancel of a held run"],
      ];
      for (const [events, expected, name] of cases) {
        check(runStatusFromJournal(events) === expected, `C3 OK: status ${name} -> ${expected} (got ${runStatusFromJournal(events)})`);
      }
    }
    {
      // C4: cancel refuses a terminal run.
      let threw = "";
      try {
        host.cancelWorkflowRun("c1-hello", { reason: "too late" });
      } catch (e) {
        threw = e instanceof Error ? e.message : String(e);
      }
      check(threw.includes("already done"), `C4 OK: cancel of a done run refuses with 'already done' (got ${JSON.stringify(threw)})`);
      check(queueEntry("c1-hello")?.status === "done", `C4 OK: the done run's queue entry is untouched by the refused cancel`);
    }
    {
      // C5: cancel attribution — foreign, anonymous, then the owner,
      // then the launcher. The run is launched by session-d and
      // owned by session-l1 (the Director→lead shape): either may
      // cancel; a third session may not.
      host.submit(HELLO, { runId: "c5-hello", input: { name: "World" }, launchedBy: "session-d", owner: "session-l1" });
      let threw = "";
      try {
        host.cancelWorkflowRun("c5-hello", { reason: "x", cancelledBy: "session-s2" });
      } catch (e) {
        threw = e instanceof Error ? e.message : String(e);
      }
      check(
        threw.includes("session-d") && threw.includes("session-l1") && threw.includes("session-s2"),
        `C5 OK: foreign cancel refuses naming launcher, owner and intruder (got ${JSON.stringify(threw)})`,
      );
      check(queueEntry("c5-hello")?.status === "queued", `C5 OK: the refused cancel leaves the run queued`);
      threw = "";
      try {
        host.cancelWorkflowRun("c5-hello", { reason: "x" });
      } catch (e) {
        threw = e instanceof Error ? e.message : String(e);
      }
      check(
        threw.includes("--launched-by session-d") && threw.includes("--owner session-l1"),
        `C5 OK: anonymous cancel of an attributed run refuses naming both sessions (got ${JSON.stringify(threw)})`,
      );
      const out = host.cancelWorkflowRun("c5-hello", { reason: "owner cancels", cancelledBy: "session-l1" });
      check(out.status === "cancelled", `C5 OK: the owner cancels its own run`);
      check(queueEntry("c5-hello")?.status === "cancelled", `C5 OK: queue entry flips to cancelled`);
      check(queueEntry("c5-hello")?.cancelReason === "owner cancels", `C5 OK: queue entry records the cancel reason`);
      const events = host.journal("c5-hello");
      check(events.some((e: any) => e.event === "run-cancelled" && e.reason === "owner cancels"), `C5 OK: journal carries the run-cancelled event`);
      check(runStatusFromJournal(events) === "cancelled", `C5 OK: journal status reads cancelled`);
      check(host.result("c5-hello").status === "cancelled", `C5 OK: result() reports cancelled (got ${host.result("c5-hello").status})`);
      // A cancelled run is never driven again.
      await host.runQueue();
      check(queueEntry("c5-hello")?.status === "cancelled", `C5 OK: a re-drive leaves the cancelled entry cancelled`);
      // Cancelling it again refuses.
      threw = "";
      try {
        host.cancelWorkflowRun("c5-hello", { reason: "again", cancelledBy: "session-l1" });
      } catch (e) {
        threw = e instanceof Error ? e.message : String(e);
      }
      check(threw.includes("already cancelled"), `C5 OK: cancelling a cancelled run refuses (got ${JSON.stringify(threw)})`);
      // The launcher (not the owner) may cancel too.
      host.submit(HELLO, { runId: "c5b-hello", input: { name: "World" }, launchedBy: "session-d", owner: "session-l1" });
      const out2 = host.cancelWorkflowRun("c5b-hello", { reason: "launcher cancels", cancelledBy: "session-d" });
      check(out2.status === "cancelled", `C5 OK: the launcher cancels its own run (owner is a different session)`);
      check(queueEntry("c5b-hello")?.status === "cancelled", `C5 OK: launcher cancel flips the entry`);
    }
    {
      // C6: legacy cancel — a run with no launcher recorded takes
      // the operator path.
      host.submit(HELLO, { runId: "c6-hello", input: { name: "World" } });
      const out = host.cancelWorkflowRun("c6-hello", { reason: "operator" });
      check(out.status === "cancelled", `C6 OK: an unattributed run cancels without a session`);
      check(queueEntry("c6-hello")?.status === "cancelled", `C6 OK: legacy cancel flips the entry`);
    }
    {
      // C7: cancel of an unknown run refuses.
      let threw = "";
      try {
        host.cancelWorkflowRun("no-such-run", { reason: "x" });
      } catch (e) {
        threw = e instanceof Error ? e.message : String(e);
      }
      check(threw.includes("no run no-such-run"), `C7 OK: cancel of an unknown run refuses (got ${JSON.stringify(threw)})`);
    }
    {
      // C8: run/call-child inheritance — the BRA-105 parent-gate
      // fixture suspends its child at a gate; the held child's run
      // entry carries the parent's launcher AND owner.
      const { runId } = host.submit(PARENT_GATE, { runId: "c8-parent", launchedBy: "session-d", owner: "session-l1" });
      check(runId === "c8-parent", `C8 OK: parent-gate submits`);
      await host.runQueue();
      check(queueEntry("c8-parent")?.status === "held", `C8 OK: parent suspends held at the child gate (got ${queueEntry("c8-parent")?.status})`);
      const parentEvents = host.journal("c8-parent");
      const childEv = [...parentEvents].reverse().find((e: any) => e.event === "run-child" && typeof e.childRunId === "string");
      check(!!childEv, `C8 OK: parent journal names the child run`);
      if (childEv) {
        const childRunId = (childEv as any).childRunId as string;
        const childEntry = readJson(path.join(STATE_DIR, "runs", `${childRunId.replace(/\//g, "_")}.json`))
          ?? readJson(path.join(STATE_DIR, "runs", `${childRunId}.json`));
        // The run entry file is named by prefixFor(runId): find it by
        // scanning the runs dir when the direct guess misses.
        let entry = childEntry;
        if (!entry) {
          for (const f of fs.readdirSync(path.join(STATE_DIR, "runs"))) {
            const parsed = readJson(path.join(STATE_DIR, "runs", f));
            if (parsed?.runId === childRunId) {
              entry = parsed;
              break;
            }
          }
        }
        check(entry?.launchedBy === "session-d", `C8 OK: held child run entry inherits launchedBy session-d (got ${JSON.stringify(entry?.launchedBy)})`);
        check(entry?.owner === "session-l1", `C8 OK: held child run entry inherits owner session-l1 (got ${JSON.stringify(entry?.owner)})`);
        check(entry?.parentRunId === "c8-parent", `C8 OK: child entry records its parent`);
      }
    }

    // --------------------------------------------- §D live CLI runs
    console.log("\n=== §D live CLI runs ===");
    {
      // D1: submit with --launched-by + --owner; status shows both;
      // result completes. Director→lead shape: launched by
      // session-d, owned by session-l1.
      const sub = cli(["run", HELLO, "--run-id", "d1-hello", "--input", '{"name":"World"}', "--state-dir", STATE_DIR, "--adapter", "direct", "--clock", "real", "--launched-by", "session-d", "--owner", "session-l1"]);
      check(sub.rc === 0, `D1 OK: submit with --launched-by + --owner exits 0 (got ${sub.rc}: ${(sub.out + sub.err).slice(0, 200)})`);
      check(sub.out.includes("RUN d1-hello"), `D1 OK: submit prints RUN d1-hello`);
      check(sub.out.includes("launched by: session-d"), `D1 OK: submit prints the launcher (got ${JSON.stringify(sub.out.slice(0, 140))})`);
      check(sub.out.includes("owner: session-l1"), `D1 OK: submit prints the owner (got ${JSON.stringify(sub.out.slice(0, 140))})`);
      const drive = cli(["queue", "run", "--state-dir", STATE_DIR, "--gates", "hold"]);
      check(drive.rc === 0, `D1 OK: queue run exits 0`);
      const st = cli(["status", "d1-hello", "--state-dir", STATE_DIR]);
      check(st.rc === 0, `D1 OK: status exits 0`);
      check(st.out.includes("status: done"), `D1 OK: status reads done (got ${JSON.stringify(st.out.slice(0, 200))})`);
      check(st.out.includes("submitted by session-d"), `D1 OK: status shows submitted by session-d in plain words`);
      check(st.out.includes("driven by session-l1"), `D1 OK: status shows driven by session-l1 in plain words`);
      check(st.out.includes("What ran:") && st.out.includes("What failed:") && st.out.includes("Next step:"), `D1 OK: status is a plain-words summary (what ran/failed/next step), not jargon keys alone`);
      check(!st.out.includes("launchedBy:") && !st.out.includes('{"event"'), `D1 OK: status carries no jargon-key lines or raw event JSON`);
      const res = cli(["result", "d1-hello", "--state-dir", STATE_DIR]);
      check(res.rc === 0 && JSON.parse(res.out).greeting === "Hello, World!", `D1 OK: result returns the greeting`);
    }
    {
      // D2: submit without either flag; status shows (none) for both.
      const sub = cli(["run", HELLO, "--run-id", "d2-hello", "--input", '{"name":"World"}', "--state-dir", STATE_DIR, "--adapter", "direct", "--clock", "real"]);
      check(sub.rc === 0, `D2 OK: legacy submit exits 0`);
      check(!sub.out.includes("launched by:"), `D2 OK: legacy submit prints no launcher line`);
      check(!sub.out.includes("owner:"), `D2 OK: legacy submit prints no owner line`);
      const drive = cli(["queue", "run", "--state-dir", STATE_DIR, "--gates", "hold"]);
      check(drive.rc === 0, `D2 OK: queue run exits 0`);
      const st = cli(["status", "d2-hello", "--state-dir", STATE_DIR]);
      check(!st.out.includes("submitted by"), `D2 OK: status invents no submitter for a legacy run`);
      check(!st.out.includes("driven by"), `D2 OK: status invents no driver for a legacy run`);
    }
    {
      // D3: runs list — all, filtered by owner, filtered by
      // launcher, both filters combined, --json, --limit. The two
      // filters differ: c1b-hello has an owner but no launcher, so
      // --owner keeps it and --launched-by drops it.
      const all = cli(["runs", "--state-dir", STATE_DIR]);
      check(all.rc === 0, `D3 OK: runs exits 0`);
      for (const id of ["d1-hello", "d2-hello", "c1-hello", "c5-hello"]) {
        check(all.out.includes(id), `D3 OK: runs lists ${id}`);
      }
      check(all.out.includes("launchedBy=session-d"), `D3 OK: runs rows carry launchedBy`);
      check(all.out.includes("owner=session-l1"), `D3 OK: runs rows carry owner`);
      const owned = cli(["runs", "--owner", "session-l1", "--state-dir", STATE_DIR]);
      check(owned.rc === 0, `D3 OK: runs --owner exits 0`);
      check(owned.out.includes("d1-hello") && owned.out.includes("c1-hello") && owned.out.includes("c1b-hello"), `D3 OK: --owner keeps the lead's runs (incl. owner-only c1b-hello)`);
      check(!owned.out.includes("d2-hello"), `D3 OK: --owner drops the unattributed run`);
      const launched = cli(["runs", "--launched-by", "session-d", "--state-dir", STATE_DIR]);
      check(launched.rc === 0, `D3 OK: runs --launched-by exits 0`);
      check(launched.out.includes("d1-hello") && launched.out.includes("c1-hello"), `D3 OK: --launched-by keeps the Director's runs`);
      check(!launched.out.includes("d2-hello") && !launched.out.includes("c1b-hello"), `D3 OK: --launched-by drops the unattributed run and the owner-only run`);
      const both = cli(["runs", "--owner", "session-l1", "--launched-by", "session-d", "--state-dir", STATE_DIR]);
      check(both.rc === 0, `D3 OK: runs with both filters exits 0`);
      check(both.out.includes("d1-hello") && !both.out.includes("c1b-hello"), `D3 OK: combined filters keep only runs matching both`);
      const none = cli(["runs", "--owner", "session-l1", "--launched-by", "session-s2", "--state-dir", STATE_DIR]);
      check(none.out.includes("no runs"), `D3 OK: combined filters with no match report no runs (got ${JSON.stringify(none.out.slice(0, 120))})`);
      const json = cli(["runs", "--json", "--state-dir", STATE_DIR]);
      check(json.rc === 0, `D3 OK: runs --json exits 0`);
      const rows = JSON.parse(json.out) as any[];
      check(Array.isArray(rows) && rows.length >= 4, `D3 OK: --json parses to ${rows.length} rows`);
      check(rows.every((r) => typeof r.runId === "string" && typeof r.status === "string" && "launchedBy" in r && "owner" in r && typeof r.workflow === "string"), `D3 OK: --json rows carry runId/status/launchedBy/owner/workflow`);
      check(rows.find((r) => r.runId === "c5-hello")?.status === "cancelled", `D3 OK: --json row for the cancelled run reads cancelled`);
      check(rows.find((r) => r.runId === "c1b-hello")?.owner === "session-l1" && rows.find((r) => r.runId === "c1b-hello")?.launchedBy === null, `D3 OK: --json owner-only row carries owner and null launchedBy`);
      const limited = cli(["runs", "--limit", "2", "--state-dir", STATE_DIR]);
      const lines = limited.out.split("\n").filter((l) => l.trim().length > 0);
      check(lines.length === 2, `D3 OK: --limit 2 prints exactly 2 rows (got ${lines.length})`);
    }
    {
      // D4: cancel mid-flight — a gate-held run, cancelled by its
      // OWNER (not its launcher): cancel, re-drive, still
      // cancelled; result + status report cancelled.
      const sub = cli(["run", GATE, "--run-id", "d4-gate", "--state-dir", STATE_DIR, "--adapter", "direct", "--clock", "real", "--gates", "hold", "--launched-by", "session-d", "--owner", "session-l1"]);
      check(sub.rc === 0, `D4 OK: gate run submits`);
      const drive = cli(["queue", "run", "--state-dir", STATE_DIR, "--gates", "hold"]);
      check(drive.rc === 0, `D4 OK: queue run exits 0`);
      const st1 = cli(["status", "d4-gate", "--state-dir", STATE_DIR]);
      check(st1.out.includes("status: held") || st1.out.includes("status: suspended"), `D4 OK: gate run suspends held (got ${JSON.stringify(st1.out.slice(0, 120))})`);
      const cancel = cli(["cancel", "d4-gate", "--reason", "test cancels", "--owner", "session-l1", "--state-dir", STATE_DIR, "--server", SERVER_URL]);
      check(cancel.rc === 0, `D4 OK: cancel as owner exits 0 (got ${cancel.rc}: ${(cancel.out + cancel.err).slice(0, 300)})`);
      check(cancel.out.includes("CANCELLED d4-gate"), `D4 OK: cancel prints CANCELLED d4-gate (got ${JSON.stringify(cancel.out.slice(0, 120))})`);
      const redrive = cli(["queue", "run", "--state-dir", STATE_DIR, "--gates", "hold"]);
      check(redrive.rc === 0, `D4 OK: re-drive exits 0`);
      const st2 = cli(["status", "d4-gate", "--state-dir", STATE_DIR]);
      check(st2.out.includes("status: cancelled"), `D4 OK: status still reads cancelled after a re-drive (got ${JSON.stringify(st2.out.slice(0, 160))})`);
      const res = cli(["result", "d4-gate", "--state-dir", STATE_DIR]);
      check(res.out.includes("cancelled"), `D4 OK: result reports cancelled (got ${JSON.stringify(res.out.slice(0, 160))})`);
    }
    {
      // D5: cancel refusals — already cancelled, already done,
      // foreign session, anonymous — then cancel by the LAUNCHER
      // (not the owner) succeeds.
      const again = cli(["cancel", "d4-gate", "--reason", "again", "--owner", "session-l1", "--state-dir", STATE_DIR, "--server", SERVER_URL]);
      check(again.rc === 1, `D5 OK: cancelling a cancelled run exits 1 (got ${again.rc})`);
      check((again.out + again.err).includes("already cancelled"), `D5 OK: refusal names already cancelled`);
      const done = cli(["cancel", "d1-hello", "--reason", "too late", "--launched-by", "session-d", "--state-dir", STATE_DIR, "--server", SERVER_URL]);
      check(done.rc === 1, `D5 OK: cancelling a done run exits 1 (got ${done.rc})`);
      check((done.out + done.err).includes("already done"), `D5 OK: refusal names already done`);
      const sub = cli(["run", GATE, "--run-id", "d5-gate", "--state-dir", STATE_DIR, "--adapter", "direct", "--clock", "real", "--gates", "hold", "--launched-by", "session-d", "--owner", "session-l1"]);
      check(sub.rc === 0, `D5 OK: second gate run submits`);
      const foreign = cli(["cancel", "d5-gate", "--reason", "intruder", "--launched-by", "session-s2", "--state-dir", STATE_DIR, "--server", SERVER_URL]);
      check(foreign.rc === 1, `D5 OK: foreign cancel exits 1 (got ${foreign.rc})`);
      check((foreign.out + foreign.err).includes("session-d") && (foreign.out + foreign.err).includes("session-l1") && (foreign.out + foreign.err).includes("session-s2"), `D5 OK: foreign refusal names launcher, owner and intruder`);
      const anon = cli(["cancel", "d5-gate", "--reason", "anon", "--state-dir", STATE_DIR, "--server", SERVER_URL]);
      check(anon.rc === 1, `D5 OK: anonymous cancel of an attributed run exits 1 (got ${anon.rc})`);
      check((anon.out + anon.err).includes("--launched-by session-d") && (anon.out + anon.err).includes("--owner session-l1"), `D5 OK: anonymous refusal names both sessions`);
      // The launcher (not the owner) cancels it.
      const byLauncher = cli(["cancel", "d5-gate", "--reason", "launcher cancels", "--launched-by", "session-d", "--state-dir", STATE_DIR, "--server", SERVER_URL]);
      check(byLauncher.rc === 0, `D5 OK: cancel by the launcher exits 0 (got ${byLauncher.rc}: ${(byLauncher.out + byLauncher.err).slice(0, 200)})`);
      check(byLauncher.out.includes("CANCELLED d5-gate"), `D5 OK: launcher cancel prints CANCELLED d5-gate`);
    }
    {
      // D6: server-job cancellation — a job enqueued for the run is
      // cancelled by the CLI cancel (here cancelled by the launcher,
      // not the owner — D4 already covers owner-cancel).
      const sub = cli(["run", GATE, "--run-id", "d6-gate", "--state-dir", STATE_DIR, "--adapter", "direct", "--clock", "real", "--gates", "hold", "--launched-by", "session-d", "--owner", "session-l1"]);
      check(sub.rc === 0, `D6 OK: gate run submits`);
      const enq = await fetch(`${SERVER_URL}/enqueue`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ spec: "decision", input: { q: "x" }, runId: "d6-gate", trapId: "job-1" }),
      });
      check(enq.ok, `D6 OK: job enqueues for d6-gate (HTTP ${enq.status})`);
      const enqBody = (await enq.json()) as any;
      check(typeof enqBody.jobId === "string", `D6 OK: enqueue returns a jobId`);
      const cancel = cli(["cancel", "d6-gate", "--reason", "with job", "--launched-by", "session-d", "--state-dir", STATE_DIR, "--server", SERVER_URL]);
      check(cancel.rc === 0, `D6 OK: cancel exits 0`);
      check(cancel.out.includes("(1 job(s) cancelled)"), `D6 OK: cancel reports 1 job cancelled (got ${JSON.stringify(cancel.out.slice(0, 120))})`);
      const jobsRes = await fetch(`${SERVER_URL}/jobs`);
      const jobsBody = (await jobsRes.json()) as any;
      const job = (jobsBody.jobs as any[]).find((j) => j.jobId === enqBody.jobId);
      check(job?.status === "cancelled", `D6 OK: the run's job is cancelled on the server (got ${job?.status})`);
    }
    {
      // D7: size regression — 200 runs in the queue; the default
      // list stays 50 rows and under the ~60KB trap cap.
      const bulk = new Host({ stateDir: STATE_DIR, adapter: new MockAdapter({ gates: "hold" }) });
      for (let i = 0; i < 200; i++) {
        bulk.enqueue(HELLO, `bulk-${String(i).padStart(3, "0")}`, { input: { name: "Bulk" } });
      }
      const out = cli(["runs", "--state-dir", STATE_DIR]);
      check(out.rc === 0, `D7 OK: runs exits 0 with 200+ entries`);
      const lines = out.out.split("\n").filter((l) => l.trim().length > 0);
      check(lines.length === 50, `D7 OK: default list is exactly 50 rows (got ${lines.length})`);
      check(out.out.length < 60_000, `D7 OK: default list is ${out.out.length} bytes, under the 60KB trap cap`);
      const limited = cli(["runs", "--limit", "3", "--state-dir", STATE_DIR]);
      check(limited.out.split("\n").filter((l) => l.trim().length > 0).length === 3, `D7 OK: --limit 3 prints 3 rows`);
      const zero = cli(["runs", "--limit", "0", "--state-dir", STATE_DIR]);
      check(zero.out.includes("no runs shown"), `D7 OK: --limit 0 reports no runs shown (got ${JSON.stringify(zero.out.slice(0, 120))})`);
    }
    {
      // D8: check-then-act — a cancel landing MID-DRIVE stops the
      // drive at the next step boundary. A fresh state dir (only
      // this run is queued) so the child `queue run` drives exactly
      // one run: D8_STEPS × D8_SLEEP_MS on a real clock (~60s of
      // drive, named in the fixture). The prior ten 500ms sleeps
      // (~5s) priced the cancel path at zero: under rotation-71
      // drive load the cancel arrived after completion and seven
      // checks cascaded. The window is now ≥60s by construction,
      // the cancel leg captures signal/error/elapsed, and a
      // premise-missed attempt (drive already completed when the
      // cancel returns) retries ONCE under fresh run identity
      // instead of cascading — premise missed is not product
      // failure. Without the per-step check the driver would run
      // all ten sleeps: 10 trap-dispatches and a lifecycle
      // "completed". With the check: fewer than 10 dispatches, no
      // "completed" lifecycle, status cancelled, no ledger entry,
      // result() reports cancelled.
      const D8_STEPS = 10;
      const D8_SLEEP_MS = 6_000;
      const D8_WINDOW_MS = D8_STEPS * D8_SLEEP_MS;
      const D8_FIRST_DISPATCH_DEADLINE_MS = 120_000;
      const D8_EXIT_DEADLINE_MS = 120_000;
      // Premise classifier: completed drive + refused cancel =
      // premise missed (retry); anything else is a real result.
      const d8PremiseMissed = (events: any[], cancelRc: number): boolean =>
        cancelRc !== 0 &&
        events.some((e: any) => e.event === "lifecycle" && e.lifecycle === "completed");
      const d8Attempt = async (suffix: string): Promise<{ premiseMissed: boolean; checks: Array<[boolean, string]>; runId: string; dir2: string }> => {
        const checks: Array<[boolean, string]> = [];
        const runId = `d8-sleeps${suffix}`;
        const dir2 = path.join(WORKDIR, `state-d8${suffix}`);
        fs.mkdirSync(dir2, { recursive: true });
        const reader = new Host({ stateDir: dir2, adapter: new MockAdapter({ gates: "hold" }) });
        const readJournal = (): any[] => {
          try {
            return fs
              .readFileSync(reader.journalPath(runId), "utf8")
              .split("\n")
              .filter((l) => l.trim().length > 0)
              .map((l) => {
                try {
                  return JSON.parse(l);
                } catch {
                  return null;
                }
              })
              .filter((e) => e !== null);
          } catch {
            return [];
          }
        };
        const sub = cli(["run", SLEEPS, "--run-id", runId, "--state-dir", dir2, "--adapter", "direct", "--clock", "real", "--launched-by", "session-d", "--owner", "session-l1"]);
        checks.push([sub.rc === 0, `D8 OK: sleeps run submits (got ${sub.rc}: ${(sub.out + sub.err).slice(0, 200)} ${sub.detail})`]);
        const child = spawn([BUN, path.join(ROOT, "src", "cli.ts"), "queue", "run", "--state-dir", dir2, "--adapter", "direct", "--clock", "real", "--gates", "hold"], {
          stdout: "ignore",
          stderr: "ignore",
          env: { ...process.env },
        });
        try {
          let sawFirst = false;
          const deadline = Date.now() + D8_FIRST_DISPATCH_DEADLINE_MS;
          while (Date.now() < deadline) {
            if (readJournal().some((e: any) => e.event === "trap-dispatched")) {
              sawFirst = true;
              break;
            }
            await sleep(100);
          }
          checks.push([sawFirst, `D8 OK: first sleep dispatched before the cancel (journal shows step 1, windowMs=${D8_WINDOW_MS})`]);
          const cancel = cli(["cancel", runId, "--reason", "mid-drive", "--owner", "session-l1", "--state-dir", dir2, "--server", SERVER_URL]);
          const premiseMissed = d8PremiseMissed(readJournal(), cancel.rc);
          checks.push([cancel.rc === 0, `D8 OK: mid-drive cancel exits 0 (got ${cancel.rc}: ${(cancel.out + cancel.err).slice(0, 200)} ${cancel.detail})`]);
          const exited = await Promise.race([
            child.exited.then(() => true),
            sleep(D8_EXIT_DEADLINE_MS).then(() => false),
          ]);
          checks.push([exited, `D8 OK: the child drive exits after the cancel (did not hang, boundMs=${D8_EXIT_DEADLINE_MS})`]);
          const events = readJournal();
          const dispatches = events.filter((e: any) => e.event === "trap-dispatched").length;
          checks.push([dispatches >= 1 && dispatches < D8_STEPS, `D8 OK: drive stopped early — ${dispatches} trap-dispatch(es), not ${D8_STEPS}`]);
          checks.push([!events.some((e: any) => e.event === "lifecycle" && e.lifecycle === "completed"), `D8 OK: no lifecycle completed — the run never finished`]);
          checks.push([events.some((e: any) => e.event === "run-cancelled"), `D8 OK: journal carries run-cancelled`]);
          const st = cli(["status", runId, "--state-dir", dir2]);
          checks.push([st.out.includes("status: cancelled"), `D8 OK: status reads cancelled (got ${JSON.stringify(st.out.slice(0, 120))} ${st.detail})`]);
          const res = cli(["result", runId, "--state-dir", dir2]);
          checks.push([res.out.includes("cancelled"), `D8 OK: result reports cancelled (got ${JSON.stringify(res.out.slice(0, 120))} ${res.detail})`]);
          const ledgerPath = path.join(dir2, "ledger", "run-ledger.jsonl");
          const ledger = fs.existsSync(ledgerPath) ? fs.readFileSync(ledgerPath, "utf8") : "";
          checks.push([!ledger.includes(runId), `D8 OK: no ledger entry for the cancelled run`]);
          return { premiseMissed, checks, runId, dir2 };
        } finally {
          try {
            child.kill(9);
          } catch { /* already exited */ }
          await child.exited;
        }
      };
      let d8 = await d8Attempt(ATTEMPT_SUFFIX);
      if (d8.premiseMissed) {
        console.log("D8 premise missed (drive completed before cancel landed) — retrying once under fresh identity");
        d8 = await d8Attempt(`${ATTEMPT_SUFFIX}-retry`);
      }
      for (const [cond, msg] of d8.checks) check(cond, msg);
      // Hostile: classifier pins the rotation-71 shape — completed
      // + refused cancel is premise-missed; cancelled + refused
      // is not; completed + accepted cancel is not.
      check(
        d8PremiseMissed([{ event: "lifecycle", lifecycle: "completed" }], 1) &&
          !d8PremiseMissed([{ event: "run-cancelled" }], 1) &&
          !d8PremiseMissed([{ event: "lifecycle", lifecycle: "completed" }], 0) &&
          D8_WINDOW_MS >= 60_000,
        `D8 HOSTILE OK: premise classifier pins completed+refused only, windowMs=${D8_WINDOW_MS} >= 60000`,
      );
      // Cross-shift: a fresh process re-reads the cancelled run
      // from durable state after the drive process is gone.
      const st2 = cli(["status", d8.runId, "--state-dir", d8.dir2]);
      check(st2.out.includes("status: cancelled"), `D8 CROSS-SHIFT OK: fresh process re-reads cancelled from durable state (got ${JSON.stringify(st2.out.slice(0, 120))} ${st2.detail})`);
      // Identity hostile + cross-shift (+2): seeded prior-attempt
      // dirs derive the next unused suffix; empty derives "".
      {
        const probe = fs.mkdtempSync(path.join(WORKDIR, "identity-probe-"));
        const seeded = deriveAttemptSuffix(probe) === "";
        fs.mkdirSync(path.join(probe, "state-d8"));
        fs.mkdirSync(path.join(probe, "state-d8-a2"));
        check(
          seeded && deriveAttemptSuffix(probe) === "-a3",
          `D8 IDENTITY HOSTILE OK: seeded state-d8+state-d8-a2 derives -a3, empty derives ""`,
        );
        check(
          deriveAttemptSuffix(WORKDIR) !== ATTEMPT_SUFFIX,
          `D8 IDENTITY CROSS-SHIFT OK: re-derivation over carried WORKDIR differs from this attempt's suffix ${JSON.stringify(ATTEMPT_SUFFIX)} (next attempt never reuses)`,
        );
      }
    }
    // --------------------------------------------- §E plain-words status (slice 6)
    console.log("\n=== §E plain-words run status summary ===");
    {
      const base = { runId: "e-run", stateDir: "/scratch/e-state" };
      // E1: failed run names what ran, the error, and the next step.
      const failed = summarizeRun({
        ...base,
        queueEntry: { runId: "e-run", workflowPath: "/wf/report.ts", status: "failed", enqueuedAt: "2026-12-21T00:00:00Z", error: "Error: disk full" },
        events: [
          { event: "lifecycle", lifecycle: "started" },
          { event: "trap", type: "job", trapId: "t0" },
          { event: "trap-result", trapId: "t0" },
          { event: "lifecycle", lifecycle: "failed", error: "Error: disk full" },
        ],
      });
      check(failed.status === "failed" && failed.text.includes("What ran: the workflow /wf/report.ts") && failed.text.includes("1 work request to a worker") && failed.text.includes("What failed:") && failed.text.includes("disk full") && failed.text.includes("Next step:"), `E1 OK: failed summary names workflow, steps, error, next step`);
      // E2 HOSTILE: garbage shapes never crash and never invent.
      const hostile = summarizeRun({
        ...base,
        queueEntry: { status: 42, workflowPath: null, budgetHold: "nope" } as any,
        events: [null, 42, "x", [], { noEvent: true }, { event: "trap", type: 7 }] as any,
        corruptJournalLines: 3,
      });
      check(hostile.text.includes("Record warning:") && hostile.text.includes("3 corrupt journal lines") && !hostile.text.includes("finished successfully"), `E2 HOSTILE OK: garbage records named as warnings, no invented outcome`);
      const missing = summarizeRun({ ...base, queueEntry: null, events: [] });
      check(missing.missing && missing.text.includes("No record of run e-run") && missing.text.includes("agentts runs"), `E2 HOSTILE OK: missing run named with a next step, not a crash`);
      const partial = summarizeRun({
        ...base,
        queueEntry: null,
        events: [{ event: "lifecycle", lifecycle: "started" }, { event: "lifecycle", lifecycle: "completed" }],
      });
      check(partial.status === "done" && partial.text.includes("no queue entry survives"), `E2 HOSTILE OK: journal-only partial record summarizes done with the gap named`);
      // E3 CROSS-SHIFT: a prior attempt's failure/cancel in the same
      // journal is history; the latest segment decides.
      const crossShift = summarizeRun({
        ...base,
        queueEntry: { runId: "e-run", workflowPath: "/wf/report.ts", status: "done", enqueuedAt: "2026-12-21T01:00:00Z" },
        events: [
          { event: "lifecycle", lifecycle: "started" },
          { event: "lifecycle", lifecycle: "failed", error: "Error: yesterday's cause" },
          { event: "lifecycle", lifecycle: "started" },
          { event: "trap", type: "exec", trapId: "t1" },
          { event: "lifecycle", lifecycle: "completed" },
        ],
      });
      check(crossShift.status === "done" && crossShift.text.includes("attempt 2") && !crossShift.text.includes("yesterday's cause"), `E3 CROSS-SHIFT OK: prior attempt is history, latest segment decides, old error not resurfaced`);
      // E4 CLI hostile/cross-shift on disk: missing run, queued run
      // with no journal yet, corrupt journal lines, corrupt queue —
      // each in a fresh process reading records a prior process wrote.
      const eDir = path.join(WORKDIR, "state-e");
      fs.rmSync(eDir, { recursive: true, force: true });
      fs.mkdirSync(eDir, { recursive: true });
      const miss = cli(["status", "e-nope", "--state-dir", eDir]);
      check(miss.rc === 1 && miss.out.includes("No record of run e-nope") && miss.out.includes("Next step:"), `E4 HOSTILE OK: CLI status of a missing run exits 1 with a plain summary (${miss.detail})`);
      const sub = cli(["run", HELLO, "--run-id", "e-queued", "--input", '{"name":"World"}', "--state-dir", eDir]);
      check(sub.rc === 0, `E4 OK: queued submit exits 0 (${sub.detail})`);
      const queued = cli(["status", "e-queued", "--state-dir", eDir]);
      check(queued.rc === 0 && queued.out.includes("queued and has not started") && queued.out.includes("status: queued"), `E4 OK: queued run with no journal summarizes as queued, exit 0 (${queued.detail})`);
      const drive = cli(["queue", "run", "--state-dir", eDir]);
      check(drive.rc === 0, `E4 OK: queue drive exits 0 (${drive.detail})`);
      fs.appendFileSync(path.join(eDir, "journals", "e-queued.journal"), "not json at all\n{\"truncated\":\n");
      const corrupt = cli(["status", "e-queued", "--state-dir", eDir]);
      check(corrupt.rc === 0 && corrupt.out.includes("finished successfully") && corrupt.out.includes("corrupt journal line"), `E4 HOSTILE OK: corrupt journal lines named, outcome still read from good records (${corrupt.detail})`);
      fs.writeFileSync(path.join(eDir, "queue.json"), "{corrupt");
      fs.rmSync(path.join(eDir, "queue.json.bak"), { force: true });
      const corruptQueue = cli(["status", "e-queued", "--state-dir", eDir]);
      check(corruptQueue.rc === 1 && corruptQueue.out.includes("queue file could not be read") && corruptQueue.out.includes("finished successfully"), `E4 HOSTILE OK: corrupt queue named, journal-only summary still printed, exit 1 (${corruptQueue.detail})`);
      // E5 CROSS-SHIFT: records from a prior run (written above by
      // earlier processes) still summarize in a brand-new process
      // after the queue is restored from a known-good copy.
      fs.writeFileSync(path.join(eDir, "queue.json"), JSON.stringify([{ runId: "e-queued", workflowPath: HELLO, adapter: "mock", status: "done", enqueuedAt: "2026-12-21T00:00:00Z" }]));
      const prior = cli(["status", "e-queued", "--state-dir", eDir]);
      check(prior.rc === 0 && prior.out.includes("What ran:") && prior.out.includes("status: done"), `E5 CROSS-SHIFT OK: fresh process summarizes a prior run's records from disk (${prior.detail})`);
    }

    // --------------------------------------------- §F idempotency key
    // Gap backlog #1: --idempotency-key / Host.submit's
    // idempotencyKey dedups a submit. Same key + workflow + input
    // returns the existing run (DUPLICATE, named) with exactly one
    // queue entry; same key + different workflow/input refuses by
    // name; the key is persisted on the queue entry so a fresh
    // process (cross-shift) dedups too. Fresh state dirs per case
    // so queue counts are exact and §D's counts are untouched.
    console.log("\n=== §F idempotency key on submit ===");
    {
      const fDir = path.join(WORKDIR, "state-f");
      fs.rmSync(fDir, { recursive: true, force: true });
      fs.mkdirSync(fDir, { recursive: true });
      const fHost = new Host({ stateDir: fDir, adapter: new MockAdapter({ gates: "hold" }) });
      const fQueue = (): any[] => JSON.parse(fs.readFileSync(path.join(fDir, "queue.json"), "utf8"));
      // F1: first submit queues + persists the key; the duplicate
      // (different supplied runId) replays the existing run.
      const first = fHost.submit(HELLO, { runId: "f1-hello", input: { name: "World" }, idempotencyKey: "f-key-1" });
      check(first.runId === "f1-hello" && !first.duplicate, `F1 OK: first keyed submit queues f1-hello, not a duplicate`);
      check(fQueue().length === 1 && fQueue()[0].idempotencyKey === "f-key-1", `F1 OK: key persisted on the queue entry in queue.json`);
      const dup = fHost.submit(HELLO, { runId: "f1-again", input: { name: "World" }, idempotencyKey: "f-key-1" });
      check(dup.runId === "f1-hello" && dup.duplicate === true, `F1 OK: duplicate submit returns the existing run flagged duplicate (got ${JSON.stringify(dup)})`);
      check(fQueue().length === 1 && !fQueue().some((e) => e.runId === "f1-again"), `F1 OK: exactly one queue entry after the duplicate — f1-again never queued`);
      // F2 HOSTILE: same key, different input / different workflow
      // — named refusals, nothing queued.
      let threw = "";
      try {
        fHost.submit(HELLO, { runId: "f2-mars", input: { name: "Mars" }, idempotencyKey: "f-key-1" });
      } catch (e) {
        threw = e instanceof Error ? e.message : String(e);
      }
      check(threw.includes("idempotency-key conflict") && threw.includes("different input") && threw.includes("f1-hello"), `F2 HOSTILE OK: same key + different input refuses naming the conflict and the existing run (got ${JSON.stringify(threw)})`);
      threw = "";
      try {
        fHost.submit(GATE, { runId: "f2-gate", idempotencyKey: "f-key-1" });
      } catch (e) {
        threw = e instanceof Error ? e.message : String(e);
      }
      check(threw.includes("idempotency-key conflict") && threw.includes("different workflow"), `F2 HOSTILE OK: same key + different workflow refuses naming the conflict (got ${JSON.stringify(threw)})`);
      check(fQueue().length === 1, `F2 HOSTILE OK: refused conflicts queued nothing (queue still 1 entry)`);
      // F3 CROSS-SHIFT: drive to done, then a FRESH Host over the
      // same dir replays the settled run from the persisted key —
      // no re-queue, no defect-20 re-submit refusal. A cancelled
      // keyed run likewise replays as cancelled (new attempt =
      // new key).
      await fHost.runQueue();
      check(fHost.result("f1-hello").status === "done", `F3 OK: keyed run drives to done`);
      const freshHost = new Host({ stateDir: fDir, adapter: new MockAdapter({ gates: "hold" }) });
      const replay = freshHost.submit(HELLO, { input: { name: "World" }, idempotencyKey: "f-key-1" });
      check(replay.runId === "f1-hello" && replay.duplicate === true, `F3 CROSS-SHIFT OK: fresh Host replays the done run from the persisted key`);
      check(fQueue().length === 1 && freshHost.result("f1-hello").status === "done", `F3 CROSS-SHIFT OK: replay queued nothing and the settled result stands`);
      freshHost.submit(HELLO, { runId: "f3-hello", input: { name: "World" }, idempotencyKey: "f-key-3" });
      freshHost.cancelWorkflowRun("f3-hello", { reason: "f3 cancels" });
      const cancelledReplay = freshHost.submit(HELLO, { runId: "f3-again", input: { name: "World" }, idempotencyKey: "f-key-3" });
      check(cancelledReplay.runId === "f3-hello" && cancelledReplay.duplicate === true && freshHost.result("f3-hello").status === "cancelled", `F3 OK: duplicate of a cancelled keyed run replays the cancelled run, never resurrects it`);
      check(fQueue().filter((e) => e.idempotencyKey === "f-key-3").length === 1, `F3 OK: exactly one entry carries f-key-3`);
    }
    {
      // F4 CLI: --idempotency-key end to end in fresh processes.
      const cliDir = path.join(WORKDIR, "state-f-cli");
      fs.rmSync(cliDir, { recursive: true, force: true });
      fs.mkdirSync(cliDir, { recursive: true });
      const cliQueue = (): any[] => JSON.parse(fs.readFileSync(path.join(cliDir, "queue.json"), "utf8"));
      const sub = cli(["run", HELLO, "--run-id", "f-cli", "--input", '{"name":"World"}', "--idempotency-key", "cli-key", "--state-dir", cliDir]);
      check(sub.rc === 0 && sub.out.includes("RUN f-cli") && sub.out.includes("idempotency key: cli-key"), `F4 OK: CLI keyed submit prints RUN + the key (rc ${sub.rc}: ${sub.detail})`);
      const dup = cli(["run", HELLO, "--run-id", "f-cli-again", "--input", '{"name":"World"}', "--idempotency-key", "cli-key", "--state-dir", cliDir]);
      check(dup.rc === 0 && dup.out.includes("DUPLICATE f-cli") && dup.out.includes("existing run"), `F4 OK: CLI duplicate prints DUPLICATE naming the existing run, exit 0 (rc ${dup.rc}: ${dup.detail})`);
      check(!dup.out.includes("RUN f-cli-again") && cliQueue().length === 1 && cliQueue()[0].idempotencyKey === "cli-key", `F4 OK: CLI duplicate queued nothing — one entry, key persisted`);
      const conflict = cli(["run", HELLO, "--run-id", "f-cli-mars", "--input", '{"name":"Mars"}', "--idempotency-key", "cli-key", "--state-dir", cliDir]);
      check(conflict.rc === 1 && (conflict.out + conflict.err).includes("REFUSED: idempotency-key conflict"), `F4 HOSTILE OK: CLI same key + different input exits 1 REFUSED by name (rc ${conflict.rc}: ${conflict.detail})`);
      const noValue = cli(["run", HELLO, "--input", '{"name":"World"}', "--state-dir", cliDir, "--idempotency-key"]);
      check(noValue.rc === 1 && (noValue.out + noValue.err).includes("--idempotency-key needs a value"), `F4 HOSTILE OK: --idempotency-key with no value refuses instead of submitting unkeyed (rc ${noValue.rc})`);
      check(cliQueue().length === 1, `F4 HOSTILE OK: refused CLI submits queued nothing (queue still 1 entry)`);
    }
    {
      // F5 HOSTILE + canonical input: enqueue's locked check is
      // the authority (input key order is not identity); empty /
      // whitespace / over-long keys refuse by name; unkeyed
      // submits are unchanged (no dedup, no key recorded).
      const eDir = path.join(WORKDIR, "state-f-enq");
      fs.rmSync(eDir, { recursive: true, force: true });
      fs.mkdirSync(eDir, { recursive: true });
      const eHost = new Host({ stateDir: eDir, adapter: new MockAdapter({ gates: "hold" }) });
      eHost.enqueue(HELLO, "f5-a", { input: { a: 1, b: { c: 2, d: 3 } }, idempotencyKey: "f-key-5" });
      const reordered = eHost.enqueue(HELLO, "f5-b", { input: { b: { d: 3, c: 2 }, a: 1 }, idempotencyKey: "f-key-5" });
      check(reordered.runId === "f5-a" && reordered.duplicate === true, `F5 OK: enqueue dedups on canonical input — key order is not identity`);
      check((eHost.readQueue() as any[]).length === 1, `F5 OK: canonical duplicate queued nothing`);
      for (const [badKey, name] of [["", "empty"], ["   ", "whitespace"], ["k".repeat(513), "over-long"]] as const) {
        let threw = "";
        try {
          eHost.submit(HELLO, { runId: `f5-${name}`, input: { name: "World" }, idempotencyKey: badKey });
        } catch (e) {
          threw = e instanceof Error ? e.message : String(e);
        }
        check(threw.includes("idempotency-key"), `F5 HOSTILE OK: ${name} key refuses by name, never silently unkeyed (got ${JSON.stringify(threw.slice(0, 120))})`);
      }
      const nDir = path.join(WORKDIR, "state-f-nokey");
      fs.rmSync(nDir, { recursive: true, force: true });
      fs.mkdirSync(nDir, { recursive: true });
      const nHost = new Host({ stateDir: nDir, adapter: new MockAdapter({ gates: "hold" }) });
      nHost.submit(HELLO, { runId: "f5-n1", input: { name: "World" } });
      nHost.submit(HELLO, { runId: "f5-n2", input: { name: "World" } });
      const nQueue = nHost.readQueue() as any[];
      check(nQueue.length === 2 && nQueue.every((e) => e.idempotencyKey === undefined), `F5 OK: unkeyed submits unchanged — both queue, no key recorded`);
    }
  } finally {
    await stopServer();
  }
  const n = FAILURES.length;
  console.log(n === 0 ? "\nPASS bra211a" : `\nFAIL bra211a: ${n} failure(s)`);
  if (n > 0) for (const f of FAILURES) console.log(`  - ${f}`);
  return n === 0 ? 0 : 1;
}

process.exit(await main());
