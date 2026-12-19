// test-bra213 — the long-lived workers suite (BRA-213).
//
// §A: pure unit checks — the worker registry (status derivation,
//     registration refusal, dead-after threshold, idle-timeout
//     default), the lifecycle parsers/report/script-builder.
// §B: `agentts check` on workflows/library/worker-lifecycle.ts
//     (entry manageWorkers(WorkerLifecycleInput)); the runner
//     (worker-loop.ts) and get-job.ts load (bun build).
// §C: suite-inventory + run.sh + README §1.19 + CHANGELOG wiring.
// §D: live runs on scratch servers/state only — never the
//     production port 18741, never the production state dir, never
//     the real Linear. A test that submits in-process sets
//     AGENTTS_WORKER_SERVER to the throwaway server (random port)
//     before submitting.
//
// §D cases (workflow cases first, on the clean server, then the
// loop cases — the registry accumulates, so counts are asserted
// only while the server is still clean):
//   W1 register a worker (drive through the CLI on direct).
//   W2 list: one lead's workers vs the PM's view of all.
//   W3 close a worker (drive through the CLI on direct).
//   W4 register with no owner (failed — refused at registration).
//   W5 close an unknown worker (failed).
//   W6 cancelled run (failed, nothing written; the queue entry is
//     seeded like test-bra251 case H).
//   D1 a lead spawns a worker that claims and completes ≥2 jobs in
//     sequence without being re-spawned.
//   D-K (the kill test): spawn a worker, give it a job, kill the
//     worker mid-job, confirm the job re-queues after lease expiry
//     (short lease in the fixture) and completes on another worker.
//   D2 idle timeout ends the worker at the override (and not before).
//   D3 lead close ends the worker cleanly after its in-flight job
//     (and ends an idle-parked worker promptly).
//   D4 the registry lists the lead's workers and the PM sees all
//     (live, after the loop cases — by entry, not by count).
//   D5 no memory file is written and no chat session is created by
//     any §D run (assert the absence, do not just not do it).
//   D6 trap stdout stays well under ~60KB on every §D run.
//
// Run: bun tests/test-bra213.ts — run from apps/agentts.
// Exit 0 = all checks pass; any failure exits 1. A failed check
// prints the § + case + detail to stderr and the summary exits 1.

import * as fs from "node:fs";
import * as path from "node:path";
import { spawn, spawnSync, type Subprocess } from "node:child_process";

import {
  WORKER_DEAD_AFTER_MS,
  DEFAULT_WORKER_IDLE_TIMEOUT_MS,
  buildRegistry,
  deriveWorkerStatus,
  validateRegistration,
  type RegistryWorkerRecord,
} from "../src/worker-registry";
import { heartbeatIntervalMs } from "../src/heartbeat-interval";
import {
  lifecycleScript,
  parseLifecycleSummary,
  buildLifecycleReport,
  lifecycleErrorMessage,
  WORKER_LIFECYCLE_KNOWN_LIMIT,
  WORKER_LIFECYCLE_BUN_PATH,
} from "../workflows/library/worker-lifecycle";

const ROOT = path.resolve(import.meta.dir, "..");
const REPO = path.resolve(ROOT, "..", "..");
const WORKDIR =
  process.env.BRA213_WORKDIR ?? fs.mkdtempSync(path.join(process.env.TMPDIR ?? "/tmp", "bra213-"));
