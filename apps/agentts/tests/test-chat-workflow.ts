#!/usr/bin/env bun
/**
 * Workflow-from-chat (backlog slice 7, Dec 22, 2026): a structured
 * chat instruction compiles deterministically (no LLM) to a
 * content-addressed durable workflow with a gated first run —
 * `agentts from-chat '<instruction-json>'` / Host.fromChat, the
 * compiler in src/chat-workflow.ts.
 *
 * What this proves:
 *   A. Compiler: same instruction (any key order) => same hash +
 *      byte-identical source; defaults normalize; a changed step
 *      is a different hash; hostile strings are JSON-escaped data,
 *      never syntax.
 *   B. Gated first run: chat-born run queues with provenance,
 *      source + manifest materialize content-addressed, drive
 *      suspends at chat-approve with NO step trap dispatched,
 *      wrong-name / off-options signals refused named, approve
 *      records the approval, resume runs the steps and suspends
 *      again at the step gate, inbox resume completes it.
 *   C. Approved variant: the same instruction re-submitted in a
 *      fresh Host is ungated (no chat-approve trap), same hash,
 *      content-addressed files byte-unchanged.
 *   D. Reject: fails named with no step executed, no approval
 *      recorded, re-submission gated again.
 *   E. Hostile refusals, named, nothing enqueued / no new files:
 *      code step kind, shell-string exec, unknown fields, empty
 *      steps, duplicate options, negative sleep, empty title,
 *      duplicate/invalid --as, tampered source, corrupt approval
 *      record; hostile title/question run end to end as data.
 *   F. CLI cross-process: from-chat (direct adapter, real exec),
 *      queue run suspends, inbox names chat-approve, signal
 *      approve, queue run completes, result carries the exec
 *      stdout; CLI refusals named.
 *
 *   DURABLETS_HOST=<built C host> bun tests/test-chat-workflow.ts
 *   (run.sh sets DURABLETS_HOST.) Exit 0 on PASS, 1 on any mismatch.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { Host, HostRefusalError } from "../src/host";
import {
  chatWorkflowHash,
  compileChatWorkflow,
  validateChatInstruction,
} from "../src/chat-workflow";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";

const WORKDIR = process.env.CHAT_WORKFLOW_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "chat-workflow-"));
fs.mkdirSync(WORKDIR, { recursive: true });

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

function stateDirFor(name: string): string {
  const sd = path.join(WORKDIR, name);
  fs.mkdirSync(sd, { recursive: true });
  return sd;
}

function cli(args: string[]): { rc: number; out: string; err: string } {
  const r = spawnSync(BUN, [path.join(ROOT, "src", "cli.ts"), ...args], {
    encoding: "utf8",
    env: { ...process.env, AGENTTS_WORKER_SERVER: "http://127.0.0.1:9" },
  });
  return { rc: r.status ?? 1, out: r.stdout ?? "", err: r.stderr ?? "" };
}

async function refusal(fn: () => unknown): Promise<string> {
  try {
    await fn();
    return "";
  } catch (e) {
    return e instanceof HostRefusalError ? e.message : `WRONG ERROR TYPE: ${e}`;
  }
}

const INSTRUCTION = {
  title: "ship check",
  steps: [
    { kind: "decide", question: "ship it?", options: ["ship", "hold"] },
    { kind: "gate", question: "proceed?", options: ["yes", "no"] },
    { kind: "sleep", ms: 1000 },
  ],
};

function shipDecide(host: Host): void {
  host.setCanned("decide", () => ({ value: { choice: "ship", confidence: 0.9 } }));
}

function trapTypes(host: Host, runId: string): string[] {
  return host.journal(runId).filter((e) => e.event === "trap").map((e) => e.type);
}

// ---------------------------------------------------------------- A. compiler
{
  const a = validateChatInstruction(INSTRUCTION);
  const reordered = validateChatInstruction({
    steps: [
      { options: ["ship", "hold"], question: "ship it?", kind: "decide" },
      { options: ["yes", "no"], question: "proceed?", kind: "gate" },
      { ms: 1000, kind: "sleep" },
    ],
    title: "ship check",
  });
  check(chatWorkflowHash(a) === chatWorkflowHash(reordered),
    "A HASH OK: key order in the chat message does not change the content address");
  const src1 = compileChatWorkflow(a, { importPath: "../../src/agentts", gated: true });
  const src2 = compileChatWorkflow(reordered, { importPath: "../../src/agentts", gated: true });
  check(src1 === src2 && src1.includes('signal: "chat-approve"'),
    "A COMPILE OK: deterministic byte-identical gated source with the chat-approve gate");
  const changed = validateChatInstruction({
    title: "ship check",
    steps: [{ kind: "sleep", ms: 2000 }],
  });
  check(chatWorkflowHash(changed) !== chatWorkflowHash(a),
    "A CHANGED OK: a changed step is a different workflow hash");
  const gateDefault = validateChatInstruction({ title: "t", steps: [{ kind: "gate", question: "q?" }] });
  const gateExplicit = validateChatInstruction({
    title: "t",
    steps: [{ kind: "gate", question: "q?", options: ["approve", "reject"] }],
  });
  check(chatWorkflowHash(gateDefault) === chatWorkflowHash(gateExplicit),
    "A NORMALIZE OK: gate default options normalize to the explicit form");
  const hostile = validateChatInstruction({
    title: 'x"; evil();// ${boom} */',
    steps: [{ kind: "decide", question: 'q"\\\n`tick` ${x}', options: ["a", "b"] }],
  });
  const hostileSrc = compileChatWorkflow(hostile, { importPath: "../../src/agentts", gated: true });
  check(!hostileSrc.includes('evil();//') || hostileSrc.includes(JSON.stringify(hostile.title)),
    "A ESCAPE OK: hostile title reaches the source only as a JSON string literal");
  check(hostileSrc.split("\n").every((l) => !l.trimStart().startsWith("evil")),
    "A NO INJECTION OK: no injected statement line in the compiled source");
}

