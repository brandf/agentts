#!/usr/bin/env bun
/**
 * Tests for named-agent routing (Linear BRA-50, Design 1:
 * registry-resolved names — the Director's pick).
 *
 * A name is a persistent identity bound to one worker id,
 * resolving to whatever session currently holds the agent. The
 * record lives in the worker registry (store.names): the
 * registration binding (POST /register-worker with an optional
 * `name`), the `targetName` trap-arg field, and the host's
 * enqueue-time resolution to `targetSession` (GET /names/:name,
 * synchronous — the drive loop cannot await). After resolution
 * the job is an ordinary owner-tagged job: every downstream rule
 * applies unchanged. On reassign, a named job re-resolves its
 * name and re-stamps its tag in place (the tag moves with the
 * name, not with the run's new owner).
 *
 *   A. The inventory check passes (suite-inventory.json agrees with
 *      run.sh's section definitions on slug + tier).
 *   B. `tsc --noEmit` is clean (names are a host/server concern,
 *      not a workflow — tsc + tier 1 is the gate, stated
 *      explicitly).
 *   C. Pure registry checks + host-level units, in-process against
 *      a scratch state dir (mock adapter, canned job handler
 *      capturing the trap arg): the binding rules (Q1 live holder
 *      keeps the name, Q3 dead/closed holder's incarnation
 *      re-binds, closed names terminal), resolve (unknown/closed
 *      → null, dark still resolves), the dark-name report
 *      (status + last-seen session + silence), the pointer move
 *      on presentation; then the host: a named trap resolves to
 *      the session that holds the agent, an unknown name refuses
 *      loudly and enqueues nothing, a dark name resolves to its
 *      last-seen session (not re-routed), a closed name refuses,
 *      target + targetName together refuse, a non-owner target
 *      still refuses, untargeted jobs carry no tag and emit no
 *      event, and resolution never touches the spec (Q4: names
 *      select the worker, kinds select the work).
 *   D. Live runs against a throwaway worker server, asserting the
 *      Job record AND on-disk state: a named run enqueues a job
 *      tagged targetSession=<the name's session> (not the
 *      launcher, not the run owner); an unknown-name run fails
 *      loudly at dispatch and enqueues nothing; a decide-by-name
 *      is never claimed by a non-owner (Q2 — the name-resolved
 *      tag composes with BRA-160's owner-only decide); the
 *      dark-name report names the dead agent and its job stays
 *      tagged to the last session; reassign re-resolves the name
 *      (the named job follows its name, the unnamed job follows
 *      the new owner) and lists a name that no longer resolves;
 *      a direct-adapter named run records the resolution in the
 *      journal and completes.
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
 * - The muse-adapter drive in D1 blocks in waitForJobSync (the
 *   job waits for a worker that never comes), so it runs in a
 *   child process and the test polls /jobs for the tag, then
 *   cancels the run as its owner — the same child-drive pattern
 *   as bra211a D8 / bra211b D1.
 * - The muse adapter's async spawnJob/collectJob path is NOT
 *   covered here: it takes a `{ spec, trapId, runId }` JobSpec
 *   with no target field, and the host never calls it for job
 *   traps (the sync answer() path enqueues). Only enqueueJob
 *   forwards the tag.
 * - Q4's loop half is a code-read fact, stated in the build
 *   report, not a loop drive: the lead loop's dispatch lookup
 *   reads only `kind` (workflows/library/lead-loop.ts, the
 *   `run.dispatchTable[claim.claimed.kind]` step), and §C C7
 *   proves the half this build owns — resolution carries the
 *   spec through untouched and invents no kind. A named job
 *   with an unknown kind is therefore refused exactly as an
 *   untargeted job with the same kind is.
 *
 *   DQUICKTS=$HOME/workspace/dquickts-build-minimal
 *   bun tests/test-bra50.ts
 *   (run.sh sets DQUICKTS when it runs this in tier 1.)
 *   Exit 0 on PASS, 1 on any mismatch.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { spawn, type Subprocess } from "bun";
import { spawnSync } from "node:child_process";
import { Host } from "../src/host";
import { MockAdapter } from "../plugins/mock/src/mock-adapter";
import {
  buildNameRegistry,
  deriveNameStatus,
  describeNamedAgent,
  NameBindingConflictError,
  prepareNameBinding,
  presentedNameUpdates,
  resolveNamedAgent,
  validateNameBinding,
  WORKER_DEAD_AFTER_MS,
  type NamedAgentRecord,
  type RegistryWorkerRecord,
} from "../src/worker-registry";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const JOB_NAMED = path.join(DIR, "workflows", "workflow-bra50-job-named.ts");
const JOB_NAMED3 = path.join(DIR, "workflows", "workflow-bra50-job-named3.ts");
const JOB_PLAIN = path.join(DIR, "workflows", "workflow-bra50-job-plain.ts");
const JOB_UNKNOWN = path.join(DIR, "workflows", "workflow-bra50-job-unknown.ts");
const JOB_DARK = path.join(DIR, "workflows", "workflow-bra50-job-dark.ts");
const JOB_BOTH = path.join(DIR, "workflows", "workflow-bra50-job-both.ts");
const JOB_DOOMED = path.join(DIR, "workflows", "workflow-bra50-job-doomed.ts");
// A non-owner `target` value (BRA-211b's fixture): the old refusal,
// still refused — a named agent is `targetName`, never a `target`.
const JOB_TARGET_NAMED = path.join(DIR, "workflows", "workflow-bra211b-job-named.ts");
const WORKDIR = process.env.BRA50_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "bra50-"));
fs.mkdirSync(WORKDIR, { recursive: true });
fs.mkdirSync(path.join(WORKDIR, "tmp"), { recursive: true });
if (!process.env.TMPDIR) process.env.TMPDIR = path.join(WORKDIR, "tmp");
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

function cli(args: string[]): { rc: number; out: string; err: string } {
  const r = spawnSync(BUN, [path.join(ROOT, "src", "cli.ts"), ...args], {
    encoding: "utf8",
    cwd: ROOT,
    env: { ...process.env },
  });
  return { rc: r.status ?? 1, out: r.stdout ?? "", err: r.stderr ?? "" };
}

async function httpJson(url: string, init?: RequestInit): Promise<{ status: number; body: any }> {
  const res = await fetch(url, init);
  const body = (await res.json().catch(() => null)) as any;
  return { status: res.status, body };
}

let server: Subprocess | null = null;
/** Server-up bound: generous named finite deadline. The old 10s
 * bound expired under tier-1 load (rotation 67 closure drive:
 * bra50 failed-then-passed FLAKY) — same margin class as the
 * bra217 server-up fix. A genuinely stuck server still fails,
 * naming the bound. */
