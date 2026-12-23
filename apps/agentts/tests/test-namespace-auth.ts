#!/usr/bin/env bun
/**
 * Namespace authentication (namespace-auth slice).
 *
 *   A. Registry: add --token-env/--token stores only a
 *      salted hash (list names tokenRequired, never hash
 *      or plaintext), short/unset/both-forms refused named
 *      without echoing the token, set-token on a tokenless
 *      namespace then required, rotation requires the
 *      current token (old dies, new works), remove of a
 *      token namespace requires its token, default cannot
 *      take a token, malformed stored hash fails closed.
 *   B. CLI: submit/drive/result/query/watchdog in a token
 *      namespace require the token (env + flag forms);
 *      missing / wrong / another namespace's token refuse
 *      named with nothing submitted or driven; tokenless
 *      + default namespaces keep working tokenless
 *      (back-compat named).
 *   C. Secret hygiene: neither token appears anywhere in
 *      the state dir (journal/queue/registry/logs grep),
 *      and a trap child env never carries the token.
 *   D. Worker server: every request selecting a token
 *      namespace requires X-AgentTS-Namespace-Token —
 *      missing/wrong/cross-namespace/query-or-body token
 *      refuse 401 named, correct token works (health,
 *      enqueue, jobs, get-job, complete-job, cancel-job,
 *      queue/run drive end to end); CLI worker status
 *      honors the token; tokenless/default untouched.
 *   E. Cross-shift: server SIGKILL/restart keeps auth and
 *      a queued run drives after restart with the token
 *      exactly once; driver SIGKILLed mid-exec in a token
 *      namespace cannot be driven tokenless after restart
 *      and finishes with the token.
 *   F. Mock leg in a token namespace.
 *
 *   NAMESPACE_AUTH_WORKDIR=<dir> bun tests/test-namespace-auth.ts
 *   Exit 0 on PASS, 1 on any mismatch.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-namespace-auth.ts");
const WORKDIR =
  process.env.NAMESPACE_AUTH_WORKDIR ||
  fs.mkdtempSync(path.join(os.tmpdir(), "namespace-auth-"));
fs.mkdirSync(WORKDIR, { recursive: true });
const PORT = 18992;
const BASE = `http://127.0.0.1:${PORT}`;

// Distinctive token values: the secret-hygiene grep (C)
// searches every state-dir file for these exact strings.
const TOK_A = "alpha-secret-token-0123456789abcdef";
const TOK_B = "bravo-secret-token-fedcba9876543210";
const TOK_A2 = "alpha-rotated-token-0011223344556677";
const TOK_WRONG = "wrong-secret-token-9999888877776666";
const ALL_TOKENS = [TOK_A, TOK_B, TOK_A2, TOK_WRONG];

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

function cli(
  args: string[],
  env: Record<string, string> = {},
): { rc: number; out: string; err: string } {
  const base = { ...process.env, AGENTTS_WORKER_SERVER: "http://127.0.0.1:9" };
  delete base.AGENTTS_NAMESPACE;
  delete base.AGENTTS_NAMESPACE_TOKEN;
  const r = spawnSync(BUN, [path.join(ROOT, "src", "cli.ts"), ...args], {
    encoding: "utf8",
    env: { ...base, ...env },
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
function queueEntries(sd: string): any[] {
  const p = path.join(sd, "queue.json");
  return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, "utf8")) : [];
}
function latestEntry(sd: string, runId: string): any {
  const all = queueEntries(sd).filter((e) => e.runId === runId);
  return all[all.length - 1];
}
function submit(
  sd: string,
  runId: string,
  mode: string,
  opts: { ns?: string; token?: string; label?: string; adapter?: string } = {},
): { rc: number; out: string; err: string } {
  return cli(
    [
      "run", WORKFLOW, "--run-id", runId,
      "--adapter", opts.adapter ?? "direct",
      "--input", JSON.stringify({
        mode,
        counterFile: path.join(sd, "counter.txt"),
        label: opts.label ?? runId,
      }),
      ...(opts.ns ? ["--namespace", opts.ns] : []),
      "--state-dir", sd,
    ],
    opts.token ? { AGENTTS_NAMESPACE_TOKEN: opts.token } : {},
  );
}
function drive(
  sd: string,
  opts: { ns?: string; token?: string; adapter?: string } = {},
): { rc: number; out: string; err: string } {
  return cli(
    ["queue", "run", "--adapter", opts.adapter ?? "direct",
     ...(opts.ns ? ["--namespace", opts.ns] : []), "--state-dir", sd],
    opts.token ? { AGENTTS_NAMESPACE_TOKEN: opts.token } : {},
  );
}
function resultValue(sd: string, runId: string, ns: string, token?: string): any {
  const res = cli(
    ["result", runId, "--namespace", ns, "--state-dir", sd],
    token ? { AGENTTS_NAMESPACE_TOKEN: token } : {},
  );
  try {
    const parsed = JSON.parse(res.out);
    // Result CLI prints the workflow result itself
    // ({value: "..."}); unwrap only an object envelope.
    return parsed.value !== null && typeof parsed.value === "object"
      ? parsed.value
      : parsed;
  } catch {
    return { __raw: res.out, __err: res.err, __rc: res.rc };
  }
}
/** Every file under a state dir, concatenated — the
 * secret-hygiene grep surface (journal, queue, registry,
 * worker-jobs store/logs, blobs, frozen copies). */
