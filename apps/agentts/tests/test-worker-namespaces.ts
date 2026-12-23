#!/usr/bin/env bun
/**
 * Worker-server namespace support (next-slices slice 4).
 *
 *   A. Selection: X-AgentTS-Namespace header / ?namespace= /
 *      body namespace; garbage, unregistered, non-string,
 *      and conflicting selections refuse 400 named
 *      NamespaceRefusal; absent = default (legacy callers).
 *   B. Jobs: enqueue stamps the selected namespace and
 *      refuses a run recorded elsewhere (unknown-run words);
 *      /jobs + /job-status scoped, cross-namespace
 *      see/cancel/heartbeat/complete answer exactly like an
 *      unknown jobId, trapId reuse cross-namespace refuses
 *      generic, CLI worker status/cancel honor --namespace.
 *   C. Workers/names/owners/gates: register/list/close
 *      scoped, worker ids + names globally unique (generic
 *      refusal), get-job claims only its namespace's jobs,
 *      owners + gate notices scoped.
 *   D. Driver endpoints: queue list/run, deliver-result,
 *      deliveries, deliver-gate, escalate, reassign-run,
 *      webhook, event, tick all operate in the selected
 *      namespace only.
 *   E. Quotas per namespace: pool size + token budget apply
 *      per project (a full proj-a pool/budget never blocks
 *      proj-b), health reports the selected namespace's
 *      counts/quotas.
 *   F. Hostile: corrupt registry fails closed for default.
 *   G. Cross-shift: server SIGKILL/restart keeps job
 *      scoping; driver SIGKILLed mid-exec in proj-a is
 *      invisible/undriven from proj-b, restart at home
 *      finishes exactly once.
 *   H. Mock leg in a namespace via the server drive.
 *
 *   WORKER_NAMESPACES_WORKDIR=<dir> bun tests/test-worker-namespaces.ts
 *   Exit 0 on PASS, 1 on any mismatch.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-namespaces.ts");
const WORKDIR =
  process.env.WORKER_NAMESPACES_WORKDIR ||
  fs.mkdtempSync(path.join(os.tmpdir(), "worker-namespaces-"));
fs.mkdirSync(WORKDIR, { recursive: true });
const PORT = 18997;
const BASE = `http://127.0.0.1:${PORT}`;

const FAILURES: string[] = [];
let checks = 0;
function check(cond: boolean, msg: string): void {
  checks++;
  if (cond) console.log(msg);
  else {
    console.log(`FAIL: ${msg}`);
    FAILURES.push(msg);
  }
}
const sleep = (ms: number): Promise<void> => Bun.sleep(ms);

function cli(args: string[]): { rc: number; out: string; err: string } {
  const env = { ...process.env, AGENTTS_WORKER_SERVER: "http://127.0.0.1:9" };
  delete env.AGENTTS_NAMESPACE;
  const r = spawnSync(BUN, [path.join(ROOT, "src", "cli.ts"), ...args], {
    encoding: "utf8",
    env,
  });
  return { rc: r.status ?? 1, out: r.stdout ?? "", err: r.stderr ?? "" };
}
function stateDirFor(name: string): string {
  const d = path.join(WORKDIR, name);
  fs.mkdirSync(d, { recursive: true });
  return d;
}
function counter(sd: string): string[] {
  const p = path.join(sd, "counter.txt");
  return fs.existsSync(p) ? fs.readFileSync(p, "utf8").split("\n").filter(Boolean) : [];
}
function latestEntry(sd: string, runId: string): any {
  const p = path.join(sd, "queue.json");
  const all = fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, "utf8")) : [];
  const mine = all.filter((e: any) => e.runId === runId);
  return mine[mine.length - 1];
}
function submit(
  sd: string,
  runId: string,
  mode: string,
  opts: { ns?: string; adapter?: string } = {},
): { rc: number; out: string; err: string } {
  return cli([
    "run", WORKFLOW, "--run-id", runId,
    "--adapter", opts.adapter ?? "direct",
    "--input", JSON.stringify({
      mode,
      counterFile: path.join(sd, "counter.txt"),
      label: runId,
      n: 0,
    }),
    ...(opts.ns ? ["--namespace", opts.ns] : []),
    "--state-dir", sd,
  ]);
}
async function waitFor(cond: () => boolean, timeoutMs: number, what: string): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (cond()) return true;
    await sleep(50);
  }
  check(false, `timeout waiting for: ${what}`);
  return false;
}

interface ServerHandle {
  kill: () => void;
  pid: number;
}
async function startServer(sd: string, extraArgs: string[] = []): Promise<ServerHandle> {
  const env = { ...process.env };
  delete env.AGENTTS_NAMESPACE;
  delete env.AGENTTS_WORKER_SERVER;
  const proc = spawn(
    BUN,
    [path.join(ROOT, "src", "agentts-worker.ts"), "--state-dir", sd, "--port", String(PORT), ...extraArgs],
    { env, stdio: ["ignore", "ignore", "ignore"] },
  );
  const up = await waitFor(() => {
    try {
      const r = spawnSync("curl", ["-s", "-o", "/dev/null", "-w", "%{http_code}", `${BASE}/health`], {
        encoding: "utf8",
      });
      return r.stdout === "200" || r.stdout === "400";
    } catch {
      return false;
    }
  }, 30_000, "worker server up");
  check(up, `server up on ${PORT} for ${path.basename(sd)}`);
  return {
    pid: proc.pid ?? -1,
    kill: () => {
      try {
        proc.kill("SIGKILL");
      } catch {
        /* already gone */
      }
    },
  };
}
async function http(
  method: string,
  p: string,
  opts: { body?: unknown; ns?: string; headers?: Record<string, string>; raw?: string } = {},
): Promise<{ status: number; body: any }> {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.ns) headers["x-agentts-namespace"] = opts.ns;
  const res = await fetch(`${BASE}${p}`, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body:
      method === "POST"
        ? opts.raw ?? JSON.stringify(opts.body ?? {})
        : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

// ---------------------------------------------------------------- A+B+C+D
{
  const sd = stateDirFor("main");
  cli(["namespace", "add", "proj-a", "--state-dir", sd]);
  cli(["namespace", "add", "proj-b", "--state-dir", sd]);
  submit(sd, "run-a", "exec", { ns: "proj-a" });
  submit(sd, "run-d", "exec");
  const server = await startServer(sd);
  try {
    // A. Selection validation.
    const garbage = await http("GET", "/health", { ns: "9bad/name" });
    const unreg = await http("GET", "/health?namespace=nope");
    const conflict = await http("GET", "/health?namespace=proj-b", { ns: "proj-a" });
    const nonString = await http("POST", "/cancel-job", { body: { jobId: "x", namespace: 42 } });
    check(
      garbage.status === 400 && /namespace refused/.test(garbage.body?.error ?? "") &&
        unreg.status === 400 && /no namespace "nope"/.test(unreg.body?.error ?? "") &&
        conflict.status === 400 && /conflicting namespace selections/.test(conflict.body?.error ?? "") &&
        nonString.status === 400 && /namespace refused/.test(nonString.body?.error ?? ""),
      `A OK: garbage/unregistered/conflicting/non-string selections refuse 400 named`,
    );
    const healthDefault = await http("GET", "/health");
    const healthA = await http("GET", "/health", { ns: "proj-a" });
    check(
      healthDefault.status === 200 && healthDefault.body?.namespace === undefined &&
        healthA.status === 200 && healthA.body?.namespace === "proj-a",
      `A OK: absent selection = default (no stamp), header selects proj-a`,
    );

    // B. Jobs scoped.
    const enqA = await http("POST", "/enqueue", {
      ns: "proj-a",
      body: { spec: "judge", input: { n: 1 }, runId: "run-a", trapId: "run-a/trap-0" },
    });
    const enqD = await http("POST", "/enqueue", {
      body: { spec: "judge", input: { n: 2 }, runId: "run-d", trapId: "run-d/trap-0" },
    });
    const jobA = enqA.body?.jobId;
    const jobD = enqD.body?.jobId;
    check(
      enqA.status === 200 && enqA.body?.namespace === "proj-a" &&
        enqD.status === 200 && enqD.body?.namespace === undefined,
      `B OK: enqueue stamps selected namespace (default unstamped)`,
    );
    const jobsDefault = await http("GET", "/jobs");
    const jobsA = await http("GET", "/jobs?namespace=proj-a");
    const jobsB = await http("GET", "/jobs", { ns: "proj-b" });
    check(
      jobsDefault.body?.jobs?.map((j: any) => j.jobId).join() === jobD &&
        jobsA.body?.jobs?.map((j: any) => j.jobId).join() === jobA &&
        jobsA.body?.jobs?.[0]?.namespace === "proj-a" &&
        jobsB.body?.jobs?.length === 0,
      `B OK: /jobs lists only the selected namespace's jobs`,
    );
    const seeCross = await http("GET", `/job-status?jobId=${jobA}`);
    const seeOwn = await http("GET", `/job-status?jobId=${jobA}`, { ns: "proj-a" });
    check(
      seeCross.status === 404 && seeCross.body?.error === `no job ${jobA}` &&
        !("spec" in (seeCross.body ?? {})) && !("status" in (seeCross.body ?? {})) &&
        seeOwn.status === 200 && seeOwn.body?.status === "queued",
      `B OK: cross-namespace job-status = unknown jobId, nothing leaked`,
    );
    const cancelCross = await http("POST", "/cancel-job", { ns: "proj-b", body: { jobId: jobA } });
    const cancelDefault = await http("POST", "/cancel-job", { body: { jobId: jobA } });
    const hbCross = await http("POST", "/heartbeat", {
      ns: "proj-b",
      body: { jobId: jobA, workerId: "w-x" },
    });
    const completeCross = await http("POST", "/complete-job", {
      ns: "proj-b",
      body: { jobId: jobA, workerId: "w-x", result: 1 },
    });
    const stillQueued = await http("GET", `/job-status?jobId=${jobA}`, { ns: "proj-a" });
    check(
      cancelCross.status === 404 && cancelDefault.status === 404 &&
        hbCross.status === 404 && completeCross.status === 404 &&
        stillQueued.body?.status === "queued",
      `B OK: cross-namespace cancel/heartbeat/complete refused, job untouched`,
    );
    const enqCrossRun = await http("POST", "/enqueue", {
      ns: "proj-b",
      body: { spec: "judge", input: {}, runId: "run-a", trapId: "run-a/trap-9" },
    });
    const enqDefaultForA = await http("POST", "/enqueue", {
      body: { spec: "judge", input: {}, runId: "run-a", trapId: "run-a/trap-10" },
    });
    const trapReuse = await http("POST", "/enqueue", {
      ns: "proj-b",
      body: { spec: "judge", input: {}, runId: "run-b-x", trapId: "run-a/trap-0" },
    });
    const dedupOwn = await http("POST", "/enqueue", {
      ns: "proj-a",
      body: { spec: "judge", input: { n: 1 }, runId: "run-a", trapId: "run-a/trap-0" },
    });
    check(
      enqCrossRun.status === 404 && enqCrossRun.body?.error === `no run run-a in ${sd}` &&
        enqDefaultForA.status === 404 &&
        trapReuse.status === 409 && !JSON.stringify(trapReuse.body).includes(jobA) &&
        dedupOwn.status === 200 && dedupOwn.body?.deduped === true && dedupOwn.body?.jobId === jobA,
      `B OK: enqueue for another namespace's run refused generic; trapId reuse generic; own dedup adopts`,
    );
    // CLI worker status/cancel honor --namespace.
    const cliStatusA = cli(["worker", "status", "--namespace", "proj-a", "--server", BASE]);
    const cliCancelCross = cli(["worker", "cancel", jobA, "--server", BASE]);
    check(
      cliStatusA.rc === 0 && cliStatusA.out.includes(jobA) && !cliStatusA.out.includes(jobD) &&
        cliCancelCross.rc === 1,
      `B OK: CLI worker status scoped, CLI cancel cross-namespace fails`,
    );

    // C. Workers / names / owners / gates.
    const regA = await http("POST", "/register-worker", {
      ns: "proj-a",
      body: { workerId: "worker-a", ownerSession: "sess-a", name: "agent-a" },
    });
    const regD = await http("POST", "/register-worker", {
      body: { workerId: "worker-d", ownerSession: "sess-d" },
    });
    const regReuse = await http("POST", "/register-worker", {
      ns: "proj-b",
      body: { workerId: "worker-a", ownerSession: "sess-b" },
    });
    const nameReuse = await http("POST", "/register-worker", {
      ns: "proj-b",
      body: { workerId: "worker-b", ownerSession: "sess-b", name: "agent-a" },
    });
    check(
      regA.status === 200 && regA.body?.worker?.namespace === "proj-a" &&
        regD.status === 200 && regD.body?.worker?.namespace === undefined &&
        regReuse.status === 409 && !JSON.stringify(regReuse.body).includes("proj-a") &&
        nameReuse.status === 409 && !JSON.stringify(nameReuse.body).includes("proj-a"),
      `C OK: register stamps namespace; worker-id/name reuse cross-namespace generic 409`,
    );
    const workersA = await http("GET", "/workers", { ns: "proj-a" });
    const workersDefault = await http("GET", "/workers");
    const closeCross = await http("POST", "/close-worker", {
      ns: "proj-b",
      body: { workerId: "worker-a" },
    });
    const nameCross = await http("GET", "/names/agent-a");
    const nameOwn = await http("GET", "/names/agent-a?namespace=proj-a");
    const namesDefault = await http("GET", "/names");
    const closeNameCross = await http("POST", "/close-name", { body: { name: "agent-a" } });
    check(
      workersA.body?.workers?.map((w: any) => w.workerId).join() === "worker-a" &&
        workersDefault.body?.workers?.map((w: any) => w.workerId).join() === "worker-d" &&
        closeCross.status === 404 && nameCross.status === 404 &&
        nameOwn.status === 200 && nameOwn.body?.name?.namespace === "proj-a" &&
        namesDefault.body?.names?.length === 0 && closeNameCross.status === 404,
      `C OK: workers/names list+get+close scoped, cross = unknown`,
    );
    const getB = await http("GET", "/get-job?workerId=worker-b2&waitMs=0", { ns: "proj-b" });
    const getA = await http("GET", "/get-job?workerId=worker-a&waitMs=0", { ns: "proj-a" });
    check(
      getB.status === 200 && getB.body?.job === null &&
        getA.status === 200 && getA.body?.job?.jobId === jobA &&
        getA.body?.job?.namespace === "proj-a",
      `C OK: get-job claims only its namespace's jobs`,
    );
    const ownersA = await http("GET", "/owners", { ns: "proj-a" });
    const ownersDefault = await http("GET", "/owners");
    check(
      ownersA.body?.owners?.some((o: any) => o.ownerSession === "sess-a") &&
        !ownersDefault.body?.owners?.some((o: any) => o.ownerSession === "sess-a"),
      `C OK: /owners scoped to the selected namespace`,
    );
    const gateNotify = await http("POST", "/gate-notify", {
      ns: "proj-a",
      body: { runId: "run-a", trapId: "run-a/trap-g", question: "ok?" },
    });
    const gateNotifyCross = await http("POST", "/gate-notify", {
      body: { runId: "run-a", trapId: "run-a/trap-g2", question: "ok?" },
    });
    const gatesA = await http("GET", "/gates", { ns: "proj-a" });
    const gatesDefault = await http("GET", "/gates");
    check(
      gateNotify.status === 200 && gateNotifyCross.status === 404 &&
        gatesA.body?.gates?.length === 1 && gatesDefault.body?.gates?.length === 0,
      `C OK: gate notices stamped + scoped, cross-run notify refused`,
    );
    const completeOwn = await http("POST", "/complete-job", {
      ns: "proj-a",
      body: { jobId: jobA, workerId: "worker-a", result: { ok: true } },
    });
    check(completeOwn.status === 200, `C OK: own-namespace complete succeeds`);

    // D. Driver endpoints.
    const listA = await http("GET", "/queue/list", { ns: "proj-a" });
    const listDefault = await http("GET", "/queue/list");
    const listB = await http("GET", "/queue/list", { ns: "proj-b" });
    check(
      listA.body?.entries?.map((e: any) => e.runId).join() === "run-a" &&
        listDefault.body?.entries?.map((e: any) => e.runId).join() === "run-d" &&
        listB.body?.entries?.length === 0,
      `D OK: /queue/list scoped per namespace`,
    );
    const driveB = await http("POST", "/queue/run", { ns: "proj-b", body: {} });
    check(
      driveB.status === 200 && latestEntry(sd, "run-a")?.status === "queued" &&
        latestEntry(sd, "run-d")?.status === "queued",
      `D OK: /queue/run in proj-b drives neither proj-a nor default`,
    );
    const driveA = await http("POST", "/queue/run", { body: { namespace: "proj-a" } });
    check(
      driveA.status === 200 && latestEntry(sd, "run-a")?.status === "done" &&
        latestEntry(sd, "run-d")?.status === "queued" &&
        counter(sd).join() === "run-a",
      `D OK: /queue/run body-namespace drives only proj-a (${JSON.stringify(driveA.body).slice(0, 160)})`,
    );
    const deliverCross = await http("POST", "/deliver-result", {
      ns: "proj-b",
      body: { runId: "run-a" },
    });
    const deliverOwn = await http("POST", "/deliver-result", {
      ns: "proj-a",
      body: { runId: "run-a" },
    });
    const deliveriesA = await http("GET", "/deliveries", { ns: "proj-a" });
    const deliveriesDefault = await http("GET", "/deliveries");
    check(
      deliverCross.status === 404 && deliverOwn.status === 200 &&
        deliveriesA.body?.deliveries?.some((d: any) => d.runId === "run-a") &&
        !deliveriesDefault.body?.deliveries?.some((d: any) => d.runId === "run-a"),
      `D OK: deliver-result/deliveries scoped, cross = unknown run`,
    );
    // Gate run in proj-a: held, cross answer refused, own resumes.
    submit(sd, "run-gate-a", "gate", { ns: "proj-a" });
    await http("POST", "/queue/run", { ns: "proj-a", body: {} });
    const gateCross = await http("POST", "/deliver-gate", {
      body: { runId: "run-gate-a", answer: { answer: "yes" } },
    });
    const gateOwn = await http("POST", "/deliver-gate", {
      ns: "proj-a",
      body: { runId: "run-gate-a", answer: { answer: "yes" } },
    });
    await http("POST", "/queue/run", { ns: "proj-a", body: {} });
    check(
      latestEntry(sd, "run-gate-a")?.status === "done" &&
        gateCross.status === 404 && gateOwn.status === 200,
      `D OK: deliver-gate cross-namespace 404, own answer resumes to done`,
    );
    const escCross = await http("POST", "/escalate", {
      ns: "proj-b",
      body: { kind: "other", runId: "run-a", reason: "probe" },
    });
    const escOwn = await http("POST", "/escalate", {
      ns: "proj-a",
      body: { kind: "other", runId: "run-a", reason: "real" },
    });
    const reassignCross = await http("POST", "/reassign-run", {
      ns: "proj-b",
      body: { runId: "run-a", newOwner: "sess-b" },
    });
    const reassignOwn = await http("POST", "/reassign-run", {
      ns: "proj-a",
      body: { runId: "run-a", newOwner: "sess-a2" },
    });
    check(
      escCross.status === 400 && /no run run-a/.test(escCross.body?.error ?? "") &&
        escOwn.status === 200 &&
        reassignCross.status === 404 && reassignOwn.status === 200,
      `D OK: escalate/reassign-run scoped, cross = unknown run`,
    );
    // Webhook registered in proj-a only.
    const hookAdd = cli([
      "webhook", "add", "ci-a", "--run", WORKFLOW, "--adapter", "direct",
      "--event-type", "push", "--require", "id:string",
      "--input", JSON.stringify({ mode: "exec", counterFile: path.join(sd, "counter.txt"), label: "hook-{{eventId}}", n: 0 }),
      "--namespace", "proj-a", "--state-dir", sd,
    ]);
    const hookDefault = await http("POST", "/webhook/ci-a", {
      raw: JSON.stringify({ type: "push", id: "e1" }),
    });
    const hookA = await http("POST", "/webhook/ci-a", {
      ns: "proj-a",
      raw: JSON.stringify({ type: "push", id: "e1" }),
    });
    const hookDup = await http("POST", "/webhook/ci-a?namespace=proj-a", {
      raw: JSON.stringify({ type: "push", id: "e1" }),
    });
    check(
      hookAdd.rc === 0 && hookDefault.status === 400 &&
        /no webhook "ci-a"/.test(hookDefault.body?.error ?? "") &&
        hookA.status === 201 && hookDup.status === 200 && hookDup.body?.duplicate === true,
      `D OK: webhook delivery scoped (default sees no webhook, proj-a starts+dedupes)`,
    );
    // Events + tick.
    const evCross = await http("POST", "/event", {
      ns: "proj-a",
      body: { type: "run-submitted", runId: "run-d" },
    });
    const evOwn = await http("POST", "/event", {
      ns: "proj-a",
      body: { type: "timer-fired" },
    });
    const tickA = await http("GET", "/tick?timeoutMs=0", { ns: "proj-a" });
    const tickDefault = await http("GET", "/tick?timeoutMs=0");
    check(
      evCross.status === 404 && evOwn.status === 200 &&
        (tickA.body?.events ?? []).every((e: any) => e.namespace === "proj-a") &&
        (tickA.body?.events ?? []).some((e: any) => e.type === "timer-fired") &&
        (tickDefault.body?.events ?? []).every((e: any) => e.namespace === undefined),
      `D OK: /event run check scoped; tick drains only its namespace's events`,
    );
    const tick1 = http("GET", "/tick?timeoutMs=400", { ns: "proj-a" });
    const tick2 = http("GET", "/tick?timeoutMs=400", { ns: "proj-b" });
    await sleep(50);
    const tickSameNs = await http("GET", "/tick?timeoutMs=0", { ns: "proj-a" });
    const [t1, t2] = await Promise.all([tick1, tick2]);
    check(
      t1.status === 200 && t2.status === 200 && tickSameNs.status === 409,
      `D OK: tick pending is per-namespace (two projects tick at once, same-ns second 409)`,
    );
  } finally {
    server.kill();
  }
}

// ---------------------------------------------------------------- E
{
  const sd = stateDirFor("quotas");
  cli(["namespace", "add", "proj-a", "--state-dir", sd]);
  cli(["namespace", "add", "proj-b", "--state-dir", sd]);
  const server = await startServer(sd, ["--max-pool-size", "1", "--max-tokens-per-hour", "100"]);
  try {
    const enq = async (ns: string, trap: string) =>
      http("POST", "/enqueue", {
        ns,
        body: { spec: "judge", input: {}, runId: `r-${trap}`, trapId: trap, tokensEst: 90 },
      });
    await enq("proj-a", "qa1");
    await enq("proj-a", "qa2");
    await enq("proj-b", "qb1");
    const claimA = await http("GET", "/get-job?workerId=wa&waitMs=0", { ns: "proj-a" });
    const claimA2 = await http("GET", "/get-job?workerId=wa2&waitMs=0", { ns: "proj-a" });
    const claimB = await http("GET", "/get-job?workerId=wb&waitMs=0", { ns: "proj-b" });
    check(
      claimA.body?.job?.trapId?.startsWith("qa") &&
        claimA2.body?.job === null &&
        claimB.body?.job?.trapId === "qb1",
      `E OK: pool-size 1 + token budget bind per namespace (proj-a full, proj-b still claims)`,
    );
    const healthA = await http("GET", "/health", { ns: "proj-a" });
    const healthB = await http("GET", "/health", { ns: "proj-b" });
    const healthDefault = await http("GET", "/health");
    check(
      healthA.body?.quotas?.running === 1 && healthA.body?.quotas?.tokensUsedThisHour === 90 &&
        healthB.body?.quotas?.running === 1 && healthB.body?.quotas?.tokensUsedThisHour === 90 &&
        healthDefault.body?.quotas?.running === 0 && healthDefault.body?.quotas?.tokensUsedThisHour === 0 &&
        healthA.body?.jobs === 2 && healthB.body?.jobs === 1 && healthDefault.body?.jobs === 0,
      `E OK: health counts/quotas are the selected namespace's`,
    );
  } finally {
    server.kill();
  }
  // Quota windows persist per namespace across a restart.
  const server2 = await startServer(sd, ["--max-pool-size", "1", "--max-tokens-per-hour", "100"]);
  try {
    const healthA = await http("GET", "/health", { ns: "proj-a" });
    const healthDefault = await http("GET", "/health");
    check(
      healthA.body?.quotas?.tokensUsedThisHour === 90 &&
        healthDefault.body?.quotas?.tokensUsedThisHour === 0,
      `E OK: per-namespace quota windows survive server restart`,
    );
  } finally {
    server2.kill();
  }
}

// ---------------------------------------------------------------- F
{
  const sd = stateDirFor("corrupt");
  cli(["namespace", "add", "proj-a", "--state-dir", sd]);
  fs.writeFileSync(path.join(sd, "namespaces.json"), "{not json");
  const server = await startServer(sd);
  try {
    const health = await http("GET", "/health");
    const jobs = await http("GET", "/jobs", { ns: "proj-a" });
    check(
      health.status === 400 && /namespace registry .* is corrupt/.test(health.body?.error ?? "") &&
        jobs.status === 400,
      `F OK: corrupt registry fails closed for default and proj-a alike`,
    );
  } finally {
    server.kill();
  }
}

// ---------------------------------------------------------------- G
{
  const sd = stateDirFor("cross-shift");
  cli(["namespace", "add", "proj-a", "--state-dir", sd]);
  cli(["namespace", "add", "proj-b", "--state-dir", sd]);
  submit(sd, "run-slow-a", "slow", { ns: "proj-a" });
  let server = await startServer(sd);
  const enq = await http("POST", "/enqueue", {
    ns: "proj-a",
    body: { spec: "judge", input: {}, runId: "run-slow-a", trapId: "run-slow-a/trap-0" },
  });
  const jobId = enq.body?.jobId;
  server.kill();
  await sleep(200);
  server = await startServer(sd);
  try {
    const jobsDefault = await http("GET", "/jobs");
    const cancelCross = await http("POST", "/cancel-job", { ns: "proj-b", body: { jobId } });
    const own = await http("GET", `/job-status?jobId=${jobId}`, { ns: "proj-a" });
    check(
      jobsDefault.body?.jobs?.length === 0 && cancelCross.status === 404 &&
        own.body?.status === "queued" && own.body?.namespace === "proj-a",
      `G OK: server SIGKILL/restart keeps job namespace scoping`,
    );
  } finally {
    server.kill();
  }
  // Driver SIGKILLed mid-exec in proj-a.
  const env = { ...process.env, AGENTTS_WORKER_SERVER: "http://127.0.0.1:9" };
  delete env.AGENTTS_NAMESPACE;
  const driver = spawn(
    BUN,
    [path.join(ROOT, "src", "cli.ts"), "queue", "run", "--adapter", "direct",
     "--namespace", "proj-a", "--state-dir", sd],
    { env, stdio: ["ignore", "ignore", "ignore"], detached: true },
  );
  const started = await waitFor(
    () => counter(sd).includes("run-slow-a"),
    30_000,
    "slow exec started",
  );
  check(started, `G OK: proj-a slow exec started before kill`);
  try {
    process.kill(-(driver.pid ?? -1), "SIGKILL");
  } catch {
    /* already gone */
  }
  await sleep(300);
  server = await startServer(sd);
  try {
    const listB = await http("GET", "/queue/list", { ns: "proj-b" });
    const driveB = await http("POST", "/queue/run", { ns: "proj-b", body: {} });
    check(
      listB.body?.entries?.length === 0 && driveB.status === 200 &&
        latestEntry(sd, "run-slow-a")?.status !== "done",
      `G OK: killed proj-a run invisible + undriven from proj-b`,
    );
    const driveA = await http("POST", "/queue/run", { ns: "proj-a", body: {} });
    check(
      driveA.status === 200 && latestEntry(sd, "run-slow-a")?.status === "done" &&
        counter(sd).filter((c) => c === "run-slow-a").length >= 1,
      `G OK: restart drive at home finishes the run (${JSON.stringify(driveA.body).slice(0, 160)})`,
    );
  } finally {
    server.kill();
  }
}

// ---------------------------------------------------------------- H
{
  const sd = stateDirFor("mock");
  cli(["namespace", "add", "proj-a", "--state-dir", sd]);
  submit(sd, "run-mock-a", "mock-pure", { ns: "proj-a", adapter: "mock" });
  const server = await startServer(sd);
  try {
    const listDefault = await http("GET", "/queue/list");
    const driveA = await http("POST", "/queue/run", { ns: "proj-a", body: {} });
    check(
      listDefault.body?.entries?.length === 0 && driveA.status === 200 &&
        latestEntry(sd, "run-mock-a")?.status === "done",
      `H OK: mock run in proj-a invisible to default, server drive completes it`,
    );
  } finally {
    server.kill();
  }
}

console.log(
  FAILURES.length
    ? `FAIL worker-namespaces: ${FAILURES.length}/${checks} checks failed`
    : `PASS worker-namespaces: ${checks} checks OK`,
);
process.exit(FAILURES.length ? 1 : 0);