const STATE_DIR = path.join(WORKDIR, "state");
const SERVER_DIR = STATE_DIR;
const PORT = 30000 + Math.floor(Math.random() * 20000);
const SERVER_URL = `http://127.0.0.1:${PORT}`;
const BUN = WORKER_LIFECYCLE_BUN_PATH;
const LIFECYCLE_WF = path.join(ROOT, "workflows", "library", "worker-lifecycle.ts");
const NOW = Date.now();

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let passed = 0;
let failed = 0;
function check(ok: boolean, label: string, detail = ""): void {
  if (ok) {
    passed++;
    // One " OK:" line per passing check — the tier-1 counter
    // counts " OK:" occurrences, so a silent pass would make the
    // section's checks invisible to it.
    console.log(` OK: ${label}`);
  } else {
    failed++;
    console.error(`FAIL: ${label}${detail ? " — " + detail : ""}`);
  }
}
function fail(label: string, detail = ""): void {
  check(false, label, detail);
}
function eq(actual: unknown, expected: unknown, label: string): void {
  check(
    actual === expected,
    label,
    `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
  );
}

function cli(args: string[], extraEnv: Record<string, string> = {}): { rc: number; out: string; err: string } {
  const r = spawnSync(BUN, [path.join(ROOT, "src", "cli.ts"), ...args], {
    encoding: "utf8",
    cwd: ROOT,
    env: {
      ...process.env,
      AGENTTS_WORKER_SERVER: SERVER_URL,
      DQUICKTS: process.env.DQUICKTS ?? `${process.env.HOME}/workspace/dquickts-build-minimal`,
      ...extraEnv,
    },
  });
  return { rc: r.status ?? 1, out: r.stdout ?? "", err: r.stderr ?? "" };
}

// Named generous finite bound (BACKLOG 12750): the fixed unnamed
// 10s deadline expired under rotation-72 drive load, and a child
// killed before answering /health was indistinguishable from slow
// startup. Capture the child exit; retry once on child death.
const SERVER_UP_DEADLINE_MS = 300_000;
let server: ReturnType<typeof spawn> | null = null;
async function startServer(boundMs: number = SERVER_UP_DEADLINE_MS): Promise<void> {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  let lastDetail = "";
  for (let attempt = 1; attempt <= 2; attempt++) {
    server = spawn(BUN, [path.join(ROOT, "src", "agentts-worker.ts"), "--state-dir", SERVER_DIR, "--port", String(PORT)], {
      stdout: "ignore",
      stderr: "ignore",
      env: { ...process.env },
    });
    const child = server;
    const deadline = Date.now() + boundMs;
    for (;;) {
      try {
        const res = await fetch(`${SERVER_URL}/health`);
        if (res.ok) return;
      } catch { /* not up yet */ }
      if (child.exitCode !== null || child.signalCode !== null) {
        lastDetail = `attempt ${attempt} child exited exitCode=${child.exitCode} signalCode=${child.signalCode}`;
        break;
      }
      if (Date.now() > deadline) {
        const detail = `attempt ${attempt} child exitCode=${child.exitCode} signalCode=${child.signalCode}`;
        await stopServer();
        throw new Error(`bra213 server did not come up within ${boundMs}ms (SERVER_UP_DEADLINE_MS=${SERVER_UP_DEADLINE_MS}; ${detail})`);
      }
      await sleep(50);
    }
    await stopServer();
  }
  throw new Error(`bra213 server did not come up within ${boundMs}ms (SERVER_UP_DEADLINE_MS=${SERVER_UP_DEADLINE_MS}; ${lastDetail})`);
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

async function httpJson(url: string, init?: RequestInit): Promise<{ status: number; body: any }> {
  const res = await fetch(url, init);
  const body = await res.json().catch(() => null);
  return { status: res.status, body };
}
function enqueue(body: Record<string, unknown>): Promise<{ status: number; body: any }> {
  return httpJson(`${SERVER_URL}/enqueue`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}
function getJob(workerId: string, ownerSession?: string, waitMs = 0): Promise<{ status: number; body: any }> {
  const q = new URLSearchParams({ workerId, waitMs: String(waitMs) });
  if (ownerSession !== undefined) q.set("ownerSession", ownerSession);
  return httpJson(`${SERVER_URL}/get-job?${q.toString()}`);
}
function jobs(): Promise<{ status: number; body: any }> {
  return httpJson(`${SERVER_URL}/jobs`);
}
function registerWorker(workerId: string, ownerSession?: string): Promise<{ status: number; body: any }> {
  return httpJson(`${SERVER_URL}/register-worker`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ workerId, ownerSession }),
  });
}
function listWorkers(owner?: string): Promise<{ status: number; body: any }> {
  const q = owner ? `?owner=${encodeURIComponent(owner)}` : "";
  return httpJson(`${SERVER_URL}/workers${q}`);
}
function closeWorker(workerId: string): Promise<{ status: number; body: any }> {
  return httpJson(`${SERVER_URL}/close-worker`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ workerId }),
  });
}
function completeJob(jobId: string, workerId: string): Promise<{ status: number; body: any }> {
  return httpJson(`${SERVER_URL}/complete-job`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jobId, workerId, result: { ok: true } }),
  });
}

function readJson(p: string): Record<string, any> | null {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8")) as Record<string, any>;
  } catch {
    return null;
  }
}

/** Drive one manageWorkers input through the CLI (submit + queue
 * run + result) in its own fresh state dir and return the parsed
 * result JSON, or null on a CLI failure. */
function driveLifecycle(
  runId: string,
  input: unknown,
  stateDir: string,
): Record<string, any> | null {
  const inputFile = path.join(WORKDIR, `input-${runId}.json`);
  fs.writeFileSync(inputFile, JSON.stringify(input));
  // The queue entry's owner/launchedBy come from the CLI flags
  // (BRA-211), not from the workflow input — pass them so the
  // entry carries the owner the workflow input names.
  const ownerFlag = (input as any)?.owner as string | undefined;
  const launchedByFlag = (input as any)?.launchedBy as string | undefined;
  const sub = cli([
    "run", LIFECYCLE_WF,
    "--run-id", runId,
    "--input-file", inputFile,
    "--state-dir", stateDir,
    "--adapter", "direct", "--clock", "real", "--gates", "hold",
    ...(ownerFlag ? ["--owner", ownerFlag] : []),
    "--launched-by", launchedByFlag ?? "director",
  ]);
  check(sub.rc === 0, `SUBMIT: CLI run exits 0 for ${runId} (got ${sub.rc}: ${(sub.out + sub.err).slice(0, 200)})`);
  check(sub.out.includes(`RUN ${runId}`), `SUBMIT: submit prints RUN ${runId}`);
  if (sub.rc !== 0) return null;
  const drive = cli(["queue", "run", "--state-dir", stateDir, "--gates", "hold"]);
  check(drive.rc === 0, `DRIVE: queue run exits 0 for ${runId} (got ${drive.rc}: ${(drive.out + drive.err).slice(0, 300)})`);
  if (drive.rc !== 0) return null;
  const res = cli(["result", runId, "--state-dir", stateDir]);
  check(res.rc === 0, `RESULT: result exits 0 for ${runId} (got ${res.rc}: ${(res.out + res.err).slice(0, 300)})`);
  if (res.rc !== 0) return null;
  try {
    return JSON.parse(res.out) as Record<string, any>;
  } catch {
    fail(`RESULT: result for ${runId} is not JSON (got ${JSON.stringify(res.out.slice(0, 200))})`);
    return null;
  }
}

function lifecycleInput(over: Record<string, any> = {}): Record<string, any> {
  return {
    project: { linearProject: "P-BRA-2", repo: REPO, stateDir: STATE_DIR, roster: {}, ...over.project },
    run: {
      lifecycleId: "BRA-213-W",
      operation: "list",
      serverUrl: SERVER_URL,
      workDir: path.join(WORKDIR, "w"),
      ...over.run,
    },
    launchedBy: "director",
    owner: "owner-L-A",
    ...over.top,
  };
}

// ------------------------------------------------------------------ §A
function sectionA(): void {
  // Registry status derivation.
  const rec = (over: Partial<RegistryWorkerRecord> & { id: string }): RegistryWorkerRecord => ({
    id: over.id,
    // Explicit null is a real value (legacy worker) — only an
    // absent field defaults to "L-A".
    ownerSession: over.ownerSession === undefined ? "L-A" : over.ownerSession,
    spawnedAt: over.spawnedAt ?? NOW - 1000,
    lastSeenAt: over.lastSeenAt ?? NOW,
    closed: over.closed ?? false,
    closedAt: over.closedAt ?? null,
  });
  eq(deriveWorkerStatus(rec({ id: "w1" }), "job-1", NOW), "alive", "A status: seen + running job -> alive");
  eq(deriveWorkerStatus(rec({ id: "w1" }), null, NOW), "idle", "A status: seen + no job -> idle");
  eq(deriveWorkerStatus(rec({ id: "w1", lastSeenAt: NOW - 400_000 }), null, NOW), "dead", "A status: silent 400s (> 300s) -> dead");
  eq(deriveWorkerStatus(rec({ id: "w1", lastSeenAt: NOW - 100_000 }), null, NOW), "idle", "A status: silent 100s (< 300s) -> idle, not dead");
  eq(deriveWorkerStatus(rec({ id: "w1", closed: true, closedAt: NOW }), "job-1", NOW), "closed", "A status: closed wins over alive");
  eq(deriveWorkerStatus(rec({ id: "w1", closed: true, lastSeenAt: NOW - 900_000 }), null, NOW), "closed", "A status: closed wins over dead");
  eq(
    deriveWorkerStatus(rec({ id: "w1", lastSeenAt: NOW - 90_000 }), null, NOW, { deadAfterMs: 60_000 }),
    "dead",
    "A status: custom deadAfterMs 60s flags a 90s silence",
  );
  eq(
    deriveWorkerStatus(rec({ id: "w1", lastSeenAt: NOW - 30_000 }), null, NOW, { deadAfterMs: 60_000 }),
    "idle",
    "A status: custom deadAfterMs 60s does not flag a 30s silence",
  );

  // Registry build: sorted, running-job lookup, legacy owner null.
  {
    const workers = [
      rec({ id: "w-b", ownerSession: null, lastSeenAt: NOW }),
      rec({ id: "w-a", lastSeenAt: NOW }),
    ];
    const jobs = [
      { jobId: "j-2", status: "running", workerId: "w-a" },
      { jobId: "j-1", status: "completed", workerId: "w-a" },
      { jobId: "j-3", status: "queued", workerId: null },
    ];
    const reg = buildRegistry(workers, jobs, NOW);
    eq(reg.length, 2, "A registry: two entries");
    eq(reg[0]?.workerId, "w-a", "A registry: sorted by worker id");
    eq(reg[0]?.runningJobId, "j-2", "A registry: running job found, completed/queued ignored");
    eq(reg[0]?.status, "alive", "A registry: running -> alive");
    eq(reg[1]?.ownerSession, null, "A registry: legacy worker keeps a null owner");
    eq(reg[1]?.status, "idle", "A registry: seen, no job -> idle");
    eq(reg[1]?.spawnedAt, NOW - 1000, "A registry: spawnedAt carried");
  }

  // Registration refusal: no owner, loudly.
  {
    const ok = validateRegistration("w-1", "L-A");
    eq(ok.workerId, "w-1", "A register: valid registration passes the worker id through");
    eq(ok.ownerSession, "L-A", "A register: valid registration passes the owner through");
    let threw = false;
    try {
      validateRegistration("w-1", undefined);
    } catch (e) {
      threw = true;
      check((e as Error).message.includes("no owner"), "A register: missing owner names the refusal");
    }
    check(threw, "A register: missing owner throws");
    threw = false;
    try {
      validateRegistration("w-1", "");
    } catch {
      threw = true;
    }
    check(threw, "A register: empty owner throws");
    threw = false;
    try {
      validateRegistration("", "L-A");
    } catch {
      threw = true;
    }
    check(threw, "A register: missing workerId throws");
  }

  // Policy constants.
  eq(DEFAULT_WORKER_IDLE_TIMEOUT_MS, 30 * 60 * 1000, "A policy: the idle-timeout default is 30 minutes");
  eq(WORKER_DEAD_AFTER_MS, 300_000, "A policy: the dead-after window is 300s (one lease window)");

  // Heartbeat interval (defect 29): the renewal must beat the lease —
  // the interval is at most leaseMs/3 for every lease the server
  // grants, so the first renewal lands well inside the lease.
  for (const lease of [300, 1000, 3000, 7000, 300_000]) {
    check(
      heartbeatIntervalMs(lease) <= lease / 3,
      `A heartbeat: interval for a ${lease}ms lease is at most lease/3`,
      `interval was ${heartbeatIntervalMs(lease)}ms, lease/3 is ${lease / 3}ms`,
    );
  }

  // Lifecycle parsers + report + script builder.
  {
    const s = parseLifecycleSummary('{"ok":true,"operation":"register","workerId":"w-1","ownerSession":"L-A","status":"idle"}');
    eq(s.operation, "register", "A parse: register operation");
    eq(s.workerId, "w-1", "A parse: register workerId");
    eq(s.status, "idle", "A parse: register status");
    const s2 = parseLifecycleSummary('some log line\n{"ok":true,"operation":"list","count":2,"byStatus":{"idle":1,"closed":1},"ownerFilter":null}\n');
    eq(s2.operation, "list", "A parse: the JSON line is found among log lines");
    eq(s2.count, 2, "A parse: list count");
    eq(s2.byStatus?.closed, 1, "A parse: list byStatus");
    const s3 = parseLifecycleSummary('{"ok":true,"operation":"close","workerId":"w-1","alreadyClosed":false,"wasRunning":true,"runningJobId":"job-9"}');
    eq(s3.wasRunning, true, "A parse: close wasRunning");
    eq(s3.runningJobId, "job-9", "A parse: close runningJobId");
    let threw = false;
    try {
      parseLifecycleSummary("no json here");
    } catch {
      threw = true;
    }
    check(threw, "A parse: no JSON line throws");
    threw = false;
    try {
      parseLifecycleSummary('{"ok":false,"operation":"list","count":0,"byStatus":{}}');
    } catch {
      threw = true;
    }
    check(threw, "A parse: ok false throws");
    threw = false;
    try {
      parseLifecycleSummary('{"ok":true,"operation":"list","byStatus":{}}');
    } catch {
      threw = true;
    }
    check(threw, "A parse: list without a count throws");
    threw = false;
    try {
      parseLifecycleSummary('{"ok":true,"operation":"explode"}');
    } catch {
      threw = true;
    }
    check(threw, "A parse: unknown operation throws");

    const rep = buildLifecycleReport({
      lifecycleId: "BRA-213-A",
      verdict: "done",
      dryRun: false,
      owner: "L-A",
      cancelChecked: true,
      cancelled: false,
      operation: "close",
      workerId: "w-1",
      alreadyClosed: true,
      outFile: "/tmp/out.json",
    });
    eq(rep.verdict, "done", "A report: verdict done");
    check(rep.notes.some((n) => n.includes("already closed")), "A report: already-closed is named in notes");
    check(rep.knownLimit === WORKER_LIFECYCLE_KNOWN_LIMIT, "A report: the known limit is carried verbatim");
    const rep2 = buildLifecycleReport({
      lifecycleId: "BRA-213-A2",
      verdict: "done",
      dryRun: false,
      owner: "L-A",
      cancelChecked: true,
      cancelled: false,
      operation: "list",
      count: 0,
      byStatus: {},
      outFile: "/tmp/out.json",
    });
    check(rep2.notes.some((n) => n.includes("empty")), "A report: an empty list is named in notes");

    const script = lifecycleScript({
      bunPath: BUN,
      scriptPath: REPO + "/apps/agentts/scripts/worker-lifecycle.ts",
      serverUrl: "http://127.0.0.1:18741",
      operation: "register",
      workerId: "w-1",
      ownerSession: "L-A",
      outFile: "/tmp/out.json",
    });
    check(script.includes("--op"), "A script: --op flag");
    check(script.includes("register"), "A script: operation");
    check(script.includes("--worker-id"), "A script: --worker-id flag");
    check(script.includes("--owner-session"), "A script: --owner-session flag");
    check(script.includes("worker-lifecycle.ts"), "A script: script path");
    check(script.includes("w-1"), "A script: worker id");
    eq(lifecycleErrorMessage(""), "(no output)", "A error: empty output");
    eq(lifecycleErrorMessage("ERROR boom\nsecond line"), "ERROR boom", "A error: first line only");
  }
}

// ------------------------------------------------------------------ §B
function sectionB(): void {
  const r = spawnSync(BUN, [path.join(ROOT, "src", "cli.ts"), "check", LIFECYCLE_WF], {
    encoding: "utf8",
    cwd: ROOT,
    env: { ...process.env },
  });
  check(r.status === 0, `B check: agentts check exits 0 on worker-lifecycle.ts (got ${r.status}: ${(r.stdout + r.stderr).slice(0, 300)})`);
  check(
    r.stdout.includes("CHECK OK") && r.stdout.includes("entry manageWorkers(WorkerLifecycleInput)"),
    `B check: entry is manageWorkers(WorkerLifecycleInput) (got ${JSON.stringify(r.stdout.slice(0, 200))})`,
  );
  // The runner loads (parses + bundles) without executing: importing
  // it would run the loop, so bun build is the load check.
  const loop = spawnSync(BUN, ["build", path.join(ROOT, "plugins", "muse", "worker-loop.ts"), "--outfile", path.join(WORKDIR, "loop-build.js")], {
    encoding: "utf8",
    cwd: ROOT,
    env: { ...process.env },
  });
  check(loop.status === 0, `B runner: bun build exits 0 on worker-loop.ts (got ${loop.status}: ${(loop.stdout + loop.stderr).slice(0, 300)})`);
  const gj = spawnSync(BUN, ["build", path.join(ROOT, "plugins", "muse", "get-job.ts"), "--outfile", path.join(WORKDIR, "get-job-build.js")], {
    encoding: "utf8",
    cwd: ROOT,
    env: { ...process.env },
  });
  check(gj.status === 0, `B runner: bun build exits 0 on get-job.ts (got ${gj.status}: ${(gj.stdout + gj.stderr).slice(0, 300)})`);
}

// ------------------------------------------------------------------ §C
function sectionC(): void {
  const inv = readJson(path.join(ROOT, "suite-inventory.json"));
  const sections = Array.isArray((inv as any)?.sections) ? (inv as any).sections : [];
  const bra213 = sections.find((s: any) => s.slug === "bra213");
  check(!!bra213, "C inventory: suite-inventory.json has a bra213 section");
  eq(bra213?.file, "tests/test-bra213.ts", "C inventory: bra213 file is tests/test-bra213.ts");
  eq(bra213?.tier, 1, "C inventory: bra213 is tier 1");
  const runSh = fs.readFileSync(path.join(ROOT, "run.sh"), "utf8");
  check(runSh.includes("section bra213 1"), "C inventory: run.sh has a bra213 section");
  const readme = fs.readFileSync(path.join(ROOT, "workflows", "README.md"), "utf8");
  check(readme.includes("### 1.19"), "C inventory: workflows/README.md has §1.19 (worker-lifecycle)");
  check(readme.includes("| worker-lifecycle |"), "C inventory: workflows/README.md §1 table has the worker-lifecycle row");
  const changelog = fs.readFileSync(path.join(REPO, "CHANGELOG.md"), "utf8");
  check(changelog.includes("BRA-213"), "C inventory: CHANGELOG.md has a BRA-213 entry");
}

// ------------------------------------------------------------------ §D
async function sectionD(): Promise<void> {
  // MARGIN hostile + cross-shift (BACKLOG 12750): forced 1ms
  // bound expires naming the bound, child killed, no orphan; then
  // the real start comes up clean through the same state dir.
  {
    let hostileErr = "";
    try { await startServer(1); } catch (e) { hostileErr = e instanceof Error ? e.message : String(e); }
    check(hostileErr.includes("within 1ms") && server === null, `MARGIN HOSTILE OK: forced 1ms server-up bound expires naming the bound, child killed, no orphan (err ${JSON.stringify(hostileErr)})`);
  }
  await startServer();
  check(Number.isFinite(SERVER_UP_DEADLINE_MS) && SERVER_UP_DEADLINE_MS >= 300_000 && server !== null, `MARGIN CROSS-SHIFT OK: shipped bound finite >=300s (${SERVER_UP_DEADLINE_MS}ms) and the server comes up clean after the killed hostile attempt`);
  try {
    // Worker scripts for the loop cases: fast (immediate result)
    // and slow (sleeps input.sleepMs, then results). The loop
    // passes JSON {spec, input} as argv[2]; small payloads stay
    // inline.
    const fastScript = path.join(WORKDIR, "bra213-fast.ts");
    fs.writeFileSync(
      fastScript,
      [
        "const payload = JSON.parse(process.argv[2]);",
        "console.log(JSON.stringify({ ok: true, echo: payload.input ?? null }));",
        "",
      ].join("\n"),
    );
    const slowScript = path.join(WORKDIR, "bra213-slow.ts");
    fs.writeFileSync(
      slowScript,
      [
        "const payload = JSON.parse(process.argv[2]);",
        "const ms = typeof payload.input?.sleepMs === \"number\" ? payload.input.sleepMs : 1000;",
        "await new Promise((r) => setTimeout(r, ms));",
        "console.log(JSON.stringify({ ok: true, sleptMs: ms }));",
        "",
      ].join("\n"),
    );
    const workersConfig = path.join(WORKDIR, "workers.json");
    fs.writeFileSync(workersConfig, JSON.stringify({ "bra213-fast": fastScript, "bra213-slow": slowScript }));

    const loopRoot = path.join(WORKDIR, "loop-root");
    const loopPath = path.join(ROOT, "plugins", "muse", "worker-loop.ts");

    /** Spawn a worker-loop process. Detached (its own process
     * group) so the kill test can SIGKILL the whole group. */
    function startLoop(args: string[]): { proc: Subprocess; out: string[] } {
      const out: string[] = [];
      const proc = spawn(BUN, [loopPath, "--server", SERVER_URL, "--workspace-root", loopRoot, "--workers-config", workersConfig, ...args], {
        stdout: "pipe",
        stderr: "pipe",
        detached: true,
        env: { ...process.env },
      });
      proc.stdout?.on("data", (d: Buffer) => out.push(d.toString()));
      proc.stderr?.on("data", (d: Buffer) => out.push(d.toString()));
      return { proc, out };
    }
    async function waitExit(proc: Subprocess, timeoutMs: number): Promise<number | null> {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        if (proc.exitCode !== null && proc.exitCode !== undefined) return proc.exitCode;
        // A signal kill leaves exitCode null and sets signalCode
        // (Bun/node child_process) — a SIGKILLed process IS dead.
        if ((proc as any).signalCode) return -1;
        if (Date.now() > deadline) return null;
        await sleep(100);
      }
    }
    async function waitFor<T>(fn: () => Promise<T | null>, timeoutMs: number, what: string): Promise<T> {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const v = await fn();
        if (v !== null && v !== undefined) return v;
        if (Date.now() > deadline) throw new Error(`bra213: timed out after ${timeoutMs}ms waiting for ${what}`);
        await sleep(100);
      }
    }
    async function jobById(jobId: string): Promise<any | null> {
      const all = await jobs();
      return (all.body?.jobs as any[] | undefined)?.find((x) => x.jobId === jobId) ?? null;
    }

    // ---- Workflow cases first (clean server: counts are exact).
    // W1 register a worker (drive through the CLI on direct).
    let w1OutFile = "";
    {
      const w1State = path.join(WORKDIR, "w1-state");
      const input = lifecycleInput({
        project: { stateDir: w1State },
        run: { lifecycleId: "BRA-213-W1", operation: "register", workerId: "W-L1", ownerSession: "L-A", workDir: path.join(WORKDIR, "w1"), runId: "run-bra213-W1" },
      });
      const res = driveLifecycle("run-bra213-W1", input, w1State);
      eq(res?.verdict, "done", "W1 register: verdict done", JSON.stringify(res)?.slice(0, 300));
      eq(res?.workerId, "W-L1", "W1 register: worker id named");
      eq(res?.ownerSession, "L-A", "W1 register: owner named");
      eq(res?.status, "idle", "W1 register: a registered worker that never polled is idle");
      eq(res?.cancelChecked, true, "W1 register: the cancel check ran");
      w1OutFile = path.join(WORKDIR, "w1", "lifecycle-response.json");
      const out = readJson(w1OutFile);
      check(!!out, "W1 register: the full response is on disk");
      eq(out?.worker?.workerId, "W-L1", "W1 register: the response names the worker");
    }
    // W2 list: one lead's workers vs the PM's view of all.
    {
      const r2 = await registerWorker("W-L2", "L-A");
      eq(r2.status, 200, "W2 list: second L-A worker registers", JSON.stringify(r2.body)?.slice(0, 200));
      const r3 = await registerWorker("W-B1", "L-B");
      eq(r3.status, 200, "W2 list: L-B worker registers", JSON.stringify(r3.body)?.slice(0, 200));
      const w2State = path.join(WORKDIR, "w2-state");
      const inputA = lifecycleInput({
        project: { stateDir: w2State },
        run: { lifecycleId: "BRA-213-W2A", operation: "list", ownerFilter: "L-A", workDir: path.join(WORKDIR, "w2a"), runId: "run-bra213-W2A" },
      });
      const resA = driveLifecycle("run-bra213-W2A", inputA, w2State);
      eq(resA?.verdict, "done", "W2 list: lead list verdict done", JSON.stringify(resA)?.slice(0, 300));
      eq(resA?.count, 2, "W2 list: the lead sees only its 2 workers");
      eq(resA?.byStatus?.idle, 2, "W2 list: both are idle");
      const outA = readJson(path.join(WORKDIR, "w2a", "lifecycle-response.json"));
      const idsA = ((outA?.workers as any[]) ?? []).map((w) => w.workerId).sort();
      check(JSON.stringify(idsA) === JSON.stringify(["W-L1", "W-L2"]), "W2 list: the lead's listing names exactly W-L1 + W-L2");
      const w2bState = path.join(WORKDIR, "w2b-state");
      const inputPM = lifecycleInput({
        project: { stateDir: w2bState },
        run: { lifecycleId: "BRA-213-W2B", operation: "list", workDir: path.join(WORKDIR, "w2b"), runId: "run-bra213-W2B" },
      });
      const resPM = driveLifecycle("run-bra213-W2B", inputPM, w2bState);
      eq(resPM?.verdict, "done", "W2 list: PM list verdict done", JSON.stringify(resPM)?.slice(0, 300));
      eq(resPM?.count, 3, "W2 list: the PM sees all 3 workers");
      const outPM = readJson(path.join(WORKDIR, "w2b", "lifecycle-response.json"));
      const idsPM = ((outPM?.workers as any[]) ?? []).map((w) => w.workerId).sort();
      check(JSON.stringify(idsPM) === JSON.stringify(["W-B1", "W-L1", "W-L2"]), "W2 list: the PM's listing names all 3 workers");
    }
    // W3 close a worker (drive through the CLI on direct).
    {
      const w3State = path.join(WORKDIR, "w3-state");
      const input = lifecycleInput({
        project: { stateDir: w3State },
        run: { lifecycleId: "BRA-213-W3", operation: "close", workerId: "W-B1", workDir: path.join(WORKDIR, "w3"), runId: "run-bra213-W3" },
      });
      const res = driveLifecycle("run-bra213-W3", input, w3State);
      eq(res?.verdict, "done", "W3 close: verdict done", JSON.stringify(res)?.slice(0, 300));
      eq(res?.workerId, "W-B1", "W3 close: worker id named");
      eq(res?.alreadyClosed, false, "W3 close: not already closed");
      eq(res?.wasRunning, false, "W3 close: was not running a job");
      const after = await listWorkers();
      const closed = (after.body?.workers as any[] | undefined)?.find((w) => w.workerId === "W-B1");
      eq(closed?.status, "closed", "W3 close: the registry shows the worker closed");
      // Closing again is idempotent, not an error.
      const again = await closeWorker("W-B1");
      eq(again.status, 200, "W3 close: closing again answers 200");
      eq(again.body?.alreadyClosed, true, "W3 close: the second close says alreadyClosed");
    }
    // W4 register with no owner: refused at registration, loudly.
    {
      const direct = await registerWorker("W-NOOWNER", undefined);
      eq(direct.status, 400, "W4 no-owner: the endpoint refuses with 400", JSON.stringify(direct.body)?.slice(0, 200));
      check(String(direct.body?.error ?? "").includes("no owner"), "W4 no-owner: the refusal names the missing owner");
      const w4State = path.join(WORKDIR, "w4-state");
      const input = lifecycleInput({
        project: { stateDir: w4State },
        run: { lifecycleId: "BRA-213-W4", operation: "register", workerId: "W-NOOWNER2", workDir: path.join(WORKDIR, "w4"), runId: "run-bra213-W4" },
        top: { owner: "L-A" },
      });
      // The workflow input itself omits ownerSession (register
      // requires it) — the workflow refuses before calling.
      delete (input.run as any).ownerSession;
      const res = driveLifecycle("run-bra213-W4", input, w4State);
      eq(res?.verdict, "failed", "W4 no-owner: the workflow verdict is failed", JSON.stringify(res)?.slice(0, 300));
      check(
        (res?.notes as string[] | undefined)?.some((n) => n.includes("no owner")),
        "W4 no-owner: the failure names the missing owner",
      );
      check(!fs.existsSync(path.join(WORKDIR, "w4", "lifecycle-response.json")), "W4 no-owner: no response file — nothing was called");
      const all = await listWorkers();
      const ghost = (all.body?.workers as any[] | undefined)?.find((w) => w.workerId === "W-NOOWNER" || w.workerId === "W-NOOWNER2");
      eq(ghost, undefined, "W4 no-owner: no unowned worker was registered");
    }
    // W5 close an unknown worker: the server refuses, the workflow
    // reports failed.
    {
      const w5State = path.join(WORKDIR, "w5-state");
      const input = lifecycleInput({
        project: { stateDir: w5State },
        run: { lifecycleId: "BRA-213-W5", operation: "close", workerId: "W-NOPE", workDir: path.join(WORKDIR, "w5"), runId: "run-bra213-W5" },
      });
      const res = driveLifecycle("run-bra213-W5", input, w5State);
      eq(res?.verdict, "failed", "W5 unknown: verdict failed", JSON.stringify(res)?.slice(0, 300));
      check(
        (res?.notes as string[] | undefined)?.some((n) => n.includes("no worker")),
        "W5 unknown: the failure names the missing worker",
      );
    }
    // W6 cancelled run: refuse before the lifecycle step, writing
    // nothing. The queue entry is seeded like test-bra251 case H:
    // a scratch state dir with a hand-crafted cancelled entry for
    // the workflow's own run id.
    {
      const cancelState = path.join(WORKDIR, "cancel-state");
      fs.mkdirSync(cancelState, { recursive: true });
      fs.writeFileSync(path.join(cancelState, "queue.json"), JSON.stringify([{ runId: "run-bra213-W6", status: "cancelled" }]));
      const w6State = path.join(WORKDIR, "w6-state");
      const input = lifecycleInput({
        project: { stateDir: cancelState },
        run: { lifecycleId: "BRA-213-W6", operation: "list", workDir: path.join(WORKDIR, "w6"), runId: "run-bra213-W6" },
      });
      const res = driveLifecycle("run-bra213-W6", input, w6State);
      eq(res?.verdict, "failed", "W6 cancelled: verdict failed", JSON.stringify(res)?.slice(0, 300));
      eq(res?.cancelled, true, "W6 cancelled: cancelled is true");
      eq(res?.cancelChecked, true, "W6 cancelled: the cancel check ran");
      check(!fs.existsSync(path.join(WORKDIR, "w6", "lifecycle-response.json")), "W6 cancelled: no response file — nothing was written");
    }
    // W7 dry-run: the plan is clean and nothing was called.
    {
      const w7State = path.join(WORKDIR, "w7-state");
      const input = lifecycleInput({
        project: { stateDir: w7State },
        run: { lifecycleId: "BRA-213-W7", operation: "close", workerId: "W-L1", workDir: path.join(WORKDIR, "w7"), dryRun: true, runId: "run-bra213-W7" },
      });
      const res = driveLifecycle("run-bra213-W7", input, w7State);
      eq(res?.verdict, "dry-run", "W7 dry-run: verdict dry-run", JSON.stringify(res)?.slice(0, 300));
      check(!fs.existsSync(path.join(WORKDIR, "w7", "lifecycle-response.json")), "W7 dry-run: no response file — the script never ran");
      // Refresh W-L1's sighting before the idle assertion. W-L1
      // registered in W1 and never heartbeats, so under tier-1
      // load the W1→W7 span crosses WORKER_DEAD_AFTER_MS (300s)
      // and the status derives "dead" — the dry-run closed
      // nothing, only the word moved (BACKLOG 10737). Re-register
      // refreshes lastSeenAt for a live worker and is refused 409
      // for a closed one (closed is terminal), so this cannot
      // mask a real close: had the dry-run closed W-L1, the
      // refresh would refuse and the listing would read "closed".
      await registerWorker("W-L1", "L-A");
      const after = await listWorkers("L-A");
      const wL1 = (after.body?.workers as any[] | undefined)?.find((w) => w.workerId === "W-L1");
      eq(wL1?.status, "idle", "W7 dry-run: W-L1 is still idle — the dry-run closed nothing");
      // Hostile: the refresh must not resurrect a genuinely
      // closed worker (W-B1, closed in W3).
      const resurrect = await registerWorker("W-B1", "L-B");
      eq(resurrect.status, 409, "W7 hostile: re-registering a closed worker is refused 409", JSON.stringify(resurrect.body)?.slice(0, 200));
      const allAfter = await listWorkers();
      const wB1 = (allAfter.body?.workers as any[] | undefined)?.find((w) => w.workerId === "W-B1");
      eq(wB1?.status, "closed", "W7 hostile: a genuinely closed worker still reads closed after a refresh attempt");
    }

    // ---- Loop cases.
    // D1 a lead spawns a worker that claims and completes ≥2 jobs
    // in sequence without being re-spawned.
    const loopOutArrays: string[][] = [];
    {
      const { proc, out } = startLoop(["--worker-id", "W-D1", "--owner-session", "L-A", "--max-jobs", "2"]);
      loopOutArrays.push(out);
      const e1 = await enqueue({ trapId: "trap-D1-1", spec: "bra213-fast", runId: "run-d1", input: { n: 1 }, targetSession: "L-A", priority: 3 });
      const e2 = await enqueue({ trapId: "trap-D1-2", spec: "bra213-fast", runId: "run-d1", input: { n: 2 }, targetSession: "L-A", priority: 3 });
      check(e1.status === 200 && e2.status === 200, "D1 sequence: both jobs enqueue");
      const rc = await waitExit(proc, 30_000);
      eq(rc, 0, "D1 sequence: the loop exits 0 after its 2 jobs", `exit was ${rc}`);
      const j1 = await jobById(e1.body.jobId);
      const j2 = await jobById(e2.body.jobId);
      eq(j1?.status, "completed", "D1 sequence: job 1 completed");
      eq(j2?.status, "completed", "D1 sequence: job 2 completed");
      eq(j1?.workerId, "W-D1", "D1 sequence: job 1 ran on W-D1");
      eq(j2?.workerId, "W-D1", "D1 sequence: job 2 ran on the SAME worker W-D1 (no re-spawn)");
      check(out.join("").includes("done 2 job(s)"), "D1 sequence: the loop logged done 2 job(s)");
      const reg = await listWorkers("L-A");
      const wD1 = (reg.body?.workers as any[] | undefined)?.find((w) => w.workerId === "W-D1");
      eq(wD1?.ownerSession, "L-A", "D1 sequence: the registry records W-D1 under owner L-A");
    }

    // D-K the kill test: spawn a worker, give it a job, kill the
    // worker mid-job, confirm the job re-queues after lease expiry
    // and completes on another worker.
    // Named generous bound for every D-K wait (BACKLOG 12714): the
    // second worker must not exit before claiming — it runs with
    // --idle-exit-ms 0 (no --max-jobs cap it could spend on another
    // queued job) and the test polls for completion under this
    // bound instead of exit-then-assert, which raced under load.
    const DK_COMPLETION_DEADLINE_MS = 120_000;
    {
      const { proc, out } = startLoop(["--worker-id", "W-K", "--owner-session", "L-A", "--idle-exit-ms", "0"]);
      loopOutArrays.push(out);
      const e = await enqueue({ trapId: "trap-K", spec: "bra213-slow", runId: "run-k", input: { sleepMs: 8000 }, targetSession: "L-A", priority: 3, leaseMs: 1000 });
      check(e.status === 200, "D-K kill: job enqueues");
      const jobId = e.body.jobId as string;
      await waitFor(async () => {
        const j = await jobById(jobId);
        return j?.status === "running" && j?.workerId === "W-K" ? j : null;
      }, DK_COMPLETION_DEADLINE_MS, "W-K to claim the job");
      check(true, "D-K kill: W-K claimed the job and is mid-job");
      // SIGKILL the whole process group: the loop AND its child
      // script die together, so no completion can land.
      try {
        process.kill(-(proc.pid as number), "SIGKILL");
      } catch {
        proc.kill("SIGKILL");
      }
      const killed = await waitExit(proc, 5_000);
      check(killed !== null, "D-K kill: the loop process is dead after SIGKILL");
      await waitFor(async () => {
        const j = await jobById(jobId);
        return j?.status === "queued" ? j : null;
      }, DK_COMPLETION_DEADLINE_MS, "the job to re-queue after lease expiry");
      check(true, "D-K kill: the job re-queued after lease expiry");
      const { proc: proc2, out: out2 } = startLoop(["--worker-id", "W-K2", "--owner-session", "L-A", "--idle-exit-ms", "0"]);
      loopOutArrays.push(out2);
      const j = await waitFor(async () => {
        const jj = await jobById(jobId);
        return jj?.status === "completed" ? jj : null;
      }, DK_COMPLETION_DEADLINE_MS, "the job to complete on W-K2");
      eq(j?.status, "completed", "D-K kill: the job completed on another worker");
      eq(j?.workerId, "W-K2", "D-K kill: the completing worker is W-K2, not the killed W-K");
      await closeWorker("W-K2");
      const rc2 = await waitExit(proc2, 60_000);
      eq(rc2, 0, "D-K kill: the second worker exits 0 after close", `exit was ${rc2}`);
      // Hostile: a forced 1ms bound expires and the error names it.
      let hostileMsg = "";
      try {
        await waitFor(async () => {
          await sleep(5);
          return null;
        }, 1, "hostile never-true condition");
      } catch (err) {
        hostileMsg = String(err);
      }
      check(hostileMsg.includes("timed out after 1ms"), "D-K hostile: forced 1ms bound expiry throws naming the bound", hostileMsg);
      // Cross-shift: the shipped bound is finite and generous, and
      // completion landed after re-queue under it (asserted above).
      check(
        Number.isFinite(DK_COMPLETION_DEADLINE_MS) && DK_COMPLETION_DEADLINE_MS >= 120_000,
        `D-K cross-shift: completion bound is finite and >=120s (${DK_COMPLETION_DEADLINE_MS}ms)`,
      );
    }

    // D2 idle timeout ends the worker at the override (and not
    // before).
    {
      const t0 = Date.now();
      const { proc, out } = startLoop(["--worker-id", "W-D2", "--owner-session", "L-A", "--idle-exit-ms", "800"]);
      loopOutArrays.push(out);
      const rc = await waitExit(proc, 10_000);
      const elapsed = Date.now() - t0;
      eq(rc, 0, "D2 idle: the loop exits 0 on idle timeout", `exit was ${rc}`);
      check(elapsed >= 700, `D2 idle: the exit took ${elapsed}ms — not before the 800ms override`);
      check(elapsed < 10_000, `D2 idle: the exit took ${elapsed}ms — promptly after the override`);
      check(out.join("").includes("idle 800ms"), "D2 idle: the loop logged the idle exit");
    }

    // D3 lead close ends the worker cleanly after its in-flight
    // job — and ends an idle-parked worker promptly.
    {
      const { proc, out } = startLoop(["--worker-id", "W-D3", "--owner-session", "L-A", "--idle-exit-ms", "0"]);
      loopOutArrays.push(out);
      const e = await enqueue({ trapId: "trap-D3", spec: "bra213-slow", runId: "run-d3", input: { sleepMs: 2500 }, targetSession: "L-A", priority: 3, leaseMs: 3000 });
      check(e.status === 200, "D3 close: job enqueues");
      const jobId = e.body.jobId as string;
      await waitFor(async () => {
        const j = await jobById(jobId);
        return j?.status === "running" && j?.workerId === "W-D3" ? j : null;
      }, 10_000, "W-D3 to claim the job");
      const closed = await closeWorker("W-D3");
      eq(closed.status, 200, "D3 close: close answers 200", JSON.stringify(closed.body)?.slice(0, 200));
      eq(closed.body?.wasRunning, true, "D3 close: the worker was running a job when closed");
      eq(closed.body?.runningJobId, jobId, "D3 close: the running job is named");
      await sleep(500);
      check(proc.exitCode === null || proc.exitCode === undefined, "D3 close: the worker is STILL ALIVE 500ms after close (finishing its job)");
      const rc = await waitExit(proc, 10_000);
      eq(rc, 0, "D3 close: the worker exits 0 after its job", `exit was ${rc}`);
      const j = await jobById(jobId);
      eq(j?.status, "completed", "D3 close: the in-flight job completed (not abandoned)");
      eq(j?.workerId, "W-D3", "D3 close: the job completed on W-D3");
      check(out.join("").includes("closed by lead"), "D3 close: the loop logged the close");
      const reg = await listWorkers("L-A");
      const wD3 = (reg.body?.workers as any[] | undefined)?.find((w) => w.workerId === "W-D3");
      eq(wD3?.status, "closed", "D3 close: the registry shows the worker closed");
      // A closed worker never claims another job.
      const e2 = await enqueue({ trapId: "trap-D3b", spec: "bra213-fast", runId: "run-d3", input: { n: 9 }, targetSession: "L-A", priority: 3 });
      check(e2.status === 200, "D3 close: a second job enqueues");
      const g = await getJob("W-D3", "L-A", 0);
      eq(g.body?.job, null, "D3 close: get-job for the closed worker returns no job");
      eq(g.body?.closed, true, "D3 close: get-job says closed");
      const j2 = await jobById(e2.body.jobId);
      eq(j2?.status, "queued", "D3 close: the second job stays queued (the closed worker did not take it)");
      // Idle-parked close: a worker parked in a 60s long-poll
      // learns promptly via the hub wake.
      const t0 = Date.now();
      const parked = startLoop(["--worker-id", "W-D3b", "--owner-session", "L-A", "--idle-exit-ms", "0"]);
      loopOutArrays.push(parked.out);
      await sleep(1500);
      const c2 = await closeWorker("W-D3b");
      eq(c2.status, 200, "D3 close: closing the parked worker answers 200");
      const rc2 = await waitExit(parked.proc, 5_000);
      const elapsed = Date.now() - t0;
      eq(rc2, 0, "D3 close: the parked worker exits 0", `exit was ${rc2}`);
      check(elapsed < 5_000, `D3 close: the parked worker exited in ${elapsed}ms — promptly, not after its 60s poll`);
    }

    // D4 the registry lists the lead's workers and the PM sees all
    // (live, after the loop cases — by entry, not by count: the
    // registry accumulated through §D).
    {
      const regA = await listWorkers("L-A");
      const idsA = ((regA.body?.workers as any[] | undefined) ?? []).map((w) => w.workerId);
      for (const id of ["W-L1", "W-L2", "W-D1", "W-K", "W-K2", "W-D2", "W-D3", "W-D3b"]) {
        check(idsA.includes(id), `D4 registry: the L-A listing includes ${id}`);
      }
      check(!idsA.includes("W-B1"), "D4 registry: the L-A listing excludes the L-B worker");
      const regAll = await listWorkers();
      const idsAll = ((regAll.body?.workers as any[] | undefined) ?? []).map((w) => w.workerId);
      check(idsAll.includes("W-B1"), "D4 registry: the PM's listing includes the L-B worker");
      const wK = (regAll.body?.workers as any[] | undefined)?.find((w) => w.workerId === "W-K");
      eq(wK?.ownerSession, "L-A", "D4 registry: the killed worker's entry still names its owner");
      check(typeof wK?.spawnedAt === "number", "D4 registry: entries carry spawnedAt");
      check(typeof wK?.lastSeenAt === "number", "D4 registry: entries carry lastSeenAt");
      const wD3 = (regAll.body?.workers as any[] | undefined)?.find((w) => w.workerId === "W-D3");
      eq(wD3?.status, "closed", "D4 registry: the closed worker shows closed");
      const wB1 = (regAll.body?.workers as any[] | undefined)?.find((w) => w.workerId === "W-B1");
      eq(wB1?.status, "closed", "D4 registry: the workflow-closed worker shows closed");
    }

    // D5 no memory file is written and no chat session is created
    // by any §D run — assert the absence, do not just not do it.
    {
      const found: string[] = [];
      const walk = (d: string): void => {
        for (const name of fs.readdirSync(d)) {
          const p = path.join(d, name);
          const st = fs.statSync(p);
          if (st.isDirectory()) {
            if (name === "node_modules") continue;
            walk(p);
          } else if (/memory|chat/i.test(name)) {
            found.push(p);
          }
        }
      };
      walk(WORKDIR);
      eq(found.length, 0, "D5 no-memory: no memory/chat file exists under the test workdir", found.slice(0, 5).join(", "));
      const reg = await listWorkers();
      const badKeys = ((reg.body?.workers as any[] | undefined) ?? []).flatMap((w) =>
        Object.keys(w).filter((k) => !["workerId", "ownerSession", "spawnedAt", "lastSeenAt", "status", "runningJobId"].includes(k)),
      );
      eq(badKeys.length, 0, "D5 no-memory: registry entries carry no chat/session identity fields", badKeys.slice(0, 5).join(", "));
      const loopText = loopOutArrays.flat().join("");
      check(!/chat/i.test(loopText), "D5 no-memory: no loop output mentions a chat session");
    }

    // D6 stdout cap: the §D responses/summaries stay well under
    // ~60KB (the exec-trap stdout cap — Quality probe: 59,561 B passes,
    // 64,111 B crashes).
    {
      check(w1OutFile !== "", "D6 cap: W1 wrote its response file");
      if (w1OutFile && fs.existsSync(w1OutFile)) {
        const size = fs.statSync(w1OutFile).size;
        check(size < 60_000, `D6 cap: the W1 register response is ${size} bytes (< 60,000)`);
        check(size < 10_000, `D6 cap: the W1 register response is ${size} bytes (< 10,000 — one line would do)`);
      } else {
        fail("D6 cap: the W1 register response file is missing");
      }
      const listOut = path.join(WORKDIR, "w2b", "lifecycle-response.json");
      if (fs.existsSync(listOut)) {
        const size = fs.statSync(listOut).size;
        check(size < 60_000, `D6 cap: the W2 list response is ${size} bytes (< 60,000)`);
      } else {
        fail("D6 cap: the W2 list response file is missing");
      }
      const all = await listWorkers();
      const size = JSON.stringify(all.body).length;
      check(size < 60_000, `D6 cap: the /workers listing is ${size} bytes (< 60,000)`);
    }
  } finally {
    await stopServer();
  }
}

// ------------------------------------------------------------------ main
async function main(): Promise<void> {
  sectionA();
  sectionB();
  sectionC();
  await sectionD();
  console.log(`bra213: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => {
  console.error(`bra213: fatal: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
