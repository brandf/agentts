#!/usr/bin/env bun
/**
 * Idempotency-key submit (backlog slice 9).
 *
 * `agentts run <wf> --idempotency-key K`: the same key with the
 * same request returns the existing run instead of enqueueing a
 * second one — one key, one run, in any status. The same key
 * with a different request is a named conflict, never a silent
 * return of the wrong run.
 *
 *   A. Duplicate returns existing, cross-shift: submit key K,
 *      duplicate from a fresh process (explicit runId and
 *      auto-runId forms) — same runId named as a duplicate,
 *      one queue entry; drive executes once (counter 1);
 *      duplicate after done still returns the done run,
 *      counter unchanged; query carries the key.
 *   B. Hostile conflicts enqueue nothing: same key with a
 *      different input / cost budget / concurrency group /
 *      explicit runId / edited workflow content — each refused
 *      named as an idempotency-key conflict naming the
 *      existing run, queue unchanged, original unharmed. A
 *      different key with the same request is a fresh run.
 *   C. Garbage keys refused named: empty, whitespace, newline
 *      (log injection), overlong, duplicated flag, missing
 *      value swallowing the next flag — nothing enqueued.
 *   D. Cancel-in-progress interaction: a keyed superseder is
 *      itself superseded; retrying its key returns the
 *      cancelled run and cancels NOTHING — the newer run
 *      survives and completes.
 *   E. Held + cross-launcher: a gate-held keyed run retried by
 *      a different launcher returns the held run (provenance
 *      is not part of the request); one inbox entry; approve,
 *      drive, counter 1.
 *   F. Concurrent duplicates: two CLI processes submit the
 *      same key at once — both succeed with the same runId,
 *      exactly one queue entry, one execution.
 *   G. --wait duplicate: first --wait runs to done; duplicate
 *      --wait names the duplicate and returns the same result
 *      without re-executing.
 *
 * Every leg drives through fresh CLI processes over a state
 * dir, so cross-shift is by construction, not a special case.
 *
 *   DURABLETS_HOST=<built C host> bun tests/test-idempotency-key.ts
 *   (run.sh sets DURABLETS_HOST and runs this in tier 1.)
 *   Exit 0 on PASS, 1 on any mismatch.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";

const WORKDIR = process.env.IDEMPOTENCY_KEY_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "idempotency-key-"));
fs.mkdirSync(WORKDIR, { recursive: true });

const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-idempotency-key.ts");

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

function cli(args: string[]): { rc: number; out: string; err: string } {
  const r = spawnSync(BUN, [path.join(ROOT, "src", "cli.ts"), ...args], {
    encoding: "utf8",
    env: { ...process.env, AGENTTS_WORKER_SERVER: "http://127.0.0.1:9" },
  });
  return { rc: r.status ?? 1, out: r.stdout ?? "", err: r.stderr ?? "" };
}
function cliAsync(args: string[]): Promise<{ rc: number; out: string; err: string }> {
  return new Promise((resolve) => {
    const p = spawn(BUN, [path.join(ROOT, "src", "cli.ts"), ...args], {
      env: { ...process.env, AGENTTS_WORKER_SERVER: "http://127.0.0.1:9" },
    });
    let out = "";
    let err = "";
    p.stdout.on("data", (d) => { out += d; });
    p.stderr.on("data", (d) => { err += d; });
    p.on("close", (rc) => resolve({ rc: rc ?? 1, out, err }));
  });
}

function stateDirFor(name: string): string {
  const d = path.join(WORKDIR, name);
  fs.mkdirSync(d, { recursive: true });
  return d;
}
function queueEntries(stateDir: string): any[] {
  const q = JSON.parse(fs.readFileSync(path.join(stateDir, "queue.json"), "utf8"));
  return Array.isArray(q) ? q : q.entries;
}
function latestEntry(stateDir: string, runId: string): any {
  const es = queueEntries(stateDir).filter((e) => e.runId === runId);
  return es[es.length - 1];
}
function counter(stateDir: string): number {
  const p = path.join(stateDir, "counter.txt");
  return fs.existsSync(p) ? Number(fs.readFileSync(p, "utf8")) : 0;
}
function submitArgs(
  stateDir: string, runId: string | null, mode: string, extra: string[] = [], workflow: string = WORKFLOW,
): string[] {
  return [
    "run", workflow, ...(runId ? ["--run-id", runId] : []), "--adapter", "direct",
    "--input", JSON.stringify({ counterFile: path.join(stateDir, "counter.txt"), mode }),
    "--state-dir", stateDir, ...extra,
  ];
}
function submit(
  stateDir: string, runId: string | null, mode: string, extra: string[] = [], workflow: string = WORKFLOW,
): { rc: number; out: string; err: string } {
  return cli(submitArgs(stateDir, runId, mode, extra, workflow));
}
function drive(stateDir: string): { rc: number; out: string; err: string } {
  return cli(["queue", "run", "--adapter", "direct", "--state-dir", stateDir]);
}
function runIdOf(out: string): string | null {
  const m = /^RUN (\S+)$/m.exec(out);
  return m ? m[1] : null;
}

// ---------------------------------------------------------------- A. duplicate returns existing
{
  const sd = stateDirFor("a-duplicate");
  const a = submit(sd, "idem-a1", "exec", ["--idempotency-key", "key-a"]);
  check(a.rc === 0 && runIdOf(a.out) === "idem-a1" && a.out.includes("idempotency key: key-a") &&
    !a.out.includes("duplicate"),
    `A OK: first keyed submit queues, key named (${a.rc} ${a.err.trim()})`);
  const dup = submit(sd, "idem-a1", "exec", ["--idempotency-key", "key-a"]);
  check(dup.rc === 0 && runIdOf(dup.out) === "idem-a1" &&
    dup.out.includes('idempotent duplicate: key "key-a" already submitted as run idem-a1 (status queued)'),
    `A OK: duplicate submit returns the existing run, named with status (${dup.out.trim().split("\n").join(" | ")})`);
  const e = latestEntry(sd, "idem-a1");
  check(queueEntries(sd).length === 1 && e.idempotencyKey === "key-a" &&
    typeof e.idempotencyFingerprint === "string" && e.idempotencyFingerprint.length === 64 &&
    !("idempotentDuplicate" in e),
    `A OK: one queue entry carrying key + fingerprint; duplicate marker never persisted`);
  // Auto-runId form: no --run-id on either submit.
  const auto1 = submit(sd, null, "exec", ["--idempotency-key", "key-auto"]);
  const auto2 = submit(sd, null, "exec", ["--idempotency-key", "key-auto"]);
  check(auto1.rc === 0 && auto2.rc === 0 && runIdOf(auto1.out) !== null &&
    runIdOf(auto2.out) === runIdOf(auto1.out) && auto2.out.includes("idempotent duplicate") &&
    queueEntries(sd).length === 2,
    `A OK: auto-runId duplicate returns the first run's id, no second entry (${runIdOf(auto1.out)} vs ${runIdOf(auto2.out)})`);
  drive(sd);
  check(latestEntry(sd, "idem-a1").status === "done" && counter(sd) === 2,
    `A OK: drive executes each keyed run once (counter ${counter(sd)})`);
  const dupDone = submit(sd, "idem-a1", "exec", ["--idempotency-key", "key-a"]);
  check(dupDone.rc === 0 && runIdOf(dupDone.out) === "idem-a1" &&
    dupDone.out.includes("(status done)") && queueEntries(sd).length === 2,
    `A OK: duplicate after done returns the done run — no defect-20 refusal, nothing enqueued`);
  drive(sd);
  check(counter(sd) === 2, `A OK: duplicate after done never re-executes (counter ${counter(sd)})`);
  const q = cli(["query", "idem-a1", "--state-dir", sd]);
  let qj: any = null;
  try { qj = JSON.parse(q.out); } catch { /* named below */ }
  check(qj?.idempotencyKey === "key-a" && qj?.status === "done",
    `A OK: fresh-process query carries the idempotency key`);
}