// ---------------------------------------------------------------- B/C. gated first run, then approved
{
  const sd = stateDirFor("main");
  const host = new Host({ stateDir: sd });
  shipDecide(host);
  const created = host.fromChat(INSTRUCTION, { as: "chat-1" });
  check(created.gatedFirstRun && created.status === "queued" && created.steps === 3 &&
    /^[0-9a-f]{64}$/.test(created.hash),
    `B CREATED OK: gated first run queued with content hash (got ${JSON.stringify(created)})`);
  check(fs.existsSync(created.workflowPath) && created.workflowPath.endsWith(`${created.hash}.ts`) &&
    fs.existsSync(created.manifestPath),
    "B MATERIALIZED OK: source + manifest content-addressed under chat-workflows/");
  const manifest = JSON.parse(fs.readFileSync(created.manifestPath, "utf8"));
  check(manifest.hash === created.hash && manifest.instruction.title === "ship check" &&
    manifest.gatedSourceSha256 === createHash("sha256").update(fs.readFileSync(created.workflowPath)).digest("hex"),
    "B MANIFEST OK: manifest names the instruction and the gated source hash");
  const entry = host.readQueue().find((e) => e.runId === "chat-1");
  check(entry?.chatWorkflow?.hash === created.hash && entry?.chatWorkflow?.gated === true,
    "B PROVENANCE OK: queue entry carries chatWorkflow {hash,title,gated}");

  const host2 = new Host({ stateDir: sd });
  shipDecide(host2);
  await host2.runQueue();
  const held = host2.result("chat-1");
  const pending = host2.pendingSignal("chat-1");
  check(held.status === "held" && pending?.name === "chat-approve" &&
    JSON.stringify(pending?.options) === JSON.stringify(["approve", "reject"]) &&
    (pending?.question ?? "").includes("ship check"),
    `B SUSPENDS OK: first run held at chat-approve naming the steps (got ${held.status} ${pending?.name})`);
  check(JSON.stringify(trapTypes(host2, "chat-1")) === JSON.stringify(["gate"]),
    `B NO STEP OK: no step trap dispatched before approval (traps ${trapTypes(host2, "chat-1").join(",")})`);
  const inbox = host2.parkedInbox();
  check(inbox.some((p) => p.runId === "chat-1" && p.signal === "chat-approve"),
    "B INBOX OK: parked-decision inbox lists the chat-approve gate");

  const wrongName = await refusal(() => host2.signalRun("chat-1", "chat-gate-1", { answer: "approve" }));
  check(wrongName.includes('waiting for signal "chat-approve"'),
    `B WRONG NAME OK: wrong signal refused named (${wrongName.slice(0, 80)})`);
  const offOptions = await refusal(() => host2.signalRun("chat-1", "chat-approve", { answer: "maybe" }));
  check(offOptions.includes("not one of the declared options"),
    "B OFF OPTIONS OK: off-options approval refused named");
  check(host2.result("chat-1").status === "held", "B STILL HELD OK: refusals queued nothing, run still held");

  const host3 = new Host({ stateDir: sd });
  shipDecide(host3);
  host3.signalRun("chat-1", "chat-approve", { answer: "approve" });
  const approvalPath = path.join(sd, "chat-workflows", `${created.hash}.approval.json`);
  check(fs.existsSync(approvalPath) &&
    JSON.parse(fs.readFileSync(approvalPath, "utf8")).runId === "chat-1" &&
    host3.journal("chat-1").some((e) => e.event === "chat-workflow-approved"),
    "B APPROVED OK: approval recorded for the hash + journaled");
  await host3.runQueue();
  const stepPending = host3.pendingSignal("chat-1");
  check(host3.result("chat-1").status === "held" && stepPending?.name === "chat-gate-1",
    `B RESUMES OK: approved run executed decide and suspends at the step gate (got ${stepPending?.name})`);

  const host4 = new Host({ stateDir: sd });
  shipDecide(host4);
  host4.resumeParked("chat-1", { answer: "yes" });
  await host4.runQueue();
  const done = host4.result("chat-1");
  const out = done.output as any;
  check(done.status === "done" && out?.title === "ship check" && out?.hash === created.hash &&
    out?.gatedFirstRun === true && out?.steps?.[0]?.choice === "ship" &&
    out?.steps?.[1]?.answer === "yes" && out?.steps?.[2]?.kind === "sleep",
    `B DONE OK: chat-born workflow completed with step results (got ${JSON.stringify(out)})`);

  // C. Approved variant, fresh Host, same instruction.
  const gatedBytes = fs.readFileSync(created.workflowPath);
  const host5 = new Host({ stateDir: sd });
  shipDecide(host5);
  const second = host5.fromChat(INSTRUCTION, { as: "chat-2" });
  check(second.hash === created.hash && second.gatedFirstRun === false &&
    second.workflowPath.endsWith(`${created.hash}.approved.ts`),
    `C UNGATED OK: same hash, approved variant after first-run approval (got ${JSON.stringify(second)})`);
  check(fs.readFileSync(created.workflowPath).equals(gatedBytes),
    "C CONTENT-ADDRESSED OK: gated source byte-unchanged by the second submission");
  await host5.runQueue();
  check(host5.pendingSignal("chat-2")?.name === "chat-gate-1" &&
    !host5.journal("chat-2").some((e) => e.event === "trap" && e.arg?.signal === "chat-approve"),
    "C NO GATE OK: approved run dispatched steps with no chat-approve trap");
  const host6 = new Host({ stateDir: sd });
  shipDecide(host6);
  host6.resumeParked("chat-2", { answer: "yes" });
  await host6.runQueue();
  check(host6.result("chat-2").status === "done" &&
    (host6.result("chat-2").output as any)?.gatedFirstRun === false,
    "C DONE OK: approved-variant run completed ungated");
}

