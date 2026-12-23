#!/usr/bin/env bun
/**
 * Secrets + environments (backlog slice 18).
 *
 * Named targets (agentts env add) hold secret REFERENCES
 * (injected name -> host env var name), never values.
 * exec({environment, secrets}) injects env-only into the
 * exec child; the value never reaches the workflow,
 * journal, queue, or snapshot (printed values masked), and
 * declared host vars are stripped from every other child
 * env. A protected target holds at a host-enforced gate on
 * first use per run — no adapter auto-answers it.
 *
 *   A. CLI add/list/remove + hostile flags; a literal value
 *      where a host var name belongs is refused; the store
 *      file contains no secret value.
 *   B. Unprotected inject: child sees the secret (length
 *      proven), printed value returns masked, plain exec
 *      sees neither host var nor injected name, journal +
 *      whole state dir grep clean, query names the use.
 *   C. Protected gate: run holds, inbox/query name it,
 *      garbage answer refused, denial refuses the exec
 *      named (command never runs); a fresh run approved
 *      completes with no re-gate on the second exec.
 *   D. Hostile workflow: unknown env, undeclared secret,
 *      cache/stream combos, missing host var, direct-trap
 *      garbage, job trap carrying secrets — refused named.
 *   E. Mock adapter: protected gate still holds under
 *      --gates auto; approval releases to the canned exec.
 *   F. Cross-shift kill: driver SIGKILLed after the secret
 *      exec, mid slow exec; restart completes without
 *      re-gating or re-running the secret exec, journal
 *      grep clean.
 *   G. Corrupt store: plain exec fails closed named.
 *
 *   ENVIRONMENTS_WORKDIR=<dir> bun tests/test-environments.ts
 *   Exit 0 on PASS, 1 on any mismatch.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-environments.ts");
const WORKDIR =
  process.env.ENVIRONMENTS_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "environments-"));
fs.mkdirSync(WORKDIR, { recursive: true });

const STAGING_VALUE = "staging-secret-value-9f27c1";
const PROD_VALUE = "prod-secret-value-41ad08";
const SECRET_ENV = { STAGING_API_KEY: STAGING_VALUE, PROD_API_KEY: PROD_VALUE };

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
  extraEnv: Record<string, string> = {},
): { rc: number; out: string; err: string } {
  const r = spawnSync(BUN, [path.join(ROOT, "src", "cli.ts"), ...args], {
    encoding: "utf8",
    timeout: 180_000,
    env: { ...process.env, AGENTTS_WORKER_SERVER: "http://127.0.0.1:9", ...extraEnv },
  });
  return { rc: r.status ?? 1, out: r.stdout ?? "", err: r.stderr ?? "" };
}
function stateDirFor(name: string): string {
  const d = path.join(WORKDIR, name);
  fs.mkdirSync(d, { recursive: true });
  return d;
}
function submit(sd: string, runId: string, mode: string, adapter = "direct"): void {
  const sub = cli([
    "run", WORKFLOW, "--run-id", runId, "--adapter", adapter,
    "--input", JSON.stringify({ mode, counterFile: path.join(sd, "counter.txt") }),
    "--state-dir", sd,
  ]);
  check(sub.rc === 0, `submit ${runId} (${mode}/${adapter}) rc=0 (${sub.err.slice(0, 200)})`);
}
function drive(sd: string, adapter = "direct"): { rc: number; out: string; err: string } {
  return cli(["queue", "run", "--adapter", adapter, "--state-dir", sd], SECRET_ENV);
}
function result(sd: string, runId: string): any {
  const res = cli(["result", runId, "--state-dir", sd]);
  try {
    return JSON.parse(res.out);
  } catch {
    const m = res.err.match(/failed: ([A-Za-z]+): (.*)/);
    if (m) return { errorName: m[1], errorMessage: m[2] };
    return { __raw: res.out, __err: res.err, __rc: res.rc };
  }
}
function query(sd: string, runId: string): any {
  const r = cli(["query", runId, "--state-dir", sd]);
  return r.rc === 0 ? JSON.parse(r.out) : null;
}
function journalText(sd: string): string {
  const dir = path.join(sd, "journals");
  if (!fs.existsSync(dir)) return "";
  return fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), "utf8")).join("\n");
}
function stateDirContains(sd: string, needle: string): string | null {
  const walk = (d: string): string | null => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === "frozen" || e.name === "cache") continue; // code copies, not run state
      const p = path.join(d, e.name);
      if (e.isDirectory()) {
        const hit = walk(p);
        if (hit) return hit;
      } else if (fs.readFileSync(p).includes(Buffer.from(needle))) {
        return p;
      }
    }
    return null;
  };
  return walk(sd);
}
function grepClean(sd: string, label: string): void {
  for (const [name, value] of [["staging", STAGING_VALUE], ["prod", PROD_VALUE]] as const) {
    const hit = stateDirContains(sd, value);
    check(hit === null, `${label} OK: ${name} secret absent from journal+state dir grep${hit ? ` (FOUND in ${hit})` : ""}`);
  }
}
function defineEnvs(sd: string): void {
  const a = cli(["env", "add", "staging", "--secret", "API_KEY=STAGING_API_KEY", "--state-dir", sd]);
  check(a.rc === 0, `env add staging rc=0 (${a.err.slice(0, 200)})`);
  const b = cli([
    "env", "add", "prod", "--protected", "--secret", "API_KEY=PROD_API_KEY", "--state-dir", sd,
  ]);
  check(b.rc === 0, `env add prod --protected rc=0 (${b.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- A
{
  const sd = stateDirFor("cli");
  defineEnvs(sd);
  const list = cli(["env", "list", "--state-dir", sd]);
  check(
    list.rc === 0 && /prod protected secrets: API_KEY=PROD_API_KEY/.test(list.out) &&
      /staging secrets: API_KEY=STAGING_API_KEY/.test(list.out),
    `A OK: env list names targets + references (${list.out.trim().replace(/\n/g, "; ")})`,
  );
  const literal = cli([
    "env", "add", "evil", "--secret", `API_KEY=${PROD_VALUE}`, "--state-dir", sd,
  ]);
  check(
    literal.rc === 1 && /REFUSED|refused/.test(literal.err),
    `A OK: literal secret value refused named, never stored (rc=${literal.rc} ${literal.err.slice(0, 160)})`,
  );
  const dup = cli([
    "env", "add", "x", "--secret", "API_KEY=A", "--secret", "API_KEY=B", "--state-dir", sd,
  ]);
  check(dup.rc === 1 && /twice/.test(dup.err), `A OK: duplicate --secret refused (${dup.err.slice(0, 120)})`);
  const unknown = cli(["env", "add", "x", "--bogus", "--state-dir", sd]);
  check(unknown.rc === 1 && /unknown flag/.test(unknown.err), `A OK: unknown flag refused (${unknown.err.slice(0, 120)})`);
  const badSub = cli(["env", "frobnicate", "--state-dir", sd]);
  check(badSub.rc === 1 && /unknown subcommand/.test(badSub.err), `A OK: unknown subcommand refused`);
  const rmUnknown = cli(["env", "remove", "nope", "--state-dir", sd]);
  check(rmUnknown.rc === 1 && /no such environment/.test(rmUnknown.err), `A OK: remove unknown refused named`);
  const store = fs.readFileSync(path.join(sd, "environments.json"), "utf8");
  check(
    !store.includes(STAGING_VALUE) && !store.includes(PROD_VALUE) && store.includes("PROD_API_KEY"),
    `A OK: store holds references only, no values`,
  );
  const rm = cli(["env", "remove", "staging", "--state-dir", sd]);
  const after = cli(["env", "list", "--json", "--state-dir", sd]);
  check(
    rm.rc === 0 && JSON.parse(after.out).environments.length === 1,
    `A OK: env remove drops the target`,
  );
}

// ---------------------------------------------------------------- B
{
  const sd = stateDirFor("inject");
  defineEnvs(sd);
  submit(sd, "inj1", "inject");
  const drv = drive(sd);
  const r = result(sd, "inj1");
  check(
    r.value === `present-${STAGING_VALUE.length} | leak=*** | host=[] injected=[]`,
    `B OK: env-only injection, printed value masked, plain exec stripped (value=${JSON.stringify(r.value)} driveErr=${drv.err.slice(0, 200)})`,
  );
  const q = query(sd, "inj1");
  check(
    JSON.stringify((q?.environments ?? []).map((e: any) => `${e.op}:${e.environment}:${e.secrets.join(",")}`)) ===
      JSON.stringify(["use:staging:API_KEY", "use:staging:API_KEY"]),
    `B OK: query names environment uses with secret names only (${JSON.stringify(q?.environments)})`,
  );
  grepClean(sd, "B");
}

// ---------------------------------------------------------------- C
{
  const sd = stateDirFor("protected");
  defineEnvs(sd);
  submit(sd, "deny1", "protected");
  drive(sd);
  const q = query(sd, "deny1");
  check(q?.status === "held", `C OK: protected exec holds the run (status=${q?.status})`);
  const inbox = cli(["inbox", "--json", "--state-dir", sd]);
  const parked = JSON.parse(inbox.out).parked ?? [];
  check(
    parked.length === 1 && /protected environment "prod"/.test(parked[0].detail) &&
      JSON.stringify(parked[0].options) === JSON.stringify(["yes", "no"]),
    `C OK: inbox names the protected gate with yes/no (${JSON.stringify(parked[0]?.detail)})`,
  );
  check(
    !journalText(sd).includes("environment-use"),
    `C OK: no secret use journaled before approval (command not run, value not read)`,
  );
  const garbage = cli(["deliver-gate", "deny1", '{"answer":"maybe"}', "--state-dir", sd]);
  check(
    garbage.rc === 1 && /exactly/.test(garbage.err) && query(sd, "deny1")?.status === "held",
    `C OK: garbage gate answer refused named, still held (${garbage.err.slice(0, 160)})`,
  );
  const deny = cli(["deliver-gate", "deny1", '{"answer":"no"}', "--state-dir", sd]);
  check(deny.rc === 0, `C OK: denial delivered rc=0 (${deny.err.slice(0, 160)})`);
  drive(sd);
  const denied = result(sd, "deny1");
  check(
    denied.errorName === "EnvironmentRefusal" && /denied at the protected environment "prod"/.test(denied.errorMessage ?? ""),
    `C OK: denial refuses the exec named, command never ran (${denied.errorName}: ${(denied.errorMessage ?? "").slice(0, 160)})`,
  );

  submit(sd, "ok1", "protected");
  drive(sd);
  check(query(sd, "ok1")?.status === "held", `C OK: fresh run gates again (approval is per-run)`);
  const approve = cli(["inbox", "resume", "ok1", '{"answer":"yes"}', "--state-dir", sd]);
  check(approve.rc === 0, `C OK: inbox resume approves rc=0 (${approve.err.slice(0, 160)})`);
  drive(sd);
  const ok = result(sd, "ok1");
  check(
    ok.value === `prod-${PROD_VALUE.length} again-${PROD_VALUE.length}`,
    `C OK: approved run injects on both execs (value=${JSON.stringify(ok.value)})`,
  );
  const heldCount = (journalText(sd).match(/"event":"gate-held"/g) ?? []).length;
  check(heldCount === 2, `C OK: exactly one gate hold per run, no re-gate after approval (gate-held=${heldCount})`);
  grepClean(sd, "C");
}

// ---------------------------------------------------------------- D
{
  const sd = stateDirFor("hostile");
  defineEnvs(sd);
  cli(["env", "add", "broken", "--secret", "API_KEY=UNSET_HOST_VAR_XYZ", "--state-dir", sd]);
  submit(sd, "hostile1", "hostile");
  drive(sd);
  const r = result(sd, "hostile1");
  const notes: string[] = r.notes ?? [];
  const expect: [string, RegExp][] = [
    ["unknown-env", /EnvironmentRefusal:.*not defined/],
    ["undeclared-secret", /EnvironmentRefusal:.*declares/],
    ["cache-combo", /EnvironmentRefusal:.*cache: true/],
    ["stream-combo", /EnvironmentRefusal:.*stream: true/],
    ["missing-host-var", /EnvironmentRefusal:.*UNSET_HOST_VAR_XYZ is unset/],
    ["secrets-no-env", /EnvironmentRefusal:.*no environment/],
    ["duplicate-secret", /EnvironmentRefusal:.*twice/],
    ["garbage-secret-name", /EnvironmentRefusal:.*env var names/],
    ["garbage-environment", /EnvironmentRefusal:.*invalid/],
    ["job-secret", /EnvironmentRefusal:.*never into a job trap/],
  ];
  for (const [name, re] of expect) {
    const line = notes.find((n) => n.startsWith(`${name}:`)) ?? "";
    check(re.test(line), `D OK: ${name} refused named (${line.slice(0, 160)})`);
  }
  check(r.value === "hostile-done", `D OK: hostile refusals are catchable, run completes`);
  grepClean(sd, "D");
}

// ---------------------------------------------------------------- E
{
  const sd = stateDirFor("mock");
  defineEnvs(sd);
  submit(sd, "mock1", "protected", "mock");
  drive(sd, "mock");
  check(
    query(sd, "mock1")?.status === "held",
    `E OK: protected gate holds under mock --gates auto (never auto-answered)`,
  );
  cli(["deliver-gate", "mock1", '{"answer":"yes"}', "--state-dir", sd]);
  drive(sd, "mock");
  const q = query(sd, "mock1");
  check(
    q?.status === "done" && (q.environments ?? []).some((e: any) => e.op === "approved"),
    `E OK: approval releases mock run to canned exec (status=${q?.status})`,
  );
  grepClean(sd, "E");
}

// ---------------------------------------------------------------- F
{
  const sd = stateDirFor("kill");
  defineEnvs(sd);
  submit(sd, "kill1", "kill");
  drive(sd);
  check(query(sd, "kill1")?.status === "held", `F OK: kill run held at protected gate first`);
  cli(["deliver-gate", "kill1", '{"answer":"yes"}', "--state-dir", sd]);
  const counterFile = path.join(sd, "counter.txt");
  const driver = spawn(BUN, [path.join(ROOT, "src", "cli.ts"), "queue", "run", "--adapter", "direct", "--state-dir", sd], {
    env: { ...process.env, AGENTTS_WORKER_SERVER: "http://127.0.0.1:9", ...SECRET_ENV },
    detached: true,
  });
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline && !fs.existsSync(counterFile)) await sleep(50);
  check(fs.existsSync(counterFile), `F OK: secret exec ran before kill`);
  await sleep(500); // inside the slow exec
  try {
    process.kill(-(driver.pid ?? 0), "SIGKILL");
  } catch {
    driver.kill("SIGKILL");
  }
  await new Promise((res) => driver.on("close", res));
  drive(sd);
  const r = result(sd, "kill1");
  const counter = fs.readFileSync(counterFile, "utf8").split("\n").filter(Boolean);
  check(
    r.value === `prod-${PROD_VALUE.length} slow-done` && counter.length === 1,
    `F OK: restart completes, secret exec exactly once, no re-gate (value=${JSON.stringify(r.value)} counter=${counter.length})`,
  );
  const heldCount = (journalText(sd).match(/"event":"gate-held"/g) ?? []).length;
  check(heldCount === 1, `F OK: approval survived the kill (gate-held=${heldCount})`);
  grepClean(sd, "F");
}

// ---------------------------------------------------------------- G
{
  const sd = stateDirFor("corrupt");
  defineEnvs(sd);
  fs.writeFileSync(path.join(sd, "environments.json"), "{not json");
  submit(sd, "corr1", "inject");
  drive(sd);
  const r = result(sd, "corr1");
  check(
    r.errorName === "EnvironmentRefusal" && /corrupt/.test(r.errorMessage ?? ""),
    `G OK: corrupt store fails closed named, nothing dispatched (${r.errorName}: ${(r.errorMessage ?? "").slice(0, 160)})`,
  );
}

console.log(
  FAILURES.length
    ? `\nFAIL: ${FAILURES.length}/${checks} checks failed`
    : `\nPASS: ${checks} checks OK`,
);
process.exit(FAILURES.length ? 1 : 0);