// ---------------------------------------------------------------- B. hostile conflicts
{
  const sd = stateDirFor("b-conflict");
  submit(sd, "idem-b1", "exec", ["--idempotency-key", "key-b"]);
  const cases: [string, () => { rc: number; out: string; err: string }][] = [
    ["different input", () => submit(sd, "idem-b1", "gate", ["--idempotency-key", "key-b"])],
    ["different cost budget", () => submit(sd, "idem-b1", "exec",
      ["--idempotency-key", "key-b", "--max-tokens", "1000"])],
    ["different concurrency group", () => submit(sd, "idem-b1", "exec",
      ["--idempotency-key", "key-b", "--concurrency-group", "deploy"])],
    ["different explicit runId", () => submit(sd, "idem-b-other", "exec", ["--idempotency-key", "key-b"])],
  ];
  for (const [name, fn] of cases) {
    const r = fn();
    check(r.rc !== 0 && (r.err + r.out).includes("idempotency-key conflict") &&
      (r.err + r.out).includes("idem-b1") && queueEntries(sd).length === 1 &&
      latestEntry(sd, "idem-b1").status === "queued",
      `B OK: same key + ${name} refused named as a conflict, nothing enqueued (rc ${r.rc})`);
  }
  // Edited workflow content at a copied path: same key, same
  // input, different frozen code — a conflict, not the old run.
  const copyPath = path.join(sd, "workflow-copy.ts");
  const src = fs.readFileSync(WORKFLOW, "utf8")
    .replace('"../../src/agentts"', JSON.stringify(path.join(ROOT, "src", "agentts")));
  fs.writeFileSync(copyPath, src);
  const c1 = submit(sd, "idem-b2", "exec", ["--idempotency-key", "key-b2"], copyPath);
  fs.writeFileSync(copyPath, src.replace("proceed?", "proceed??"));
  const c2 = submit(sd, "idem-b2", "exec", ["--idempotency-key", "key-b2"], copyPath);
  check(c1.rc === 0 && c2.rc !== 0 && (c2.err + c2.out).includes("idempotency-key conflict") &&
    queueEntries(sd).length === 2,
    `B OK: same key + edited workflow content refused named, nothing enqueued (rc ${c2.rc})`);
  // A different key is a fresh run, even with the same request.
  const fresh = submit(sd, "idem-b3", "exec", ["--idempotency-key", "key-b3"]);
  check(fresh.rc === 0 && !fresh.out.includes("duplicate") && queueEntries(sd).length === 3,
    `B OK: different key + same request enqueues a fresh run`);
  drive(sd);
  check(counter(sd) === 3 && latestEntry(sd, "idem-b1").status === "done",
    `B OK: originals survive every conflict and each executes once (counter ${counter(sd)})`);
}