// ---------------------------------------------------------------- D. reject
{
  const sd = stateDirFor("reject");
  const host = new Host({ stateDir: sd });
  shipDecide(host);
  const created = host.fromChat(
    { title: "reject me", steps: [{ kind: "sleep", ms: 1 }] },
    { as: "chat-reject" },
  );
  await host.runQueue();
  check(host.pendingSignal("chat-reject")?.name === "chat-approve",
    "D HELD OK: reject-case first run held at chat-approve");
  const host2 = new Host({ stateDir: sd });
  host2.signalRun("chat-reject", "chat-approve", { answer: "reject" });
  await host2.runQueue();
  const res = host2.result("chat-reject");
  check(res.status === "failed" && (res.error ?? "").includes("rejected") &&
    (res.error ?? "").includes("no step executed"),
    `D REJECTED OK: reject fails named, no step executed (got ${res.status} ${res.error})`);
  check(!fs.existsSync(path.join(sd, "chat-workflows", `${created.hash}.approval.json`)),
    "D NO APPROVAL OK: reject recorded no approval");
  const again = host2.fromChat(
    { title: "reject me", steps: [{ kind: "sleep", ms: 1 }] },
    { as: "chat-reject-2" },
  );
  check(again.gatedFirstRun === true, "D RE-GATED OK: re-submission after reject is gated again");
}