function stateDirText(sd: string): string {
  let text = "";
  const walk = (d: string): void => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) {
        try {
          text += fs.readFileSync(p, "utf8") + "\n";
        } catch {
          /* binary blob — a token is text; skip unreadable */
        }
      }
    }
  };
  walk(sd);
  return text;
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

// ---------------------------------------------------------------- A
{
  const sd = stateDirFor("registry");
  const add = cli(["namespace", "add", "proj-a", "--token-env", "TOK_A", "--state-dir", sd],
    { TOK_A });
  const addRec = add.rc === 0 ? JSON.parse(add.out) : {};
  check(add.rc === 0 && addRec.tokenRequired === true && !("tokenHash" in addRec) &&
      !add.out.includes(TOK_A),
    `A OK: add --token-env registers tokenRequired, no hash/plaintext shown`);
  const registry = fs.readFileSync(path.join(sd, "namespaces.json"), "utf8");
  check(/"tokenHash": "sha256:[0-9a-f]{32}:[0-9a-f]{64}"/.test(registry) &&
      !registry.includes(TOK_A),
    `A OK: registry stores salted sha256 hash only`);
  const list = cli(["namespace", "list", "--json", "--state-dir", sd]);
  const listed = list.rc === 0 ? JSON.parse(list.out).namespaces : [];
  check(listed.find((n: any) => n.name === "proj-a")?.tokenRequired === true &&
      listed.find((n: any) => n.name === "default")?.tokenRequired === false &&
      !list.out.includes("tokenHash") && !list.out.includes(TOK_A),
    `A OK: list names tokenRequired, never the hash`);
  const short = cli(["namespace", "add", "proj-short", "--token", "tiny", "--state-dir", sd]);
  const unset = cli(["namespace", "add", "proj-unset", "--token-env", "NOPE_UNSET_VAR", "--state-dir", sd]);
  const both = cli(["namespace", "add", "proj-both", "--token", TOK_B, "--token-env", "TOK_A", "--state-dir", sd],
    { TOK_A });
  check(short.rc === 1 && /token must be 16-512/.test(short.err) && !short.err.includes("tiny") &&
      unset.rc === 1 && /unset or empty/.test(unset.err) &&
      both.rc === 1 && /not both/.test(both.err),
    `A OK: short token / unset token-env / both forms refused named, token never echoed`);
  // set-token on a tokenless namespace, then it is required.
  cli(["namespace", "add", "proj-late", "--state-dir", sd]);
  const beforeSet = cli(["runs", "--namespace", "proj-late", "--state-dir", sd]);
  const set = cli(["namespace", "set-token", "proj-late", "--token-env", "TOK_B", "--state-dir", sd],
    { TOK_B });
  const afterSetNoTok = cli(["runs", "--namespace", "proj-late", "--state-dir", sd]);
  const afterSetTok = cli(["runs", "--namespace", "proj-late", "--state-dir", sd],
    { AGENTTS_NAMESPACE_TOKEN: TOK_B });
  check(beforeSet.rc === 0 && set.rc === 0 && JSON.parse(set.out).tokenRequired === true &&
      afterSetNoTok.rc === 1 && /requires a token/.test(afterSetNoTok.err) &&
      afterSetTok.rc === 0,
    `A OK: set-token on tokenless namespace makes the token required`);
  // Rotation requires the current token; old dies, new works.
  const rotateNoCurrent = cli(
    ["namespace", "set-token", "proj-a", "--token-env", "TOK_A2", "--state-dir", sd],
    { TOK_A2 });
  const rotateWrongCurrent = cli(
    ["namespace", "set-token", "proj-a", "--token-env", "TOK_A2", "--state-dir", sd],
    { TOK_A2, AGENTTS_NAMESPACE_TOKEN: TOK_WRONG });
  const rotate = cli(
    ["namespace", "set-token", "proj-a", "--token-env", "TOK_A2", "--state-dir", sd],
    { TOK_A2, AGENTTS_NAMESPACE_TOKEN: TOK_A });
  const oldWorks = cli(["runs", "--namespace", "proj-a", "--state-dir", sd],
    { AGENTTS_NAMESPACE_TOKEN: TOK_A });
  const newWorks = cli(["runs", "--namespace", "proj-a", "--state-dir", sd],
    { AGENTTS_NAMESPACE_TOKEN: TOK_A2 });
  check(rotateNoCurrent.rc === 1 && /requires the current token/.test(rotateNoCurrent.err) &&
      rotateWrongCurrent.rc === 1 && rotate.rc === 0 &&
      oldWorks.rc === 1 && /wrong token/.test(oldWorks.err) && newWorks.rc === 0,
    `A OK: rotation requires current token; old token dies, new works`);
  // Remove requires the token; default cannot take one.
  const removeNoTok = cli(["namespace", "remove", "proj-late", "--state-dir", sd]);
  const removeTok = cli(["namespace", "remove", "proj-late", "--state-dir", sd],
    { AGENTTS_NAMESPACE_TOKEN: TOK_B });
  const defaultToken = cli(["namespace", "set-token", "default", "--token-env", "TOK_A", "--state-dir", sd],
    { TOK_A });
  check(removeNoTok.rc === 1 && /requires a token/.test(removeNoTok.err) &&
      removeTok.rc === 0 &&
      defaultToken.rc === 1 && /cannot take a token/.test(defaultToken.err),
    `A OK: remove of token namespace requires its token; default takes none`);
  // Malformed stored hash fails closed (never "no token").
  const reg = JSON.parse(fs.readFileSync(path.join(sd, "namespaces.json"), "utf8"));
  reg.namespaces["proj-a"].tokenHash = "plaintext-oops";
  fs.writeFileSync(path.join(sd, "namespaces.json"), JSON.stringify(reg));
  const malformed = cli(["runs", "--namespace", "proj-a", "--state-dir", sd],
    { AGENTTS_NAMESPACE_TOKEN: TOK_A2 });
  const malformedDefault = cli(["runs", "--state-dir", sd]);
  check(malformed.rc === 1 && /malformed tokenHash/.test(malformed.err) &&
      malformedDefault.rc === 1 && /malformed tokenHash/.test(malformedDefault.err),
    `A OK: malformed tokenHash fails closed incl. default`);
}