// ---------------------------------------------------------------- C. garbage keys
{
  const sd = stateDirFor("c-garbage");
  submit(sd, "idem-c1", "exec", ["--idempotency-key", "key-c"]);
  const cases: [string, string[]][] = [
    ["empty key", ["--idempotency-key", ""]],
    ["whitespace key", ["--idempotency-key", "   "]],
    ["newline key", ["--idempotency-key", "key\nRUN fake"]],
    ["overlong key", ["--idempotency-key", "k".repeat(257)]],
    ["duplicated flag", ["--idempotency-key", "key-c", "--idempotency-key", "other"]],
    ["missing value", ["--idempotency-key", "--keep"]],
  ];
  for (const [name, extra] of cases) {
    const r = submit(sd, "idem-c-bad", "exec", extra);
    check(r.rc !== 0 && (r.err + r.out).includes("idempotency-key refused") &&
      queueEntries(sd).length === 1 && latestEntry(sd, "idem-c1").status === "queued",
      `C OK: ${name} refused named, nothing enqueued (rc ${r.rc})`);
  }
  drive(sd);
  check(latestEntry(sd, "idem-c1").status === "done" && counter(sd) === 1,
    `C OK: the keyed run survives every garbage submit and completes`);
}

// ---------------------------------------------------------------- D. cancel-in-progress interaction
{
  const sd = stateDirFor("d-superseded-retry");
  submit(sd, "idem-d1", "exec",
    ["--idempotency-key", "key-d", "--concurrency-group", "deploy", "--cancel-in-progress"]);
  const b = submit(sd, "idem-d2", "exec", ["--concurrency-group", "deploy", "--cancel-in-progress"]);
  check(b.out.includes("superseded: idem-d1 cancelled") &&
    latestEntry(sd, "idem-d1").status === "cancelled",
    `D OK: keyed run superseded by a newer group run`);
  const retry = submit(sd, "idem-d1", "exec",
    ["--idempotency-key", "key-d", "--concurrency-group", "deploy", "--cancel-in-progress"]);
  check(retry.rc === 0 && runIdOf(retry.out) === "idem-d1" &&
    retry.out.includes("(status cancelled)") && !retry.out.includes("superseded:") &&
    latestEntry(sd, "idem-d2").status === "queued" && queueEntries(sd).length === 2,
    `D OK: retrying the superseded key returns the cancelled run and cancels nothing`);
  drive(sd);
  check(latestEntry(sd, "idem-d2").status === "done" && counter(sd) === 1,
    `D OK: the newer run survives the retry and completes (counter ${counter(sd)})`);
}