// ---------------------------------------------------------------- E. hostile
{
  const sd = stateDirFor("main");
  const host = new Host({ stateDir: sd });
  const queueLen = () => host.readQueue().length;
  const chatFiles = () =>
    fs.existsSync(path.join(sd, "chat-workflows"))
      ? fs.readdirSync(path.join(sd, "chat-workflows")).length
      : 0;
  const beforeQ = queueLen();
  const beforeF = chatFiles();

  const cases: [string, unknown, string][] = [
    ["code step", { title: "x", steps: [{ kind: "code", source: "evil()" }] }, "not a chat step kind"],
    ["job step", { title: "x", steps: [{ kind: "job", spec: "s" }] }, "not a chat step kind"],
    ["shell exec", { title: "x", steps: [{ kind: "exec", cmd: "echo hi; rm -rf /" }] }, "never a shell string"],
    ["unknown field", { title: "x", steps: [{ kind: "sleep", ms: 1, evil: true }] }, "unknown field"],
    ["unknown top field", { title: "x", steps: [{ kind: "sleep", ms: 1 }], run: "now" }, "unknown field"],
    ["empty steps", { title: "x", steps: [] }, "steps must be"],
    ["dup options", { title: "x", steps: [{ kind: "decide", question: "q", options: ["a", "a"] }] }, "duplicate options"],
    ["one option", { title: "x", steps: [{ kind: "decide", question: "q", options: ["a"] }] }, "options"],
    ["negative sleep", { title: "x", steps: [{ kind: "sleep", ms: -1 }] }, "steps[0].ms"],
    ["empty title", { title: "  ", steps: [{ kind: "sleep", ms: 1 }] }, "title must be"],
    ["not object", "run the thing", "instruction must be"],
    ["exec args not strings", { title: "x", steps: [{ kind: "exec", cmd: "echo", args: [42] }] }, "args[0]"],
  ];
  for (const [name, instruction, needle] of cases) {
    const msg = await refusal(() => host.fromChat(instruction, { as: `hostile-${name.replace(/\W+/g, "-")}` }));
    check(msg.includes(needle), `E ${name.toUpperCase()} OK: refused named (${msg.slice(0, 90)})`);
  }
  const dup = await refusal(() => host.fromChat(INSTRUCTION, { as: "chat-1" }));
  check(dup.includes("already exists"), `E DUP AS OK: duplicate run id refused named (${dup.slice(0, 80)})`);
  const badAs = await refusal(() => host.fromChat(INSTRUCTION, { as: "a/b" }));
  check(badAs.includes("not a valid run id"), "E BAD AS OK: slash in --as refused named");
  check(queueLen() === beforeQ && chatFiles() === beforeF,
    `E NOTHING WRITTEN OK: refusals enqueued nothing and wrote no files (queue ${beforeQ}->${queueLen()}, files ${beforeF}->${chatFiles()})`);

  // Tampered content-addressed source fails closed.
  const sd2 = stateDirFor("tamper");
  const th = new Host({ stateDir: sd2 });
  const t = th.fromChat({ title: "tamper", steps: [{ kind: "sleep", ms: 1 }] }, { as: "tamper-1" });
  const orig = fs.readFileSync(t.workflowPath, "utf8");
  fs.writeFileSync(t.workflowPath, `${orig}\n// tampered\n`);
  const tampered = await refusal(() =>
    th.fromChat({ title: "tamper", steps: [{ kind: "sleep", ms: 1 }] }, { as: "tamper-2" }));
  check(tampered.includes("tampered") && th.readQueue().length === 1,
    `E TAMPER OK: tampered source refused named, nothing enqueued (${tampered.slice(0, 90)})`);
  fs.writeFileSync(t.workflowPath, orig);

  // Corrupt approval record fails closed (never trusted, never
  // silently treated as gated-or-approved).
  const sd3 = stateDirFor("corrupt-approval");
  const instruction = { title: "corrupt", steps: [{ kind: "sleep", ms: 1 }] };
  const hash = chatWorkflowHash(validateChatInstruction(instruction));
  fs.mkdirSync(path.join(sd3, "chat-workflows"), { recursive: true });
  fs.writeFileSync(path.join(sd3, "chat-workflows", `${hash}.approval.json`), "{not json");
  const ch = new Host({ stateDir: sd3 });
  const corrupt = await refusal(() => ch.fromChat(instruction, { as: "corrupt-1" }));
  check(corrupt.includes("approval record") && ch.readQueue().length === 0,
    `E CORRUPT APPROVAL OK: corrupt approval refused named, nothing enqueued (${corrupt.slice(0, 90)})`);

  // Hostile strings end to end: data, not syntax.
  const sd4 = stateDirFor("injection");
  const ih = new Host({ stateDir: sd4 });
  ih.setCanned("decide", () => ({ value: { choice: "a", confidence: 0.5 } }));
  const hostileTitle = 'x"; evil();// ${boom} */';
  ih.fromChat(
    { title: hostileTitle, steps: [{ kind: "decide", question: 'q"\\\n`tick`', options: ["a", "b"] }] },
    { as: "inject-1" },
  );
  await ih.runQueue();
  ih.signalRun("inject-1", "chat-approve", { answer: "approve" });
  const ih2 = new Host({ stateDir: sd4 });
  ih2.setCanned("decide", () => ({ value: { choice: "a", confidence: 0.5 } }));
  await ih2.runQueue();
  const ires = ih2.result("inject-1");
  check(ires.status === "done" && (ires.output as any)?.title === hostileTitle,
    `E INJECTION OK: hostile title/question compiled as data and ran (got ${ires.status})`);
}