const SERVER_UP_DEADLINE_MS = 120_000;
/** Job-queue poll bound: same margin class — a loaded drive
 * delays queue visibility past the old 30s. Finite and named;
 * expiry fails the check naming the bound. */
const JOB_QUEUE_DEADLINE_MS = 300_000;
/** Child-exit bound after cancel: same margin class — the old
 * 15s expired under load. Finite and named. */
const CHILD_EXIT_DEADLINE_MS = 120_000;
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
    if (Date.now() > deadline) throw new Error(`bra50 server did not come up within ${SERVER_UP_DEADLINE_MS}ms`);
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

async function postJson(p: string, body: unknown): Promise<{ status: number; body: any }> {
  return httpJson(`${SERVER_URL}${p}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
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
      check(slugs.includes("bra50"), `INVENTORY OK: suite-inventory.json lists bra50`);
      const runSh = fs.readFileSync(path.join(ROOT, "run.sh"), "utf8");
      check(runSh.includes("section bra50 "), `INVENTORY OK: run.sh defines section bra50`);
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

    // --------------------------------------------- §B2 deadline margins
    console.log("\n=== §B2 deadline margins ===");
    {
      // Hostile: every wait bound is finite and generous — an
      // infinite bound would hang the section, a tight bound
      // flakes under tier-1 load (rotation 67 FLAKY).
      check(
        [SERVER_UP_DEADLINE_MS, JOB_QUEUE_DEADLINE_MS, CHILD_EXIT_DEADLINE_MS].every(
          (ms) => Number.isFinite(ms) && ms >= 120_000,
        ),
        `MARGIN OK: all wait bounds finite and >= 120s (server-up ${SERVER_UP_DEADLINE_MS}ms, job-queue ${JOB_QUEUE_DEADLINE_MS}ms, child-exit ${CHILD_EXIT_DEADLINE_MS}ms)`,
      );
      // Cross-shift: the bounds are constants, not derived from
      // wall-clock state a previous run could poison — a second
      // startServer in the same process gets the full bound.
      check(
        SERVER_UP_DEADLINE_MS === 120_000 && JOB_QUEUE_DEADLINE_MS === 300_000 && CHILD_EXIT_DEADLINE_MS === 120_000,
        `MARGIN OK: bounds are named constants, identical across restarts`,
      );
    }

    // --------------------------------------------- §C pure registry checks
    console.log("\n=== §C pure registry checks ===");
    const NOW = 1_700_000_000_000;
    const mkWorker = (id: string, lastSeenAt: number, closed: boolean, ownerSession: string | null = "session-x"): RegistryWorkerRecord => ({
      id,
      ownerSession,
      spawnedAt: lastSeenAt,
      lastSeenAt,
      closed,
      closedAt: closed ? lastSeenAt : null,
    });
    const mkName = (name: string, workerId: string, ownerSession: string, lastSeenAt: number, closed = false): NamedAgentRecord => ({
      name,
      workerId,
      ownerSession,
      registeredAt: lastSeenAt - 1000,
      lastSeenAt,
      closed,
      closedAt: closed ? lastSeenAt : null,
    });
    {
      // P1: validateNameBinding refuses malformed bindings (400
      // shapes) — an unowned binding must never resolve.
      const throws400 = (fn: () => unknown): string => {
        try {
          fn();
          return "";
        } catch (e) {
          return e instanceof Error ? e.message : String(e);
        }
      };
      check(throws400(() => validateNameBinding("", "w1", "s1")).includes("name string"), `P1 OK: empty name refused`);
      check(throws400(() => validateNameBinding("n", "", "s1")).includes("workerId string"), `P1 OK: empty workerId refused`);
      check(throws400(() => validateNameBinding("n", "w1", "")).includes("ownerSession string"), `P1 OK: empty owner refused`);
      const v = validateNameBinding("meroki", "w-meroki", "session-m");
      check(v.name === "meroki" && v.workerId === "w-meroki" && v.ownerSession === "session-m", `P1 OK: a well-formed binding validates`);
    }
    {
      // P2: a new name creates its record.
      const rec = prepareNameBinding({}, [mkWorker("w-meroki", NOW, false)], "meroki", "w-meroki", "session-m", NOW);
      check(rec.name === "meroki" && rec.workerId === "w-meroki" && rec.ownerSession === "session-m", `P2 OK: the new record carries name + worker + session`);
      check(rec.registeredAt === NOW && rec.lastSeenAt === NOW, `P2 OK: the new record is stamped at now`);
      check(rec.closed === false && rec.closedAt === null, `P2 OK: the new record is open`);
    }
    {
      // P3: the same worker id re-registering re-asserts the name
      // (refreshes lastSeenAt, moves the session pointer).
      const names = { meroki: mkName("meroki", "w-meroki", "session-m", NOW - 5000) };
      const rec = prepareNameBinding(names, [mkWorker("w-meroki", NOW, false)], "meroki", "w-meroki", "session-m2", NOW);
      check(rec.workerId === "w-meroki" && rec.ownerSession === "session-m2" && rec.lastSeenAt === NOW, `P3 OK: re-assert moves the session pointer and refreshes lastSeenAt`);
      check(rec.registeredAt === NOW - 6000, `P3 OK: re-assert never resets registeredAt (got ${rec.registeredAt})`);
      check(names.meroki.ownerSession === "session-m", `P3 OK: the pure check never mutates its input`);
    }
    {
      // P4 (Q1): a second registration of the same name to a
      // different LIVE worker id is refused loudly (409) — a name
      // is never silently stolen.
      const names = { meroki: mkName("meroki", "w-meroki", "session-m", NOW) };
      const workers = [mkWorker("w-meroki", NOW, false), mkWorker("w-other", NOW, false)];
      let thrown: unknown = null;
      try {
        prepareNameBinding(names, workers, "meroki", "w-other", "session-x", NOW);
      } catch (e) {
        thrown = e;
      }
      check(thrown instanceof NameBindingConflictError, `P4 OK: the live-holder conflict throws NameBindingConflictError (got ${thrown instanceof Error ? thrown.constructor.name : typeof thrown})`);
      check((thrown as Error)?.message.includes("live holder keeps the name"), `P4 OK: the conflict names the live holder (got ${JSON.stringify((thrown as Error)?.message.slice(0, 120))})`);
      check(names.meroki.workerId === "w-meroki", `P4 OK: the refused binding leaves the record untouched`);
    }
    {
      // P5 (Q3): a dead holder's incarnation re-binds the name —
      // last presentation wins moves the pointer.
      const names = { meroki: mkName("meroki", "w-meroki", "session-m", NOW - WORKER_DEAD_AFTER_MS - 1000) };
      const workers = [mkWorker("w-meroki", NOW - WORKER_DEAD_AFTER_MS - 1000, false), mkWorker("w-new", NOW, false)];
      const rec = prepareNameBinding(names, workers, "meroki", "w-new", "session-new", NOW);
      check(rec.workerId === "w-new" && rec.ownerSession === "session-new" && rec.lastSeenAt === NOW, `P5 OK: the dead holder's incarnation takes the name`);
      check(rec.registeredAt === NOW - WORKER_DEAD_AFTER_MS - 2000, `P5 OK: the re-bind keeps the original registeredAt (history, not a new name)`);
    }
    {
      // P6 (Q3): a closed holder's incarnation re-binds the name.
      const names = { meroki: mkName("meroki", "w-meroki", "session-m", NOW) };
      const workers = [mkWorker("w-meroki", NOW, true), mkWorker("w-new", NOW, false)];
      const rec = prepareNameBinding(names, workers, "meroki", "w-new", "session-new", NOW);
      check(rec.workerId === "w-new" && rec.ownerSession === "session-new", `P6 OK: the closed holder's incarnation takes the name`);
    }
    {
      // P7: a closed name is terminal — never re-bound, for any
      // worker id (register a new name).
      const names = { doomed: mkName("doomed", "w-doomed", "session-x", NOW, true) };
      let thrown: unknown = null;
      try {
        prepareNameBinding(names, [mkWorker("w-doomed", NOW, false)], "doomed", "w-doomed", "session-x", NOW);
      } catch (e) {
        thrown = e;
      }
      check(thrown instanceof NameBindingConflictError, `P7 OK: a closed name re-bind throws NameBindingConflictError`);
      check((thrown as Error)?.message.includes("is closed"), `P7 OK: the refusal names the closed name`);
    }
    {
      // P8: resolveNamedAgent — unknown → null, closed → null, live
      // → the record, dark (bound worker closed) → STILL the record.
      const names = {
        meroki: mkName("meroki", "w-meroki", "session-m", NOW),
        doomed: mkName("doomed", "w-doomed", "session-x", NOW, true),
        dark: mkName("dark", "w-dark", "session-d1", NOW),
      };
      check(resolveNamedAgent(names, "ghost") === null, `P8 OK: an unknown name resolves to null`);
      check(resolveNamedAgent(names, "doomed") === null, `P8 OK: a closed name resolves to null`);
      check(resolveNamedAgent(names, "meroki")?.ownerSession === "session-m", `P8 OK: a live name resolves to its session`);
      check(resolveNamedAgent(names, "dark")?.ownerSession === "session-d1", `P8 OK: a dark name still resolves to its last-seen session`);
    }
    {
      // P9: deriveNameStatus — live, dead on silence, dead on a
      // closed worker, closed on a closed name.
      check(deriveNameStatus(mkName("a", "w1", "s", NOW), mkWorker("w1", NOW, false), NOW) === "live", `P9 OK: a recent open name is live`);
      check(deriveNameStatus(mkName("a", "w1", "s", NOW - WORKER_DEAD_AFTER_MS - 1), mkWorker("w1", NOW - WORKER_DEAD_AFTER_MS - 1, false), NOW) === "dead", `P9 OK: a silent name is dead`);
      check(deriveNameStatus(mkName("a", "w1", "s", NOW), mkWorker("w1", NOW, true), NOW) === "dead", `P9 OK: a closed worker's name is dead`);
      check(deriveNameStatus(mkName("a", "w1", "s", NOW, true), mkWorker("w1", NOW, false), NOW) === "closed", `P9 OK: a closed name is closed`);
    }
    {
      // P10: the dark-name report — name + last-seen session +
      // silence duration, status dead.
      const rec = mkName("dark", "w-dark", "session-d1", NOW - 123_456);
      const d = describeNamedAgent(rec, mkWorker("w-dark", NOW - 123_456, true), NOW);
      check(d.name === "dark" && d.workerId === "w-dark" && d.ownerSession === "session-d1", `P10 OK: the report names the agent and its last-seen session`);
      check(d.silenceMs === 123_456 && d.status === "dead", `P10 OK: the report carries the silence (123456ms) and status dead (got ${d.silenceMs}/${d.status})`);
    }
    {
      // P11: buildNameRegistry sorts by name.
      const names = {
        meroki: mkName("meroki", "w-meroki", "session-m", NOW),
        alpha: mkName("alpha", "w-alpha", "session-a", NOW),
      };
      const workers = [mkWorker("w-meroki", NOW, false), mkWorker("w-alpha", NOW, false)];
      const list = buildNameRegistry(names, workers, NOW);
      check(list.map((e) => e.name).join(",") === "alpha,meroki", `P11 OK: the registry lists sorted by name (got ${list.map((e) => e.name).join(",")})`);
    }
    {
      // P12: presentation moves the pointer — only for names bound
      // to the presenting worker, never for a closed name, and
      // presenting nothing leaves the recorded session alone.
      const names = {
        meroki: mkName("meroki", "w-meroki", "session-m", NOW - 1000),
        other: mkName("other", "w-other", "session-o", NOW - 1000),
        closedOne: mkName("closed-one", "w-meroki", "session-c", NOW - 1000, true),
      };
      const moved = presentedNameUpdates(names, "w-meroki", "session-m2", NOW);
      check(moved.length === 1 && moved[0].name === "meroki" && moved[0].ownerSession === "session-m2" && moved[0].lastSeenAt === NOW, `P12 OK: one update, for the presenting worker's open name only`);
      const kept = presentedNameUpdates(names, "w-meroki", null, NOW);
      check(kept.length === 1 && kept[0].ownerSession === "session-m", `P12 OK: presenting nothing leaves the recorded session alone`);
    }

    // --------------------------------------------- §C Host-level units
    console.log("\n=== §C Host-level units ===");
    // Register the names the host cases resolve: meroki (live,
    // session-m) and dark (bound to w-dark, whose worker is then
    // closed — the name goes dark but still resolves).
    {
      const r = await postJson("/register-worker", { workerId: "w-meroki", ownerSession: "session-m", name: "meroki" });
      check(r.status === 200, `SETUP OK: register meroki exits 200 (got ${r.status}: ${JSON.stringify(r.body).slice(0, 200)})`);
      check((r.body as any)?.name?.name === "meroki" && (r.body as any)?.name?.ownerSession === "session-m", `SETUP OK: the register response carries the bound name record`);
      const r2 = await postJson("/register-worker", { workerId: "w-dark", ownerSession: "session-d1", name: "dark" });
      check(r2.status === 200, `SETUP OK: register dark exits 200 (got ${r2.status})`);
      const c = await postJson("/close-worker", { workerId: "w-dark" });
      check(c.status === 200, `SETUP OK: close w-dark exits 200 (got ${c.status})`);
      // The binding rules, live on the endpoint: an unowned binding
      // is 400, a live holder's name is 409.
      const bad = await postJson("/register-worker", { workerId: "w-bad", ownerSession: "session-b", name: "" });
      check(bad.status === 400, `SETUP OK: an empty name binding is refused 400 (got ${bad.status})`);
      const clash = await postJson("/register-worker", { workerId: "w-other", ownerSession: "session-x", name: "meroki" });
      check(clash.status === 409, `SETUP OK: a live holder's name is refused 409 (got ${clash.status}: ${JSON.stringify(clash.body).slice(0, 120)})`);
    }
    const host = new Host({ stateDir: STATE_DIR, adapter: new MockAdapter({ gates: "hold" }) });
    // Capture every trap arg the mock adapter receives: the host
    // rewrites a named arg with the resolved `targetSession`
    // before the adapter sees it, so the captured arg IS the
    // resolved tag as it rides to the enqueue.
    const captured: any[] = [];
    host.setCanned("job", (_type, arg) => {
      captured.push(JSON.parse(JSON.stringify(arg ?? null)));
      return { value: { value: "hi" } };
    });
    const nameEvents = (runId: string) =>
      host.journal(runId).filter((e: any) => e.event === "job-name-resolved");
    const errText = (res: any): string => (typeof res.error === "string" ? res.error : JSON.stringify(res.error ?? ""));
    {
      // C1: a named trap resolves to the session that holds the
      // agent — not the launcher, not the run owner.
      host.submit(JOB_NAMED, { runId: "c1-job", input: { value: "hi" }, launchedBy: "session-d", owner: "session-l1" });
      await host.runQueue();
      check(host.result("c1-job").status === "done", `C1 OK: named run completes done (got ${host.result("c1-job").status})`);
      check(captured.length === 1, `C1 OK: the job trap dispatched once (got ${captured.length})`);
      check(captured[0]?.targetName === "meroki", `C1 OK: the trap arg carries targetName meroki (got ${JSON.stringify(captured[0]?.targetName)})`);
      check(captured[0]?.targetSession === "session-m", `C1 OK: the trap arg carries targetSession session-m (got ${JSON.stringify(captured[0]?.targetSession)})`);
      check(captured[0]?.target === undefined, `C1 OK: the trap arg carries no target field (got ${JSON.stringify(captured[0]?.target)})`);
      const evs = nameEvents("c1-job");
      check(evs.length === 1, `C1 OK: exactly one job-name-resolved event (got ${evs.length})`);
      check(evs[0]?.targetName === "meroki" && evs[0]?.targetSession === "session-m", `C1 OK: the event names meroki + session-m`);
      check(typeof evs[0]?.trapId === "string" && evs[0].trapId.startsWith("c1-job/"), `C1 OK: the event names the run's trap (got ${JSON.stringify(evs[0]?.trapId)})`);
    }
    {
      // C2: an unknown name refuses loudly at dispatch and enqueues
      // nothing — the run fails, the adapter never sees the trap.
      const before = captured.length;
      host.submit(JOB_UNKNOWN, { runId: "c2-job", input: { value: "hi" }, launchedBy: "session-d", owner: "session-l1" });
      await host.runQueue();
      const res = host.result("c2-job") as any;
      check(res.status === "failed", `C2 OK: an unknown-name run fails (got ${res.status})`);
      check(errText(res).includes('"ghost"'), `C2 OK: the failure names the unknown agent (got ${JSON.stringify(errText(res).slice(0, 200))})`);
      check(captured.length === before, `C2 OK: the refused trap never reached the adapter (captured ${captured.length}, was ${before})`);
      check(nameEvents("c2-job").length === 0, `C2 OK: no job-name-resolved event for the refused run`);
      check(!(await getJobs()).some((j) => j.runId === "c2-job"), `C2 OK: no job enqueued for the refused run`);
    }
    {
      // C3: a dark name resolves to its LAST-SEEN session — the job
      // waits tagged to it, not silently re-routed — and the name
      // report names the silence.
      host.submit(JOB_DARK, { runId: "c3-job", input: { value: "hi" }, launchedBy: "session-d", owner: "session-l1" });
      await host.runQueue();
      check(host.result("c3-job").status === "done", `C3 OK: the dark-name run completes done (got ${host.result("c3-job").status})`);
      const last = captured[captured.length - 1];
      check(last?.targetName === "dark", `C3 OK: the trap arg carries targetName dark (got ${JSON.stringify(last?.targetName)})`);
      check(last?.targetSession === "session-d1", `C3 OK: the trap arg carries the LAST-SEEN session session-d1, not a live session (got ${JSON.stringify(last?.targetSession)})`);
      const evs = nameEvents("c3-job");
      check(evs.length === 1 && evs[0]?.targetSession === "session-d1", `C3 OK: the event records the last-seen session`);
      const dark = await httpJson(`${SERVER_URL}/names/dark`);
      check(dark.status === 200, `C3 OK: GET /names/dark exits 200 (got ${dark.status})`);
      check((dark.body as any)?.name?.status === "dead", `C3 OK: the dark-name report says dead (got ${JSON.stringify((dark.body as any)?.name?.status)})`);
      check((dark.body as any)?.name?.ownerSession === "session-d1", `C3 OK: the report names the last-seen session session-d1`);
      check(typeof (dark.body as any)?.name?.silenceMs === "number" && (dark.body as any).name.silenceMs >= 0, `C3 OK: the report carries a silence duration (got ${(dark.body as any)?.name?.silenceMs})`);
    }

    {
      // C4: target + targetName together refuse — one dispatch
      // target per job.
      const before = captured.length;
      host.submit(JOB_BOTH, { runId: "c4-job", input: { value: "hi" }, launchedBy: "session-d", owner: "session-l1" });
      await host.runQueue();
      const res = host.result("c4-job") as any;
      check(res.status === "failed", `C4 OK: a both-targets run fails (got ${res.status})`);
      check(errText(res).includes("one dispatch target"), `C4 OK: the failure names one dispatch target (got ${JSON.stringify(errText(res).slice(0, 200))})`);
      check(captured.length === before, `C4 OK: the refused trap never reached the adapter (captured ${captured.length}, was ${before})`);
      check(nameEvents("c4-job").length === 0, `C4 OK: no job-name-resolved event for the refused run`);
      check(!(await getJobs()).some((j) => j.runId === "c4-job"), `C4 OK: no job enqueued for the refused run`);
    }
    {
      // C5: a non-owner `target` value still refuses — a named
      // agent is `targetName`, never a `target` value.
      const before = captured.length;
      host.submit(JOB_TARGET_NAMED, { runId: "c5-job", input: { value: "hi" }, launchedBy: "session-d", owner: "session-l1" });
      await host.runQueue();
      const res = host.result("c5-job") as any;
      check(res.status === "failed", `C5 OK: a named-target run fails (got ${res.status})`);
      check(errText(res).includes('only "owner"'), `C5 OK: the failure names only "owner" (got ${JSON.stringify(errText(res).slice(0, 200))})`);
      check(captured.length === before, `C5 OK: the refused trap never reached the adapter (captured ${captured.length}, was ${before})`);
    }
    {
      // C6: untargeted jobs carry no tag and emit no event.
      host.submit(JOB_PLAIN, { runId: "c6-job", input: { value: "hi" }, launchedBy: "session-d", owner: "session-l1" });
      await host.runQueue();
      check(host.result("c6-job").status === "done", `C6 OK: untargeted run completes done (got ${host.result("c6-job").status})`);
      const last = captured[captured.length - 1];
      check(last?.target === undefined, `C6 OK: the untargeted trap arg carries no target (got ${JSON.stringify(last?.target)})`);
      check(last?.targetName === undefined, `C6 OK: the untargeted trap arg carries no targetName (got ${JSON.stringify(last?.targetName)})`);
      check(last?.targetSession === undefined, `C6 OK: the untargeted trap arg carries no targetSession (got ${JSON.stringify(last?.targetSession)})`);
      check(nameEvents("c6-job").length === 0, `C6 OK: no job-name-resolved event for the untargeted run`);
    }
    {
      // C7 (Q4 invariant): resolution never touches the work — the
      // spec and input ride through byte-identical, and resolution
      // invents no kind. Names select the worker; kinds select
      // the work.
      host.submit(JOB_NAMED, { runId: "c7-job", input: { value: "hi" }, launchedBy: "session-d", owner: "session-l1" });
      await host.runQueue();
      check(host.result("c7-job").status === "done", `C7 OK: named run completes done (got ${host.result("c7-job").status})`);
      const last = captured[captured.length - 1];
      check(last?.spec === "bra50-echo", `C7 OK: the spec rides through untouched (got ${JSON.stringify(last?.spec)})`);
      check(JSON.stringify(last?.input) === JSON.stringify({ value: "hi" }), `C7 OK: the input rides through untouched (got ${JSON.stringify(last?.input)})`);
      check(!("kind" in (last ?? {})), `C7 OK: resolution invents no kind field`);
      check(last?.targetSession === "session-m" && last?.targetName === "meroki", `C7 OK: the only addition is the resolved session`);
    }
    {
      // C8: a closed name refuses loudly at dispatch — a closed
      // name never resolves. Register "doomed", close it, then
      // run the fixture that names it.
      const r = await postJson("/register-worker", { workerId: "w-doomed", ownerSession: "session-x", name: "doomed" });
      check(r.status === 200, `C8 SETUP OK: register doomed exits 200 (got ${r.status})`);
      const c = await postJson("/close-name", { name: "doomed" });
      check(c.status === 200, `C8 SETUP OK: close-name doomed exits 200 (got ${c.status}: ${JSON.stringify(c.body).slice(0, 120)})`);
      check((c.body as any)?.name?.status === "closed", `C8 SETUP OK: the close response says closed`);
      const c2 = await postJson("/close-name", { name: "doomed" });
      check(c2.status === 200 && (c2.body as any)?.alreadyClosed === true, `C8 SETUP OK: closing again is an idempotent 200 with alreadyClosed`);
      const gone = await httpJson(`${SERVER_URL}/names/doomed`);
      check(gone.status === 404, `C8 SETUP OK: GET /names/doomed is 404 once closed (got ${gone.status})`);
      const before = captured.length;
      host.submit(JOB_DOOMED, { runId: "c8-job", input: { value: "hi" }, launchedBy: "session-d", owner: "session-l1" });
      await host.runQueue();
      const res = host.result("c8-job") as any;
      check(res.status === "failed", `C8 OK: a closed-name run fails (got ${res.status})`);
      check(errText(res).includes('"doomed"') && errText(res).includes("closed"), `C8 OK: the failure names the closed agent (got ${JSON.stringify(errText(res).slice(0, 200))})`);
      check(captured.length === before, `C8 OK: the refused trap never reached the adapter (captured ${captured.length}, was ${before})`);
      check(!(await getJobs()).some((j) => j.runId === "c8-job"), `C8 OK: no job enqueued for the refused run`);
      // Re-binding a closed name is refused 409, live on the endpoint.
      const rebind = await postJson("/register-worker", { workerId: "w-doomed2", ownerSession: "session-x", name: "doomed" });
      check(rebind.status === 409, `C8 OK: re-binding a closed name is refused 409 (got ${rebind.status})`);
    }

    // --------------------------------------------- §D live runs
    console.log("\n=== §D live runs ===");
    {
      // D1: named resolve end to end — a run launched by
      // session-d with owner session-l1 naming "meroki" enqueues
      // a job tagged targetSession session-m (NOT session-d, NOT
      // session-l1) and targetName meroki. The drive blocks in the
      // muse adapter's waitForJobSync (no worker ever takes the
      // job), so it runs in a child process; the test polls /jobs
      // for the tag, then cancels the run as its owner.
      const dir1 = path.join(WORKDIR, "state-d1");
      fs.mkdirSync(dir1, { recursive: true });
      const sub = cli(["run", JOB_NAMED, "--run-id", "d1-job", "--input", '{"value":"hi"}', "--state-dir", dir1, "--adapter", "muse", "--clock", "real", "--launched-by", "session-d", "--owner", "session-l1"]);
      check(sub.rc === 0, `D1 OK: submit with --launched-by + --owner exits 0 (got ${sub.rc}: ${(sub.out + sub.err).slice(0, 200)})`);
      check(sub.out.includes("RUN d1-job"), `D1 OK: submit prints RUN d1-job`);
      const child = spawn([BUN, path.join(ROOT, "src", "cli.ts"), "queue", "run", "--state-dir", dir1], {
        stdout: "ignore",
        stderr: "ignore",
        env: { ...process.env },
      });
      try {
        let job: any = null;
        const deadline = Date.now() + JOB_QUEUE_DEADLINE_MS;
        while (Date.now() < deadline) {
          job = (await getJobs()).find((j) => j.runId === "d1-job");
          if (job) break;
          await sleep(100);
        }
        check(!!job, `D1 OK: the named job reached the server queue`);
        if (job) {
          check(job.targetName === "meroki", `D1 OK: the job record carries targetName meroki (got ${JSON.stringify(job.targetName)})`);
          check(job.targetSession === "session-m", `D1 OK: the job record carries targetSession session-m (got ${JSON.stringify(job.targetSession)})`);
          check(job.target === null, `D1 OK: the job record carries no target (got ${JSON.stringify(job.target)})`);
          check(job.targetSession !== "session-d" && job.targetSession !== "session-l1", `D1 OK: the tag is the named session, not the launcher or the run owner`);
          check(job.status === "queued", `D1 OK: the job waits queued — no worker took it (got ${job.status})`);
        }
        const cancel = cli(["cancel", "d1-job", "--reason", "test done", "--owner", "session-l1", "--state-dir", dir1, "--server", SERVER_URL]);
        check(cancel.rc === 0, `D1 OK: cancel as owner exits 0 (got ${cancel.rc}: ${(cancel.out + cancel.err).slice(0, 200)})`);
        check(cancel.out.includes("CANCELLED d1-job"), `D1 OK: cancel prints CANCELLED d1-job`);
        const exited = await Promise.race([
          child.exited.then(() => true),
          sleep(CHILD_EXIT_DEADLINE_MS).then(() => false),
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
      // D2: an unknown name fails loudly at dispatch and enqueues
      // nothing. The drive is synchronous: the trap throws before
      // the adapter is called, so nothing blocks.
      const dir2 = path.join(WORKDIR, "state-d2");
      fs.mkdirSync(dir2, { recursive: true });
      const sub = cli(["run", JOB_UNKNOWN, "--run-id", "d2-job", "--input", '{"value":"hi"}', "--state-dir", dir2, "--adapter", "muse", "--clock", "real", "--launched-by", "session-d", "--owner", "session-l1"]);
      check(sub.rc === 0, `D2 OK: unknown-name submit exits 0 (got ${sub.rc})`);
      const drive = cli(["queue", "run", "--state-dir", dir2]);
      check(drive.rc === 1, `D2 OK: the drive exits 1 for the failed run (got ${drive.rc})`);
      check((drive.out + drive.err).includes('"ghost"'), `D2 OK: the drive failure names the unknown agent (got ${JSON.stringify((drive.out + drive.err).slice(0, 300))})`);
      check(!(await getJobs()).some((j) => j.runId === "d2-job"), `D2 OK: no job enqueued for the refused run`);
    }
    {
      // D3 (Q2): decide-by-name is name-only, never stolen. A
      // decide job tagged to the name's session is claimed only
      // by a worker presenting that session — a worker presenting
      // another session never sees it.
      const decide = await postJson("/enqueue", { spec: "bra50-echo", input: { value: "hi" }, runId: "d3-run", trapId: "d3-run/trap-0", targetName: "meroki", targetSession: "session-m", isDecision: true });
      check(decide.status === 200, `D3 OK: direct enqueue of the named decide exits 200 (got ${decide.status})`);
      const decideJobId = (decide.body as any)?.jobId as string;
      check(typeof decideJobId === "string", `D3 OK: enqueue returns a jobId`);
      const thief = await httpJson(`${SERVER_URL}/get-job?workerId=w-thief&ownerSession=session-other&waitMs=0`);
      check(thief.status === 200, `D3 OK: get-job as another session exits 200 (got ${thief.status})`);
      check((thief.body as any)?.job === null, `D3 OK: another session never claims the named decide (got ${JSON.stringify((thief.body as any)?.job)?.slice(0, 120)})`);
      const owner = await httpJson(`${SERVER_URL}/get-job?workerId=w-meroki&ownerSession=session-m&waitMs=0`);
      check((owner.body as any)?.job?.jobId === decideJobId, `D3 OK: the named session claims its decide (got ${JSON.stringify((owner.body as any)?.job?.jobId)})`);
      const done = await postJson("/complete-job", { jobId: decideJobId, workerId: "w-meroki" });
      check(done.status === 200, `D3 OK: completing the decide exits 200 (got ${done.status})`);
    }
    {
      // D4: the dark-name report, live — GET /names/dark names
      // the dead agent (status + last-seen session + silence),
      // and a job for it stays tagged to the last session, never
      // silently re-routed to a live one.
      const dark = await httpJson(`${SERVER_URL}/names/dark`);
      check(dark.status === 200, `D4 OK: GET /names/dark exits 200 (got ${dark.status})`);
      check((dark.body as any)?.name?.status === "dead", `D4 OK: the report says dead (got ${JSON.stringify((dark.body as any)?.name?.status)})`);
      check((dark.body as any)?.name?.ownerSession === "session-d1", `D4 OK: the report names session-d1`);
      check(typeof (dark.body as any)?.name?.silenceMs === "number" && (dark.body as any).name.silenceMs >= 0, `D4 OK: the report carries a silence duration`);
      const enq = await postJson("/enqueue", { spec: "bra50-echo", input: { value: "hi" }, runId: "d4-run", trapId: "d4-run/trap-0", targetName: "dark", targetSession: "session-d1" });
      check(enq.status === 200, `D4 OK: direct enqueue of the dark-name job exits 200 (got ${enq.status})`);
      const job = (await getJobs()).find((j) => j.jobId === (enq.body as any)?.jobId);
      check(job?.targetSession === "session-d1", `D4 OK: the dark job stays tagged to the last session (got ${JSON.stringify(job?.targetSession)})`);
      check(job?.targetName === "dark", `D4 OK: the dark job carries its name`);
      const list = await httpJson(`${SERVER_URL}/names`);
      check(list.status === 200 && Array.isArray((list.body as any)?.names), `D4 OK: GET /names exits 200 with a list`);
      check(((list.body as any)?.names as any[]).some((n) => n.name === "meroki" && n.status === "live"), `D4 OK: the list shows meroki live`);
      check(((list.body as any)?.names as any[]).some((n) => n.name === "dark" && n.status === "dead"), `D4 OK: the list shows dark dead`);
    }
    {
      // D5: reassign re-resolves the name. A run with one named
      // job (meroki → session-m) and one unnamed job (session-l1)
      // is reassigned to session-n after the name moves to a new
      // incarnation (session-m2): the named job follows its NAME,
      // the unnamed job follows the run's new owner. Then the
      // name is closed and the run is reassigned again: the name
      // no longer resolves, so both named jobs fall back to the
      // new owner and the name is listed as unresolved.
      const sub = cli(["run", JOB_PLAIN, "--run-id", "d5-run", "--input", '{"value":"hi"}', "--state-dir", STATE_DIR, "--adapter", "direct", "--clock", "real", "--gates", "hold", "--owner", "session-l1", "--launched-by", "director"]);
      check(sub.rc === 0, `D5 OK: target run submits (got ${sub.rc}: ${(sub.out + sub.err).slice(0, 200)})`);
      const named = await postJson("/enqueue", { spec: "bra50-echo", input: { value: "hi" }, runId: "d5-run", trapId: "d5-run/trap-0", targetName: "meroki", targetSession: "session-m" });
      check(named.status === 200, `D5 OK: enqueue the named job exits 200 (got ${named.status})`);
      const unnamed = await postJson("/enqueue", { spec: "bra50-echo", input: { value: "hi" }, runId: "d5-run", trapId: "d5-run/trap-1", targetSession: "session-l1" });
      check(unnamed.status === 200, `D5 OK: enqueue the unnamed job exits 200 (got ${unnamed.status})`);
      // Move the name: close the old holder, re-bind the name to
      // the new incarnation (Q3, live on the endpoint).
      const closeW = await postJson("/close-worker", { workerId: "w-meroki" });
      check(closeW.status === 200, `D5 OK: close w-meroki exits 200 (got ${closeW.status})`);
      const rebind = await postJson("/register-worker", { workerId: "w-meroki-2", ownerSession: "session-m2", name: "meroki" });
      check(rebind.status === 200, `D5 OK: the incarnation re-binds meroki exits 200 (got ${rebind.status}: ${JSON.stringify(rebind.body).slice(0, 160)})`);
      check((rebind.body as any)?.name?.ownerSession === "session-m2", `D5 OK: the re-bound name resolves to session-m2`);
      const r1 = await postJson("/reassign-run", { runId: "d5-run", newOwner: "session-n" });
      check(r1.status === 200, `D5 OK: reassign exits 200 (got ${r1.status}: ${JSON.stringify(r1.body).slice(0, 200)})`);
      check((r1.body as any)?.oldOwner === "session-l1" && (r1.body as any)?.newOwner === "session-n", `D5 OK: the run record moves session-l1 → session-n`);
      check((r1.body as any)?.reresolved === 1, `D5 OK: exactly one job re-resolved (got ${JSON.stringify((r1.body as any)?.reresolved)})`);
      check(Array.isArray((r1.body as any)?.namesUnresolved) && (r1.body as any).namesUnresolved.length === 0, `D5 OK: no names unresolved on the first reassign`);
      const jobs1 = await getJobs();
      const namedJob1 = jobs1.find((j) => j.jobId === (named.body as any)?.jobId);
      const unnamedJob1 = jobs1.find((j) => j.jobId === (unnamed.body as any)?.jobId);
      check(namedJob1?.targetSession === "session-m2", `D5 OK: the named job follows its name to session-m2 (got ${JSON.stringify(namedJob1?.targetSession)})`);
      check(namedJob1?.targetName === "meroki", `D5 OK: the named job keeps its name`);
      check(unnamedJob1?.targetSession === "session-n", `D5 OK: the unnamed job follows the new owner to session-n (got ${JSON.stringify(unnamedJob1?.targetSession)})`);
      // Now close the name and reassign again: the name no longer
      // resolves, so the named jobs fall back to the new owner
      // and the name is listed as unresolved.
      const named2 = await postJson("/enqueue", { spec: "bra50-echo", input: { value: "hi" }, runId: "d5-run", trapId: "d5-run/trap-2", targetName: "meroki", targetSession: "session-m2" });
      check(named2.status === 200, `D5 OK: enqueue a second named job exits 200 (got ${named2.status})`);
      const closeN = await postJson("/close-name", { name: "meroki" });
      check(closeN.status === 200, `D5 OK: close-name meroki exits 200 (got ${closeN.status})`);
      const r2 = await postJson("/reassign-run", { runId: "d5-run", newOwner: "session-n2" });
      check(r2.status === 200, `D5 OK: second reassign exits 200 (got ${r2.status})`);
      check((r2.body as any)?.reresolved === 0, `D5 OK: nothing re-resolves once the name is closed (got ${JSON.stringify((r2.body as any)?.reresolved)})`);
      check(JSON.stringify((r2.body as any)?.namesUnresolved) === JSON.stringify(["meroki"]), `D5 OK: the unresolved list names meroki (got ${JSON.stringify((r2.body as any)?.namesUnresolved)})`);
      const jobs2 = await getJobs();
      const namedJob2 = jobs2.find((j) => j.jobId === (named.body as any)?.jobId);
      const namedJob2b = jobs2.find((j) => j.jobId === (named2.body as any)?.jobId);
      const unnamedJob2 = jobs2.find((j) => j.jobId === (unnamed.body as any)?.jobId);
      check(namedJob2?.targetSession === "session-n2", `D5 OK: the first named job falls back to session-n2 (got ${JSON.stringify(namedJob2?.targetSession)})`);
      check(namedJob2b?.targetSession === "session-n2", `D5 OK: the second named job falls back to session-n2 (got ${JSON.stringify(namedJob2b?.targetSession)})`);
      check(unnamedJob2?.targetSession === "session-n2", `D5 OK: the unnamed job follows the second new owner (got ${JSON.stringify(unnamedJob2?.targetSession)})`);
    }
    {
      // D6: a direct-adapter named run records the resolution in
      // the journal and completes in-process; the direct adapter
      // ignores the tag (there is no dispatch choice to enforce
      // there), exactly as the owner case does.
      const dir6 = path.join(WORKDIR, "state-d6");
      fs.mkdirSync(dir6, { recursive: true });
      const workerScript = path.join(WORKDIR, "echo-worker.ts");
      fs.writeFileSync(
        workerScript,
        `#!/usr/bin/env bun\n// Echo worker for BRA-50 D6: returns { value: input.value }.\nimport * as fs from "node:fs";\nfunction readPayloadArg(raw) { const t = raw ?? "{}"; if (!t.startsWith("agentts-file:")) return JSON.parse(t); return JSON.parse(fs.readFileSync(t.slice("agentts-file:".length), "utf8")); }\nconst payload = readPayloadArg(process.argv[2]);\nconst input = payload.input ?? {};\nconsole.log(JSON.stringify({ value: typeof input.value === "string" ? input.value : "" }));\n`,
      );
      const workersJson = path.join(WORKDIR, "workers-d6.json");
      fs.writeFileSync(workersJson, JSON.stringify({ "bra50-echo": workerScript }));
      // The name was closed in D5; re-register it under a fresh
      // name for this run (a closed name is never re-bound).
      const reg = await postJson("/register-worker", { workerId: "w-meroki-3", ownerSession: "session-m3", name: "meroki-3" });
      check(reg.status === 200, `D6 SETUP OK: register meroki-3 exits 200 (got ${reg.status})`);
      const sub = cli(["run", JOB_NAMED3, "--run-id", "d6-job", "--input", '{"value":"hi"}', "--state-dir", dir6, "--adapter", "direct", "--clock", "real", "--workers-config", workersJson, "--launched-by", "session-d", "--owner", "session-l1"]);
      check(sub.rc === 0, `D6 OK: direct submit exits 0 (got ${sub.rc}: ${(sub.out + sub.err).slice(0, 200)})`);
      const drive = cli(["queue", "run", "--adapter", "direct", "--workers-config", workersJson, "--state-dir", dir6]);
      check(drive.rc === 0, `D6 OK: direct drive exits 0 (got ${drive.rc}: ${(drive.out + drive.err).slice(0, 300)})`);
      const res = cli(["result", "d6-job", "--state-dir", dir6]);
      check(res.rc === 0 && JSON.parse(res.out).value === "hi", `D6 OK: result returns the echoed value (got ${JSON.stringify(res.out.slice(0, 120))})`);
      const reader = new Host({ stateDir: dir6, adapter: new MockAdapter({ gates: "hold" }) });
      const evs = reader.journal("d6-job").filter((e: any) => e.event === "job-name-resolved");
      check(evs.length === 1, `D6 OK: exactly one job-name-resolved event (got ${evs.length})`);
      check(evs[0]?.targetName === "meroki-3" && evs[0]?.targetSession === "session-m3", `D6 OK: the event names meroki-3 + session-m3`);
    }
  } finally {
    await stopServer();
  }
  const n = FAILURES.length;
  console.log(n === 0 ? "\nPASS bra50" : `\nFAIL bra50: ${n} failure(s)`);
  if (n > 0) for (const f of FAILURES) console.log(`  - ${f}`);
  return n === 0 ? 0 : 1;
}

process.exit(await main());
