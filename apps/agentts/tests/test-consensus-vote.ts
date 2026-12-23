#!/usr/bin/env bun
/**
 * Consensus-vote trap (PM sequence 2026-12-23e slice 3).
 *   A. Basic: votes journaled with tally, quorum reached
 *      passes, later voter settled-refused, independent
 *      vote passes; journal + timeline + consensus list.
 *   B. Parks: tie (2-2 at quorum 3) and no-quorum (quorum
 *      unreachable) park named, settled call refuses named.
 *   C. Hostile: empty/dup voters, bad/secret voter, quorum
 *      zero/over/fraction, voter outside list, bad vote,
 *      secret name+field, unknown field, oversized reason,
 *      repeat, voters/quorum drift refused named
 *      ConsensusRefusal, only clean votes journaled;
 *      direct-trap garbage same.
 *   D. Cross-shift: driver SIGKILLed in slow exec after
 *      two votes; restart third vote reaches quorum, each
 *      vote exactly once.
 *   E. Mock leg: host-owned vote identical.
 *   CONSENSUS_VOTE_WORKDIR=<dir> bun tests/test-consensus-vote.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-consensus-vote.ts");
const WORKDIR = process.env.CONSENSUS_VOTE_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "consensus-vote-"));
fs.mkdirSync(WORKDIR, { recursive: true });
const FAILURES: string[] = [];
let checks = 0;
function check(cond: boolean, msg: string): void {
  checks++;
  if (cond) console.log(msg);
  else { console.log(`FAIL: ${msg}`); FAILURES.push(msg); }
}
const sleep = (ms: number): Promise<void> => Bun.sleep(ms);
function cli(args: string[]): { rc: number; out: string; err: string } {
  const env = { ...process.env, AGENTTS_WORKER_SERVER: "http://127.0.0.1:9" };
  delete env.AGENTTS_NAMESPACE; delete env.AGENTTS_NAMESPACE_TOKEN;
  const r = spawnSync(BUN, [path.join(ROOT, "src", "cli.ts"), ...args], { encoding: "utf8", env });
  return { rc: r.status ?? 1, out: r.stdout ?? "", err: r.stderr ?? "" };
}
function cliAsync(args: string[]) {
  const env = { ...process.env, AGENTTS_WORKER_SERVER: "http://127.0.0.1:9" };
  delete env.AGENTTS_NAMESPACE;
  const p = spawn(BUN, [path.join(ROOT, "src", "cli.ts"), ...args], { env, detached: true });
  let out = "", err = "";
  p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (err += d));
  const done = new Promise<{ rc: number; out: string; err: string }>((resolve) =>
    p.on("close", (rc) => resolve({ rc: rc ?? 1, out, err })));
  return { done, pid: p.pid ?? -1 };
}
function stateDirFor(name: string): string {
  const d = path.join(WORKDIR, name); fs.mkdirSync(d, { recursive: true }); return d;
}
function submit(sd: string, runId: string, mode: string, opts: { adapter?: string; namespace?: string } = {}) {
  return cli(["run", WORKFLOW, "--run-id", runId, "--adapter", opts.adapter ?? "direct",
    "--gates", "hold", "--input", JSON.stringify({ mode, label: runId }),
    ...(opts.namespace ? ["--namespace", opts.namespace] : []), "--state-dir", sd]);
}
function drive(sd: string, opts: { adapter?: string; namespace?: string } = {}) {
  return cli(["queue", "run", "--adapter", opts.adapter ?? "direct", "--gates", "hold",
    ...(opts.namespace ? ["--namespace", opts.namespace] : []), "--state-dir", sd]);
}
function result(sd: string, runId: string, namespace?: string): any {
  const r = cli(["result", runId, ...(namespace ? ["--namespace", namespace] : []), "--state-dir", sd]);
  try { return JSON.parse(r.out); } catch { return { __raw: r.out, __err: r.err, __rc: r.rc }; }
}
function queueStatus(sd: string, runId: string): string | undefined {
  const q = JSON.parse(fs.readFileSync(path.join(sd, "queue.json"), "utf8"));
  const entries = (Array.isArray(q) ? q : q.entries).filter((e: any) => e.runId === runId);
  return entries[entries.length - 1]?.status;
}
function journalEvents(sd: string, runId: string): any[] {
  const p = path.join(sd, "journals", `${runId}.journal`);
  const raw = fs.existsSync(p) ? fs.readFileSync(p, "utf8") : "";
  return raw.split("\n").filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}
function consensusEvents(sd: string, runId: string): any[] {
  return journalEvents(sd, runId).filter((e) => String(e.event).startsWith("consensus-"));
}
async function waitFor(cond: () => boolean, timeoutMs: number, what: string): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) { if (cond()) return true; await sleep(50); }
  check(false, `timeout waiting for: ${what}`); return false;
}
function runMode(sd: string, runId: string, mode: string, opts: { adapter?: string; namespace?: string } = {}) {
  const s = submit(sd, runId, mode, opts);
  const d = drive(sd, opts);
  return { result: result(sd, runId, opts.namespace), err: `${s.err} ${d.err}`.trim() };
}



// ---------------------------------------------------------------- A. basic
{
  const sd = stateDirFor("basic");
  const r = runMode(sd, "consensus-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "consensus-a1") === "done" &&
    String(r.result?.value).includes("ship:dave=approve:cast=4:a=3:r=1:rem=1:decided=true:passed=true:parked=false:quorum") &&
    lines.includes("ship:alice=approve:cast=1:a=1:r=0:rem=4:decided=false:passed=false:parked=false:voting") &&
    lines.includes("ship:bob=reject:cast=2:a=1:r=1:rem=3") &&
    lines.includes("after-pass ConsensusRefusal") && lines.includes("already settled") &&
    lines.includes("solo:only=approve:cast=1:a=1:r=0:rem=0:decided=true:passed=true"),
    `A OK: quorum passes, erin never votes, settled refused (${r.result?.value} ${lines.slice(0, 400)} ${r.err.slice(0, 200)})`);
  const ev = consensusEvents(sd, "consensus-a1");
  check(ev.filter((e) => e.event === "consensus-vote" && e.name === "ship").length === 4 &&
    ev.filter((e) => e.event === "consensus-decided").length === 2 &&
    ev.filter((e) => e.event === "consensus-parked").length === 0 &&
    ev.some((e) => e.event === "consensus-vote" && e.voter === "bob" &&
      e.vote === "reject" && e.voteReason === "risky" && e.approvals === 1) &&
    !ev.some((e) => e.voter === "erin"),
    `A OK: votes + decisions journaled, erin absent (${ev.map((e) => e.event).join(",")})`);
  const tl = cli(["timeline", "consensus-a1", "--state-dir", sd]);
  check(tl.out.includes('consensus vote "ship" voter "bob" voted reject (1 approve, 1 reject, quorum 3)') &&
    tl.out.includes('consensus vote "ship" passed — quorum 3 reached (3 approve, 1 reject)'),
    `A OK: timeline names votes + quorum pass in plain words`);
  const list = cli(["consensus", "list", "consensus-a1", "--name", "ship", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.votes.length === 5 &&
    parsed.votes.every((v: any) => v.name === "ship") &&
    parsed.votes.some((v: any) => v.status === "decided" && v.approvals === 3),
    `A OK: consensus list --name --json queries the votes`);
}

// ---------------------------------------------------------------- B. parks
{
  const sd = stateDirFor("tie");
  const r = runMode(sd, "consensus-b1", "tie");
  const lines = (r.result?.lines ?? []).join("\n");
  check(String(r.result?.value).includes("deadlock:dave=reject:cast=4:a=2:r=2:rem=0:decided=false:passed=false:parked=true:tie") &&
    lines.includes("after-parked ConsensusRefusal") && lines.includes("already settled") &&
    consensusEvents(sd, "consensus-b1").filter((e) => e.event === "consensus-parked" && e.reason === "tie").length === 1 &&
    consensusEvents(sd, "consensus-b1").filter((e) => e.event === "consensus-vote").length === 4,
    `B OK: tie parks named, settled refused (${r.result?.value})`);
  const tl = cli(["timeline", "consensus-b1", "--state-dir", sd]);
  check(tl.out.includes('consensus vote "deadlock" parked (tie) — quorum 3 unreachable (2 approve, 2 reject)'),
    `B OK: timeline names the tie park in plain words`);
  const sd2 = stateDirFor("no-quorum");
  const r2 = runMode(sd2, "consensus-b2", "no-quorum");
  const lines2 = (r2.result?.lines ?? []).join("\n");
  check(String(r2.result?.value).includes("short:carol=reject:cast=3:a=1:r=2:rem=1:decided=false:passed=false:parked=true:no-quorum") &&
    lines2.includes("after-parked ConsensusRefusal") &&
    consensusEvents(sd2, "consensus-b2").filter((e) => e.event === "consensus-parked" && e.reason === "no-quorum").length === 1 &&
    !consensusEvents(sd2, "consensus-b2").some((e) => e.voter === "dave"),
    `B OK: no-quorum parks named, dave never votes (${r2.result?.value})`);
  const list = cli(["consensus", "list", "consensus-b2", "--state-dir", sd2]);
  check(list.rc === 0 && list.out.includes('consensus "short" parked (no-quorum)'),
    `B OK: consensus list names the park`);
}

// ---------------------------------------------------------------- C. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "consensus-c1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("empty-voters ConsensusRefusal") &&
    lines.includes("dup-voters ConsensusRefusal") && lines.includes("repeats a voter") &&
    lines.includes("bad-voter ConsensusRefusal") &&
    lines.includes("secret-voter ConsensusRefusal") && lines.includes("secret-named") &&
    lines.includes("quorum-zero ConsensusRefusal") &&
    lines.includes("quorum-over ConsensusRefusal") &&
    lines.includes("quorum-fraction ConsensusRefusal") &&
    lines.includes("outside-list ConsensusRefusal") && lines.includes("not in the declared voters") &&
    lines.includes("bad-vote ConsensusRefusal") &&
    lines.includes("secret-name ConsensusRefusal") &&
    lines.includes("secret-field ConsensusRefusal") &&
    lines.includes("unknown-field ConsensusRefusal") &&
    lines.includes("oversized-reason ConsensusRefusal") &&
    lines.includes("repeat ConsensusRefusal") && lines.includes("already voted") &&
    lines.includes("voters-drift ConsensusRefusal") && lines.includes("drift") &&
    lines.includes("quorum-drift ConsensusRefusal") &&
    lines.includes("clean hostile:first=approve:cast=1:a=1:r=0:rem=2:decided=false:passed=false:parked=false:voting") &&
    lines.includes("hostile:second=approve:cast=2:a=2:r=0:rem=1:decided=true:passed=true"),
    `C OK: hostile specs refused named, clean vote intact (${lines.slice(0, 900)})`);
  check(consensusEvents(sd, "consensus-c1").filter((e) => e.event === "consensus-vote").length === 2,
    `C OK: only the two clean votes journaled`);
  const d = runMode(sd, "consensus-c2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage ConsensusRefusal") &&
    dlines.includes("direct-secret ConsensusRefusal") && dlines.includes("secret-named") &&
    dlines.includes("direct-dup ConsensusRefusal") &&
    dlines.includes("clean direct:only=approve:cast=1:a=1:r=0:rem=0:decided=true:passed=true"),
    `C OK: direct trap() garbage gets the same named refusals`);
}

// ---------------------------------------------------------------- D. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "consensus-d1", "kill").rc === 0, `D OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => consensusEvents(sd, "consensus-d1").filter((e) => e.event === "consensus-vote").length === 2,
    60_000, "two votes cast, slow exec running");
  check(saw, `D OK: two votes cast before kill`);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  let drv2 = drive(sd);
  if (queueStatus(sd, "consensus-d1") !== "done") drv2 = drive(sd);
  const r = result(sd, "consensus-d1");
  const ev = consensusEvents(sd, "consensus-d1");
  const votes = ev.filter((e) => e.event === "consensus-vote");
  check(drv2.rc === 0 && queueStatus(sd, "consensus-d1") === "done" &&
    String(r.value).startsWith("kill:slow-done:kill:alice=approve:cast=1") &&
    String(r.value).includes("kill:bob=reject:cast=2:a=1:r=1") &&
    String(r.value).includes("kill:carol=approve:cast=3:a=2:r=1:rem=0:decided=true:passed=true:parked=false:quorum") &&
    votes.length === 3 &&
    votes.map((e) => e.voter).join(",") === "alice,bob,carol" &&
    ev.filter((e) => e.event === "consensus-decided").length === 1 &&
    ev.filter((e) => e.event === "consensus-parked").length === 0,
    `D OK: SIGKILL restart quorum passes, each vote exactly once (rc=${drv2.rc} value=${r.value} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- E. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "consensus-e1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "consensus-e1") === "done" &&
    String(r.result?.value).includes("ship:dave=approve:cast=4:a=3:r=1:rem=1:decided=true:passed=true"),
    `E OK: mock leg — host-owned vote identical (${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