// ---------------------------------------------------------------- B + C
{
  const sd = stateDirFor("cli");
  cli(["namespace", "add", "proj-a", "--token-env", "TOK_A", "--state-dir", sd], { TOK_A });
  cli(["namespace", "add", "proj-b", "--token-env", "TOK_B", "--state-dir", sd], { TOK_B });
  cli(["namespace", "add", "proj-c", "--state-dir", sd]); // tokenless
  const noTok = submit(sd, "a-notok", "exec", { ns: "proj-a" });
  const wrongTok = submit(sd, "a-wrong", "exec", { ns: "proj-a", token: TOK_WRONG });
  const crossTok = submit(sd, "a-cross", "exec", { ns: "proj-a", token: TOK_B });
  check(noTok.rc === 1 && /requires a token/.test(noTok.err) &&
      wrongTok.rc === 1 && /wrong token for namespace "proj-a"/.test(wrongTok.err) &&
      crossTok.rc === 1 && /wrong token/.test(crossTok.err) &&
      !wrongTok.err.includes(TOK_WRONG) && !crossTok.err.includes(TOK_B) &&
      queueEntries(sd).length === 0,
    `B OK: missing/wrong/cross-namespace token submit refused named, nothing submitted`);
  const ok = submit(sd, "a1", "exec", { ns: "proj-a", token: TOK_A, label: "a-work" });
  const driveNoTok = drive(sd, { ns: "proj-a" });
  const driveCross = drive(sd, { ns: "proj-a", token: TOK_B });
  check(ok.rc === 0 && driveNoTok.rc === 1 && driveCross.rc === 1 &&
      counter(sd).length === 0 && latestEntry(sd, "a1")?.status === "queued",
    `B OK: token submit lands; tokenless/cross-token drive refused, run untouched`);
  // Flag form (not just env) authenticates the drive.
  const driveFlag = cli(["queue", "run", "--adapter", "direct", "--namespace", "proj-a",
    "--namespace-token", TOK_A, "--state-dir", sd]);
  const dupFlag = cli(["runs", "--namespace", "proj-a", "--namespace-token", TOK_A,
    "--namespace-token", TOK_A, "--state-dir", sd]);
  check(driveFlag.rc === 0 && resultValue(sd, "a1", "proj-a", TOK_A).value === "a-work" &&
      dupFlag.rc === 1 && /given 2 times/.test(dupFlag.err),
    `B OK: --namespace-token flag drives; duplicated flag refused named`);
  const queryNoTok = cli(["query", "a1", "--namespace", "proj-a", "--state-dir", sd]);
  const cancelWrong = cli(["cancel", "a1", "--namespace", "proj-a", "--state-dir", sd],
    { AGENTTS_NAMESPACE_TOKEN: TOK_B });
  const watchdogNoTok = cli(["watchdog", "--json", "--namespace", "proj-a", "--state-dir", sd]);
  const watchdogTok = cli(["watchdog", "--json", "--namespace", "proj-a", "--state-dir", sd],
    { AGENTTS_NAMESPACE_TOKEN: TOK_A });
  check(queryNoTok.rc === 1 && /requires a token/.test(queryNoTok.err) &&
      cancelWrong.rc === 1 && /wrong token/.test(cancelWrong.err) &&
      watchdogNoTok.rc === 1 && /requires a token/.test(watchdogNoTok.err) &&
      watchdogTok.rc !== 1,
    `B OK: query/cancel/watchdog in token namespace require the token`);
  // Back-compat: tokenless + default need no token, and a
  // presented token is ignored there.
  const cSub = submit(sd, "c1", "exec", { ns: "proj-c", label: "c-work" });
  const cDrive = drive(sd, { ns: "proj-c", token: TOK_WRONG });
  const dSub = submit(sd, "d1", "exec", { label: "d-work" });
  const dDrive = drive(sd, {});
  check(cSub.rc === 0 && cDrive.rc === 0 && resultValue(sd, "c1", "proj-c").value === "c-work" &&
      dSub.rc === 0 && dDrive.rc === 0,
    `B OK: tokenless + default namespaces unchanged (back-compat)`);
  // C: trap child env never carries the token.
  submit(sd, "probe1", "env-probe", { ns: "proj-a", token: TOK_A });
  drive(sd, { ns: "proj-a", token: TOK_A });
  check(resultValue(sd, "probe1", "proj-a", TOK_A).value === "absent",
    `C OK: trap child env does not carry AGENTTS_NAMESPACE_TOKEN`);
  const text = stateDirText(sd);
  check(ALL_TOKENS.every((t) => !text.includes(t)),
    `C OK: no token plaintext anywhere in the state dir (journal/queue/registry grep)`);
}