// ---------------------------------------------------------------- E. held + cross-launcher
{
  const sd = stateDirFor("e-held");
  submit(sd, "idem-e1", "gate", ["--idempotency-key", "key-e", "--launched-by", "lead-a"]);
  drive(sd);
  check(latestEntry(sd, "idem-e1").status === "held", `E OK: gate run parks held`);
  const retry = submit(sd, "idem-e1", "gate", ["--idempotency-key", "key-e", "--launched-by", "lead-b"]);
  check(retry.rc === 0 && retry.out.includes("(status held)") && queueEntries(sd).length === 1,
    `E OK: held run retried by a different launcher returns the held run (provenance is not the request)`);
  const inbox = cli(["inbox", "--json", "--state-dir", sd]);
  check(inbox.out.split("idem-e1").length - 1 >= 1 && queueEntries(sd).length === 1,
    `E OK: exactly one parked decision for the keyed run`);
  const sig = cli(["signal", "idem-e1", "proceed", JSON.stringify({ answer: "approve" }), "--state-dir", sd]);
  check(sig.rc === 0, `E OK: signal approve accepted (rc ${sig.rc} ${sig.err.trim()})`);
  drive(sd);
  check(latestEntry(sd, "idem-e1").status === "done" && counter(sd) === 1,
    `E OK: approved run completes exactly once (counter ${counter(sd)})`);
}

// ---------------------------------------------------------------- F. concurrent duplicates
{
  const sd = stateDirFor("f-concurrent");
  const args = submitArgs(sd, null, "exec", ["--idempotency-key", "key-f"]);
  const [r1, r2] = await Promise.all([cliAsync(args), cliAsync(args)]);
  check(r1.rc === 0 && r2.rc === 0 && runIdOf(r1.out) !== null &&
    runIdOf(r1.out) === runIdOf(r2.out) && queueEntries(sd).length === 1 &&
    (r1.out.includes("idempotent duplicate") !== r2.out.includes("idempotent duplicate")),
    `F OK: concurrent same-key submits create one run; one wins, one is the named duplicate (${runIdOf(r1.out)} / ${runIdOf(r2.out)})`);
  drive(sd);
  check(counter(sd) === 1, `F OK: the concurrent run executes once (counter ${counter(sd)})`);
}

// ---------------------------------------------------------------- G. --wait duplicate
{
  const sd = stateDirFor("g-wait");
  const w1 = submit(sd, "idem-g1", "exec", ["--idempotency-key", "key-g", "--wait"]);
  check(w1.rc === 0 && w1.out.includes('"count": "count=1"') && counter(sd) === 1,
    `G OK: first --wait submit runs to done (rc ${w1.rc} ${w1.err.trim()})`);
  const w2 = submit(sd, "idem-g1", "exec", ["--idempotency-key", "key-g", "--wait"]);
  check(w2.rc === 0 && w2.out.includes("idempotent duplicate") &&
    w2.out.includes('"count": "count=1"') && counter(sd) === 1 && queueEntries(sd).length === 1,
    `G OK: duplicate --wait returns the same result without re-executing`);
}

console.log(FAILURES.length ? `\n${FAILURES.length} FAILURES of ${checks} checks` : `\nPASS (${checks} checks)`);
process.exit(FAILURES.length ? 1 : 0);