// ---------------------------------------------------------------- F. CLI cross-process
{
  const sd = stateDirFor("cli");
  const instruction = JSON.stringify({
    title: "cli chat",
    steps: [
      { kind: "exec", cmd: "echo", args: ["chat-cli-hello"] },
      { kind: "sleep", ms: 10 },
    ],
  });
  const created = cli(["from-chat", instruction, "--as", "cli-chat", "--adapter", "direct", "--state-dir", sd]);
  let createdJson: any = null;
  try { createdJson = JSON.parse(created.out); } catch { /* checked below */ }
  check(created.rc === 0 && createdJson?.runId === "cli-chat" && createdJson?.gatedFirstRun === true &&
    typeof createdJson?.hash === "string",
    `F CLI CREATE OK: agentts from-chat queued the gated first run (rc ${created.rc}, err ${created.err.slice(0, 120)})`);
  const drive1 = cli(["queue", "run", "--adapter", "direct", "--state-dir", sd]);
  check(drive1.rc === 0 && drive1.out.includes("held cli-chat"),
    `F CLI SUSPENDS OK: queue run held at the first-run gate (rc ${drive1.rc}, out ${drive1.out.slice(0, 120)})`);
  const inbox = cli(["inbox", "--json", "--state-dir", sd]);
  check(inbox.rc === 2 && inbox.out.includes("chat-approve") && inbox.out.includes("cli-chat"),
    `F CLI INBOX OK: inbox names the chat-approve decision, exit 2 (rc ${inbox.rc})`);
  const approve = cli(["signal", "cli-chat", "chat-approve", '{"answer":"approve"}', "--state-dir", sd]);
  check(approve.rc === 0, `F CLI APPROVE OK: signal approve delivered (rc ${approve.rc})`);
  const drive2 = cli(["queue", "run", "--adapter", "direct", "--state-dir", sd]);
  check(drive2.rc === 0 && drive2.out.includes("done cli-chat"),
    `F CLI DONE OK: resumed run completed (rc ${drive2.rc}, out ${drive2.out.slice(0, 120)})`);
  const result = cli(["result", "cli-chat", "--state-dir", sd]);
  check(result.rc === 0 && result.out.includes("chat-cli-hello") && result.out.includes('"gatedFirstRun": true'),
    `F CLI RESULT OK: real exec stdout in the chat-born result (rc ${result.rc})`);
  const second = cli(["from-chat", instruction, "--as", "cli-chat-2", "--adapter", "direct", "--state-dir", sd]);
  check(second.rc === 0 && second.out.includes('"gatedFirstRun": false'),
    `F CLI UNGATED OK: second CLI submission ungated after approval (rc ${second.rc})`);
  cli(["queue", "run", "--adapter", "direct", "--state-dir", sd]);
  const result2 = cli(["result", "cli-chat-2", "--state-dir", sd]);
  check(result2.rc === 0 && result2.out.includes("chat-cli-hello"),
    "F CLI SECOND DONE OK: approved variant ran to completion cross-process");

  const badJson = cli(["from-chat", "{nope", "--state-dir", sd]);
  check(badJson.rc === 1 && badJson.err.includes("not valid JSON"),
    `F CLI BAD JSON OK: invalid instruction JSON refused named (rc ${badJson.rc})`);
  const badKind = cli([
    "from-chat",
    JSON.stringify({ title: "x", steps: [{ kind: "code", source: "evil()" }] }),
    "--state-dir", sd,
  ]);
  check(badKind.rc === 1 && badKind.err.includes("REFUSED") && badKind.err.includes("not a chat step kind"),
    `F CLI BAD KIND OK: code step refused named via CLI (rc ${badKind.rc})`);
  const noSource = cli(["from-chat", "--state-dir", sd]);
  check(noSource.rc === 1 && noSource.err.includes("exactly one instruction source"),
    `F CLI NO SOURCE OK: missing instruction refused named (rc ${noSource.rc})`);
}

// ---------------------------------------------------------------- verdict
if (FAILURES.length) {
  console.log(`\nFAIL chat-workflow (${FAILURES.length} failures of ${checks} checks)`);
  process.exit(1);
}
console.log(`\nPASS chat-workflow (${checks} OK: deterministic compiler + content hash, gated first run suspends at chat-approve with no step dispatched then resumes through step gate to done, approved variant ungated same hash, reject fails named and re-gates, hostile instructions/tamper/corrupt approval refused named with nothing enqueued, injection strings run as data, CLI from-chat/inbox/signal/result cross-process with real exec)`);