// ---------------------------------------------------------------- D + E + F
{
  const sd = stateDirFor("server");
  cli(["namespace", "add", "proj-a", "--token-env", "TOK_A", "--state-dir", sd], { TOK_A });
  cli(["namespace", "add", "proj-b", "--token-env", "TOK_B", "--state-dir", sd], { TOK_B });
  cli(["namespace", "add", "proj-c", "--state-dir", sd]);

  interface ServerHandle { kill: () => void; pid: number }
  async function startServer(): Promise<ServerHandle> {
    const env = { ...process.env };
    delete env.AGENTTS_NAMESPACE;
    delete env.AGENTTS_NAMESPACE_TOKEN;
    delete env.AGENTTS_WORKER_SERVER;
    const proc = spawn(
      BUN,
      [path.join(ROOT, "src", "agentts-worker.ts"), "--state-dir", sd, "--port", String(PORT)],
      { env, stdio: ["ignore", "ignore", "ignore"] },
    );
    const up = await waitFor(() => {
      try {
        const r = spawnSync("curl", ["-s", "-o", "/dev/null", "-w", "%{http_code}", `${BASE}/health`],
          { encoding: "utf8" });
        return r.stdout === "200";
      } catch {
        return false;
      }
    }, 30_000, "worker server up");
    check(up, `D OK: server up on ${PORT}`);
    return {
      pid: proc.pid ?? -1,
      kill: () => {
        try { proc.kill("SIGKILL"); } catch { /* already gone */ }
      },
    };
  }
  async function http(
    method: string,
    p: string,
    opts: { body?: unknown; ns?: string; token?: string; headers?: Record<string, string> } = {},
  ): Promise<{ status: number; body: any }> {
    const headers: Record<string, string> = { ...(opts.headers ?? {}) };
    if (opts.ns) headers["x-agentts-namespace"] = opts.ns;
    if (opts.token) headers["x-agentts-namespace-token"] = opts.token;
    const res = await fetch(`${BASE}${p}`, {
      method,
      headers: { "content-type": "application/json", ...headers },
      body: method === "POST" ? JSON.stringify(opts.body ?? {}) : undefined,
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  }

  let server = await startServer();
  try {
    const healthNoTok = await http("GET", "/health", { ns: "proj-a" });
    const healthWrong = await http("GET", "/health", { ns: "proj-a", token: TOK_WRONG });
    const healthCross = await http("GET", "/health", { ns: "proj-a", token: TOK_B });
    const healthQueryTok = await http("GET", `/health?namespace=proj-a&token=${TOK_A}`);
    const healthOk = await http("GET", "/health", { ns: "proj-a", token: TOK_A });
    const healthTokenless = await http("GET", "/health", { ns: "proj-c" });
    const healthDefault = await http("GET", "/health");
    check(healthNoTok.status === 401 && /requires a token/.test(healthNoTok.body.error) &&
        healthWrong.status === 401 && /wrong token/.test(healthWrong.body.error) &&
        healthCross.status === 401 &&
        healthQueryTok.status === 401 &&
        healthOk.status === 200 && healthTokenless.status === 200 &&
        healthDefault.status === 200 &&
        !JSON.stringify(healthWrong.body).includes(TOK_WRONG),
      `D OK: server health 401 missing/wrong/cross/query-token, 200 correct/tokenless/default`);
    const enqBodyTok = await http("POST", "/enqueue", {
      body: { spec: "judge", input: {}, runId: "srv-run", trapId: "t-body", namespace: "proj-a", token: TOK_A },
    });
    const enqNoTok = await http("POST", "/enqueue", {
      ns: "proj-a",
      body: { spec: "judge", input: {}, runId: "srv-run", trapId: "t-notok" },
    });
    const enqOk = await http("POST", "/enqueue", {
      ns: "proj-a", token: TOK_A,
      body: { spec: "judge", input: { q: 1 }, runId: "srv-run", trapId: "t-ok" },
    });
    const jobsNoTok = await http("GET", "/jobs", { ns: "proj-a" });
    const jobsOk = await http("GET", "/jobs", { ns: "proj-a", token: TOK_A });
    check(enqBodyTok.status === 401 && enqNoTok.status === 401 &&
        enqOk.status === 200 && typeof enqOk.body.jobId === "string" &&
        jobsNoTok.status === 401 &&
        jobsOk.status === 200 && jobsOk.body.jobs.length === 1,
      `D OK: enqueue/jobs require header token (body token ignored), nothing extra enqueued`);
    const jobId = enqOk.body.jobId as string;
    const getNoTok = await http("GET", "/get-job?workerId=w-auth&waitMs=0", { ns: "proj-a" });
    const getOk = await http("GET", "/get-job?workerId=w-auth&waitMs=0", { ns: "proj-a", token: TOK_A });
    const completeWrong = await http("POST", "/complete-job", {
      ns: "proj-a", token: TOK_B,
      body: { jobId, workerId: "w-auth", result: { value: "nope" } },
    });
    const completeOk = await http("POST", "/complete-job", {
      ns: "proj-a", token: TOK_A,
      body: { jobId, workerId: "w-auth", result: { value: "done" } },
    });
    check(getNoTok.status === 401 && getOk.status === 200 && getOk.body.job?.jobId === jobId &&
        completeWrong.status === 401 && completeOk.status === 200,
      `D OK: get-job/complete-job require the namespace token`);
    // CLI worker status honors the token.
    const statusNoTok = cli(["worker", "status", "--namespace", "proj-a", "--server", BASE]);
    const statusTok = cli(["worker", "status", "--namespace", "proj-a", "--server", BASE],
      { AGENTTS_NAMESPACE_TOKEN: TOK_A });
    check(statusNoTok.rc === 1 && /requires a token/.test(statusNoTok.err) &&
        statusTok.rc === 0,
      `D OK: CLI worker status refused tokenless, works with token`);
    // Server drive end to end: token threads into the child.
    submit(sd, "srv-a1", "exec", { ns: "proj-a", token: TOK_A, label: "srv-work" });
    const driveNoTok = await http("POST", "/queue/run", { ns: "proj-a", body: {} });
    const drivenBefore = counter(sd).includes("srv-work");
    const driveOk = await http("POST", "/queue/run", { ns: "proj-a", token: TOK_A, body: {} });
    check(driveNoTok.status === 401 && !drivenBefore &&
        driveOk.status === 200 && counter(sd).filter((l) => l === "srv-work").length === 1 &&
        latestEntry(sd, "srv-a1")?.status === "done",
      `D OK: POST /queue/run 401 tokenless (undriven), 200 with token drives exactly once`);
    // F: mock leg in a token namespace.
    submit(sd, "mock-a", "mock-pure", { ns: "proj-a", token: TOK_A, label: "mock-hello", adapter: "mock" });
    const mockDrive = drive(sd, { ns: "proj-a", token: TOK_A, adapter: "mock" });
    check(mockDrive.rc === 0 && resultValue(sd, "mock-a", "proj-a", TOK_A).value === "mock-hello",
      `F OK: mock run in token namespace with token`);

    // E: cross-shift — queued run, server SIGKILL/restart,
    // auth still enforced, drive with token exactly once.
    submit(sd, "shift-a1", "exec", { ns: "proj-a", token: TOK_A, label: "shift-work" });
    server.kill();
    await sleep(300);
    server = await startServer();
    const healthAfterRestart = await http("GET", "/health", { ns: "proj-a" });
    const driveAfterRestartNoTok = await http("POST", "/queue/run", { ns: "proj-a", body: {} });
    const driveAfterRestart = await http("POST", "/queue/run", { ns: "proj-a", token: TOK_A, body: {} });
    check(healthAfterRestart.status === 401 && driveAfterRestartNoTok.status === 401 &&
        driveAfterRestart.status === 200 &&
        counter(sd).filter((l) => l === "shift-work").length === 1 &&
        latestEntry(sd, "shift-a1")?.status === "done",
      `E OK: server restart keeps auth; queued run drives with token exactly once`);
    // E: driver SIGKILLed mid-exec; tokenless restart drive
    // refused, token drive finishes.
    submit(sd, "kill-a", "slow", { ns: "proj-a", token: TOK_A, label: "kill-work" });
    const driverEnv = { ...process.env, AGENTTS_WORKER_SERVER: "http://127.0.0.1:9", AGENTTS_NAMESPACE_TOKEN: TOK_A };
    delete driverEnv.AGENTTS_NAMESPACE;
    const driver = spawn(BUN,
      [path.join(ROOT, "src", "cli.ts"), "queue", "run", "--adapter", "direct",
       "--namespace", "proj-a", "--state-dir", sd],
      { env: driverEnv, detached: true, stdio: "ignore" });
    const saw = await waitFor(() => counter(sd).includes("kill-work"), 60_000, "slow exec in flight");
    check(saw, `E OK: slow exec in flight before kill`);
    try { process.kill(-(driver.pid ?? -1), "SIGKILL"); } catch { /* already gone */ }
    await sleep(300);
    const restartNoTok = drive(sd, { ns: "proj-a" });
    const restartTok = drive(sd, { ns: "proj-a", token: TOK_A });
    check(restartNoTok.rc === 1 && /requires a token/.test(restartNoTok.err) &&
        restartTok.rc === 0 && latestEntry(sd, "kill-a")?.status === "done" &&
        resultValue(sd, "kill-a", "proj-a", TOK_A).value === "kill-work",
      `E OK: killed driver restart refused tokenless, finishes with token`);
    const text = stateDirText(sd);
    check(ALL_TOKENS.every((t) => !text.includes(t)),
      `C OK: no token plaintext in server state dir (jobs/logs/journal grep)`);
  } finally {
    server.kill();
  }
}

console.log(
  FAILURES.length
    ? `FAIL namespace-auth: ${FAILURES.length}/${checks} checks failed`
    : `PASS namespace-auth: ${checks} checks OK`,
);
process.exit(FAILURES.length ? 1 : 0);
