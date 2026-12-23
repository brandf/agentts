#!/usr/bin/env bun
/**
 * Reusable versioned workflows (next-slices 2026-12-23
 * slice 7): publish under an immutable pinned ref
 * name@version, call/submit by that ref across repos with
 * typed inputs/outputs.
 *
 *   A. Publish + list + show + submit pinned ref (default
 *      registry): runs exactly the published source, query
 *      names the ref provenance, idempotent re-publish,
 *      different source/schemas under the same tag refused
 *      named (immutable).
 *   B. Across repos: shared --registry-dir, publish from
 *      one state dir, submit+drive from another; the
 *      original source file deleted afterwards — the
 *      snapshot still runs. In-workflow sync ref child
 *      resolves against the recorded shared registry.
 *   C. Unpinned/hostile: bare name, @latest, garbage,
 *      traversal, bad version, unknown name/version,
 *      duplicated/missing flags, --ref+path conflict, --ref
 *      on a wrong verb, garbage/oversize/uncompilable
 *      declared schemas, missing publish file — refused
 *      named, nothing enqueued, registry unchanged.
 *   D. Typed contract: declared input schema mismatch
 *      refused at submit (nothing enqueued); declared
 *      output schema mismatch settles FAILED named
 *      (journal event + queue error), never silent done;
 *      in-contract run settles done.
 *   E. In-workflow calls: sync ref child, declared-input
 *      mismatch + unknown ref caught named at the call
 *      site (no child started), detached ref child,
 *      fanout over a ref, unpinned ref literal refused at
 *      extraction/submit.
 *   F. Namespace scoping: a ref published in one namespace
 *      is unknown in another, runs in its own.
 *   G. Cross-shift: publish + submit, driver SIGKILLed
 *      mid-exec, restart completes exactly once; registry
 *      survives the kill.
 *   H. Corrupt manifest + tampered snapshot refuse named
 *      (fail closed, never silently empty/different code).
 *   I. Host-direct refusals + idempotency: same key + same
 *      ref duplicates, same key + different version
 *      conflicts named.
 *
 *   WORKFLOW_REFS_WORKDIR=<dir> bun tests/test-workflow-refs.ts
 *   Exit 0 on PASS, 1 on any mismatch.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { Host, WorkflowRefRefusal } from "../src/host";
import { parseWorkflowRef } from "../src/workflow-refs";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-workflow-refs.ts");
const PARENT = path.join(ROOT, "tests", "workflows", "workflow-workflow-refs-parent.ts");
const WORKDIR =
  process.env.WORKFLOW_REFS_WORKDIR ||
  fs.mkdtempSync(path.join(os.tmpdir(), "workflow-refs-"));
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
const sleep = (ms: number): Promise<void> => Bun.sleep(ms);

function cli(args: string[]): { rc: number; out: string; err: string } {
  const r = spawnSync(BUN, [path.join(ROOT, "src", "cli.ts"), ...args], {
    encoding: "utf8",
    env: { ...process.env, AGENTTS_WORKER_SERVER: "http://127.0.0.1:9" },
  });
  return { rc: r.status ?? 1, out: r.stdout ?? "", err: r.stderr ?? "" };
}
function cliAsync(args: string[]) {
  const p = spawn(BUN, [path.join(ROOT, "src", "cli.ts"), ...args], {
    env: { ...process.env, AGENTTS_WORKER_SERVER: "http://127.0.0.1:9" },
    detached: true,
  });
  let out = "";
  let err = "";
  p.stdout.on("data", (d) => (out += d));
  p.stderr.on("data", (d) => (err += d));
  const done = new Promise<{ rc: number; out: string; err: string }>((resolve) => {
    p.on("close", (rc) => resolve({ rc: rc ?? 1, out, err }));
  });
  return { done, pid: p.pid ?? -1 };
}
function stateDirFor(name: string): string {
  const d = path.join(WORKDIR, name);
  fs.mkdirSync(d, { recursive: true });
  return d;
}
function queueCount(sd: string): number {
  const p = path.join(sd, "queue.json");
  if (!fs.existsSync(p)) return 0;
  return JSON.parse(fs.readFileSync(p, "utf8")).length;
}
function latestEntry(sd: string, runId: string): any {
  const q = JSON.parse(fs.readFileSync(path.join(sd, "queue.json"), "utf8"));
  return [...q].reverse().find((e: any) => e.runId === runId);
}
function counterLines(file: string): string[] {
  return fs.existsSync(file)
    ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean)
    : [];
}
const count = (lines: string[], label: string): number =>
  lines.filter((l) => l === label).length;
function journalEvents(sd: string, runId: string): any[] {
  const dir = path.join(sd, "journals");
  if (!fs.existsSync(dir)) return [];
  const f = fs.readdirSync(dir).find((n) => n.includes(runId) && n.endsWith(".journal"));
  if (!f) return [];
  const out: any[] = [];
  for (const line of fs.readFileSync(path.join(dir, f), "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      /* torn line */
    }
  }
  return out;
}
const drive = (sd: string, extra: string[] = []) =>
  cli(["queue", "run", "--adapter", "direct", "--state-dir", sd, ...extra]);
const echoInput = (cf: string, label: string, n: number) =>
  JSON.stringify({ mode: "echo", counterFile: cf, label, n });
const INPUT_SCHEMA = JSON.stringify({
  type: "object",
  required: ["n"],
  properties: { n: { type: "number", minimum: 0 } },
});
const OUTPUT_SCHEMA = JSON.stringify({
  type: "object",
  required: ["doubled"],
  properties: { doubled: { type: "number", minimum: 10 } },
});

// ---------------------------------------------------------------- A
const sdA = stateDirFor("basic");
const cfA = path.join(sdA, "counter.txt");
{
  const pub = cli(["workflow", "publish", "echo@1.0.0", WORKFLOW, "--state-dir", sdA]);
  check(pub.rc === 0 && /published: echo@1\.0\.0/.test(pub.out),
    `A OK: publish echo@1.0.0 (${pub.out.trim().split("\n")[0]})`);
  const list = cli(["workflow", "list", "--state-dir", sdA]);
  check(list.rc === 0 && /echo@1\.0\.0 hash=/.test(list.out), "A OK: list names the published ref");
  const show = cli(["workflow", "show", "echo@1.0.0", "--state-dir", sdA]);
  const shown = show.rc === 0 ? JSON.parse(show.out) : {};
  check(shown.ref === "echo@1.0.0" && shown.inputType === "WorkflowRefInput" &&
      shown.outputType === "WorkflowRefResult" && /^[0-9a-f]{64}$/.test(shown.hash ?? ""),
    "A OK: show carries ref + extracted contract + closure hash");
  const sub = cli(["run", "--ref", "echo@1.0.0", "--run-id", "a1", "--adapter", "direct",
    "--input", echoInput(cfA, "a-one", 3), "--state-dir", sdA]);
  check(sub.rc === 0 && /RUN a1/.test(sub.out) && /workflow ref: echo@1\.0\.0 \(pinned\)/.test(sub.out),
    "A OK: submit by pinned ref named");
  check(latestEntry(sdA, "a1")?.workflowRef?.ref === "echo@1.0.0",
    "A OK: ref provenance recorded on the queue entry");
  const q = cli(["query", "a1", "--state-dir", sdA]);
  check(q.rc === 0 && JSON.parse(q.out).workflowRef?.ref === "echo@1.0.0",
    "A OK: query names the workflow ref");
  check(drive(sdA).rc === 0 && latestEntry(sdA, "a1")?.status === "done",
    "A OK: pinned ref run drives to done");
  const res = cli(["result", "a1", "--state-dir", sdA]);
  check(res.rc === 0 && JSON.parse(res.out).value === "a-one:3" && JSON.parse(res.out).doubled === 6,
    "A OK: result is the published workflow's output");
  check(count(counterLines(cfA), "a-one") === 1, "A OK: published source ran exactly once");

  const again = cli(["workflow", "publish", "echo@1.0.0", WORKFLOW, "--state-dir", sdA]);
  check(again.rc === 0 && /already published: echo@1\.0\.0/.test(again.out),
    "A OK: identical re-publish is idempotent, named");

  // Different source under the same tag: refused, tag intact.
  const altDir = stateDirFor("alt-src");
  const alt = path.join(altDir, "alt.ts");
  fs.writeFileSync(alt, fs.readFileSync(WORKFLOW, "utf8")
    .replace('"../../src/agentts"', JSON.stringify(path.join(ROOT, "src", "agentts")))
    .replace('`${input.label}:${input.n}`', '`${input.label}:ALT${input.n}`'));
  const conflict = cli(["workflow", "publish", "echo@1.0.0", alt, "--state-dir", sdA]);
  check(conflict.rc === 1 && /already published with different source/.test(conflict.err) &&
      /immutable/.test(conflict.err),
    `A OK: different source under same tag refused named (${conflict.err.trim().slice(0, 90)})`);
  const schemaConflict = cli(["workflow", "publish", "echo@1.0.0", WORKFLOW,
    "--input-schema", INPUT_SCHEMA, "--state-dir", sdA]);
  check(schemaConflict.rc === 1 && /different declared schemas/.test(schemaConflict.err),
    "A OK: different declared schemas under same tag refused named");
  const sub2 = cli(["run", "--ref", "echo@1.0.0", "--run-id", "a2", "--adapter", "direct",
    "--input", echoInput(cfA, "a-two", 1), "--state-dir", sdA]);
  check(sub2.rc === 0 && drive(sdA).rc === 0 &&
      JSON.parse(cli(["result", "a2", "--state-dir", sdA]).out).value === "a-two:1",
    "A OK: tag still runs the originally published source after refused re-publishes");
}

// ---------------------------------------------------------------- B
const registryB = path.join(WORKDIR, "shared-registry");
const sdB1 = stateDirFor("repo-one");
const sdB2 = stateDirFor("repo-two");
const cfB = path.join(sdB2, "counter.txt");
{
  // Publish from a temp copy in "repo one", then delete it:
  // the registry snapshot is the source, not a pointer.
  const srcDir = stateDirFor("repo-one-src");
  const src = path.join(srcDir, "echo.ts");
  fs.writeFileSync(src, fs.readFileSync(WORKFLOW, "utf8")
    .replace('"../../src/agentts"', JSON.stringify(path.join(ROOT, "src", "agentts"))));
  const pub = cli(["workflow", "publish", "echo@1.0.0", src,
    "--input-schema", INPUT_SCHEMA, "--registry-dir", registryB, "--state-dir", sdB1]);
  check(pub.rc === 0 && /published: echo@1\.0\.0/.test(pub.out),
    "B OK: publish into shared registry from repo one");
  fs.rmSync(src);
  const sub = cli(["run", "--ref", "echo@1.0.0", "--run-id", "b1", "--adapter", "direct",
    "--input", echoInput(cfB, "b-one", 4), "--registry-dir", registryB, "--state-dir", sdB2]);
  check(sub.rc === 0, `B OK: submit by ref from repo two (source file deleted) (${sub.err.trim().slice(0, 90)})`);
  check(latestEntry(sdB2, "b1")?.workflowRegistryDir === registryB,
    "B OK: shared registry recorded on the run");
  check(drive(sdB2).rc === 0 && latestEntry(sdB2, "b1")?.status === "done" &&
      JSON.parse(cli(["result", "b1", "--state-dir", sdB2]).out).doubled === 8,
    "B OK: cross-repo pinned ref run completes from the snapshot");

  // In-workflow sync ref child against the recorded registry.
  const parentSub = cli(["run", PARENT, "--run-id", "b-parent", "--adapter", "direct",
    "--input", JSON.stringify({ mode: "sync-ref", counterFile: cfB, label: "b-child", n: 5 }),
    "--registry-dir", registryB, "--state-dir", sdB2]);
  check(parentSub.rc === 0 && drive(sdB2).rc === 0 &&
      latestEntry(sdB2, "b-parent")?.status === "done",
    `B OK: parent with recorded shared registry drives (${parentSub.err.trim().slice(0, 90)})`);
  const parentRes = JSON.parse(cli(["result", "b-parent", "--state-dir", sdB2]).out);
  check(parentRes.value === "b-child:5" && parentRes.doubled === 10 &&
      count(counterLines(cfB), "b-child") === 1,
    "B OK: in-workflow ref:echo@1.0.0 child ran exactly once across repos");
}

// ---------------------------------------------------------------- C
{
  const before = queueCount(sdA);
  const cases: Array<[string, string[], RegExp]> = [
    ["bare name", ["run", "--ref", "echo", "--input", echoInput(cfA, "x", 1), "--state-dir", sdA], /unpinned/],
    ["@latest", ["run", "--ref", "echo@latest", "--input", echoInput(cfA, "x", 1), "--state-dir", sdA], /unpinned/],
    ["traversal", ["run", "--ref", "../echo@1.0.0", "--input", echoInput(cfA, "x", 1), "--state-dir", sdA], /invalid/],
    ["dot name", ["run", "--ref", "echo.ts@1.0.0", "--input", echoInput(cfA, "x", 1), "--state-dir", sdA], /invalid/],
    ["short version", ["run", "--ref", "echo@1.0", "--input", echoInput(cfA, "x", 1), "--state-dir", sdA], /invalid/],
    ["garbage", ["run", "--ref", "!!@##", "--input", echoInput(cfA, "x", 1), "--state-dir", sdA], /invalid/],
    ["unknown name", ["run", "--ref", "missing@1.0.0", "--input", echoInput(cfA, "x", 1), "--state-dir", sdA], /not published/],
    ["unknown version", ["run", "--ref", "echo@9.9.9", "--input", echoInput(cfA, "x", 1), "--state-dir", sdA], /published versions of "echo": 1\.0\.0/],
    ["dup --ref", ["run", "--ref", "echo@1.0.0", "--ref", "echo@1.0.0", "--state-dir", sdA], /given 2 times/],
    ["missing --ref value", ["run", "--ref"], /needs a value/],
    ["ref+path conflict", ["run", WORKFLOW, "--ref", "echo@1.0.0", "--state-dir", sdA], /conflict/],
    ["--ref wrong verb", ["status", "a1", "--ref", "echo@1.0.0", "--state-dir", sdA], /do not apply/],
    ["publish bare", ["workflow", "publish", "echo", WORKFLOW, "--state-dir", sdA], /unpinned/],
    ["publish @latest", ["workflow", "publish", "echo@latest", WORKFLOW, "--state-dir", sdA], /unpinned/],
    ["publish traversal", ["workflow", "publish", "a/../../b@1.0.0", WORKFLOW, "--state-dir", sdA], /invalid/],
    ["publish missing file", ["workflow", "publish", "gone@1.0.0", path.join(sdA, "nope.ts"), "--state-dir", sdA], /does not exist/],
    ["garbage schema", ["workflow", "publish", "echo@3.0.0", WORKFLOW, "--input-schema", "[1,2]", "--state-dir", sdA], /JSON-schema object/],
    ["uncompilable schema", ["workflow", "publish", "echo@3.0.0", WORKFLOW, "--output-schema", JSON.stringify({ $ref: "https://example.invalid/x.json" }), "--state-dir", sdA], /does not compile/],
    ["oversize schema", ["workflow", "publish", "echo@3.0.0", WORKFLOW, "--input-schema", JSON.stringify({ type: "object", description: "x".repeat(40_000) }), "--state-dir", sdA], /over the .* cap/],
    ["schema not json", ["workflow", "publish", "echo@3.0.0", WORKFLOW, "--input-schema", "{nope", "--state-dir", sdA], /not valid JSON/],
    ["unknown workflow subcommand", ["workflow", "delete", "echo@1.0.0", "--state-dir", sdA], /unknown subcommand/],
    ["show unpinned", ["workflow", "show", "echo", "--state-dir", sdA], /unpinned/],
  ];
  for (const [label, args, re] of cases) {
    const r = cli(args);
    check(r.rc === 1 && re.test(r.err), `C OK: ${label} refused named (${(r.err || r.out).trim().slice(0, 90)})`);
  }
  check(queueCount(sdA) === before, "C OK: hostile refs enqueued nothing");
  const list = cli(["workflow", "list", "--json", "--state-dir", sdA]);
  check(JSON.parse(list.out).refs.length === 1, "C OK: registry unchanged by hostile publishes");
  check(count(counterLines(cfA), "x") === 0, "C OK: no hostile ref ran anything");
}

// ---------------------------------------------------------------- D
{
  const pub = cli(["workflow", "publish", "echo@2.0.0", WORKFLOW,
    "--input-schema", INPUT_SCHEMA, "--output-schema", OUTPUT_SCHEMA, "--state-dir", sdA]);
  check(pub.rc === 0 && /declared input schema/.test(pub.out) && /declared output schema/.test(pub.out),
    "D OK: publish with declared typed contract");
  const before = queueCount(sdA);
  const badIn = cli(["run", "--ref", "echo@2.0.0", "--run-id", "d-bad-in", "--adapter", "direct",
    "--input", echoInput(cfA, "d-bad", -1), "--state-dir", sdA]);
  check(badIn.rc === 1 && /input does not match the declared input schema for echo@2\.0\.0/.test(badIn.err) &&
      queueCount(sdA) === before,
    "D OK: declared input mismatch refused at submit, nothing enqueued");
  const badOut = cli(["run", "--ref", "echo@2.0.0", "--run-id", "d-bad-out", "--adapter", "direct",
    "--input", echoInput(cfA, "d-small", 3), "--state-dir", sdA]);
  drive(sdA); // queue run exits nonzero when a run settles failed — status is the assertion
  check(badOut.rc === 0, "D OK: in-contract input submits and drives");
  const entry = latestEntry(sdA, "d-bad-out");
  check(entry?.status === "failed" && /echo@2\.0\.0 output mismatch/.test(entry?.error ?? ""),
    `D OK: declared output mismatch settles FAILED named (${entry?.error?.slice(0, 90)})`);
  check(journalEvents(sdA, "d-bad-out").some((e) => e.event === "workflow-ref-output-mismatch"),
    "D OK: output mismatch journaled named");
  const res = cli(["result", "d-bad-out", "--state-dir", sdA]);
  check(res.rc === 1 && /output mismatch/.test(res.err), "D OK: result reports the named failure");
  const good = cli(["run", "--ref", "echo@2.0.0", "--run-id", "d-good", "--adapter", "direct",
    "--input", echoInput(cfA, "d-good", 7), "--state-dir", sdA]);
  drive(sdA);
  check(good.rc === 0 && latestEntry(sdA, "d-good")?.status === "done" &&
      JSON.parse(cli(["result", "d-good", "--state-dir", sdA]).out).doubled === 14,
    "D OK: in-contract output settles done");
}

// ---------------------------------------------------------------- E
{
  const runParent = (runId: string, mode: string, label: string, n = 2) => {
    const sub = cli(["run", PARENT, "--run-id", runId, "--adapter", "direct",
      "--input", JSON.stringify({ mode, counterFile: cfA, label, n }), "--state-dir", sdA]);
    const driven = sub.rc === 0 ? drive(sdA) : sub;
    return { sub, driven, entry: latestEntry(sdA, runId) };
  };
  // sdA's own registry has echo@1.0.0 WITHOUT declared schemas;
  // publish a declared-schema 1.0.0 is impossible (immutable),
  // so bad-input leg uses repo-two's shared registry instead.
  const bad = cli(["run", PARENT, "--run-id", "e-bad", "--adapter", "direct",
    "--input", JSON.stringify({ mode: "sync-ref-bad-input", counterFile: cfB, label: "e-bad", n: 2 }),
    "--registry-dir", registryB, "--state-dir", sdB2]);
  check(bad.rc === 0 && drive(sdB2).rc === 0 && latestEntry(sdB2, "e-bad")?.status === "done",
    "E OK: bad-input parent drives (refusal is catchable)");
  const badRes = JSON.parse(cli(["result", "e-bad", "--state-dir", sdB2]).out);
  check(/caught:WorkflowRefRefusal:.*declared input schema/.test(badRes.value) &&
      count(counterLines(cfB), "e-bad") === 0,
    `E OK: declared-input mismatch caught named, no child started (${badRes.value.slice(0, 90)})`);

  const unknown = runParent("e-unknown", "sync-ref-unknown", "e-unknown");
  const unknownRes = JSON.parse(cli(["result", "e-unknown", "--state-dir", sdA]).out);
  check(unknown.entry?.status === "done" &&
      /caught:WorkflowRefRefusal:.*missing@1\.0\.0 is not published/.test(unknownRes.value),
    "E OK: unknown ref caught named at the call site");

  const detached = runParent("e-detached", "detached-ref", "e-detached", 6);
  check(detached.entry?.status === "done", "E OK: detached ref parent settles");
  const detachedRes = JSON.parse(cli(["result", "e-detached", "--state-dir", sdA]).out);
  drive(sdA);
  const childEntry = latestEntry(sdA, detachedRes.childRunId);
  check(childEntry?.status === "done" && childEntry?.workflowRef?.ref === "echo@1.0.0" &&
      count(counterLines(cfA), "e-detached") === 1,
    "E OK: detached ref child carries provenance and runs exactly once");

  const fan = runParent("e-fanout", "fanout-ref", "e-fan", 0);
  const fanRes = JSON.parse(cli(["result", "e-fanout", "--state-dir", sdA]).out);
  check(fan.entry?.status === "done" && fanRes.value === "e-fan:1+e-fan:2" && fanRes.doubled === 6,
    `E OK: fanout over pinned ref (${fanRes.value})`);

  // Unpinned ref literal: extraction refuses at submit.
  const unpinnedDir = stateDirFor("unpinned-src");
  const unpinned = path.join(unpinnedDir, "parent.ts");
  fs.writeFileSync(unpinned, `
import { run as runChild } from ${JSON.stringify(path.join(ROOT, "src", "agentts"))};
import type { WorkflowRefInput, WorkflowRefResult } from ${JSON.stringify(path.join(ROOT, "tests", "workflows", "workflow-workflow-refs"))};
export interface PIn { counterFile: string }
export interface POut { value: string }
export default function run(input: PIn): POut {
  const child = runChild<WorkflowRefInput, WorkflowRefResult>({
    workflow: "ref:echo@latest",
    input: { mode: "echo", counterFile: input.counterFile, label: "nope", n: 1 },
  });
  return { value: child.value };
}
`);
  const before = queueCount(sdA);
  const unpinnedSub = cli(["run", unpinned, "--run-id", "e-unpinned", "--adapter", "direct",
    "--input", JSON.stringify({ counterFile: cfA }), "--state-dir", sdA]);
  check(unpinnedSub.rc !== 0 && /unpinned/.test(unpinnedSub.err + unpinnedSub.out) &&
      queueCount(sdA) === before,
    `E OK: unpinned ref literal refused named at submit, nothing enqueued (${(unpinnedSub.err || unpinnedSub.out).trim().slice(0, 90)})`);
}

// ---------------------------------------------------------------- F
{
  const add = cli(["namespace", "add", "projx", "--state-dir", sdA]);
  check(add.rc === 0, "F OK: namespace created");
  const pub = cli(["workflow", "publish", "echo@1.0.0", WORKFLOW,
    "--namespace", "projx", "--state-dir", sdA]);
  check(pub.rc === 0, "F OK: publish inside projx (same ref as default, separate registry)");
  const crossList = cli(["workflow", "list", "--json", "--namespace", "projx", "--state-dir", sdA]);
  check(JSON.parse(crossList.out).refs.length === 1, "F OK: projx registry holds its ref");
  const onlyInProj = cli(["workflow", "publish", "only-proj@1.0.0", WORKFLOW,
    "--namespace", "projx", "--state-dir", sdA]);
  check(onlyInProj.rc === 0, "F OK: projx-only ref published");
  const cross = cli(["run", "--ref", "only-proj@1.0.0", "--input", echoInput(cfA, "f-x", 1),
    "--state-dir", sdA]);
  check(cross.rc === 1 && /not published in namespace "default"/.test(cross.err),
    "F OK: another namespace's ref answers like unknown");
  const own = cli(["run", "--ref", "only-proj@1.0.0", "--run-id", "f-own", "--adapter", "direct",
    "--input", echoInput(cfA, "f-own", 2), "--namespace", "projx", "--state-dir", sdA]);
  check(own.rc === 0 && drive(sdA, ["--namespace", "projx"]).rc === 0 &&
      latestEntry(sdA, "f-own")?.status === "done",
    "F OK: ref runs in its own namespace");
}

// ---------------------------------------------------------------- G
{
  const sdG = stateDirFor("kill");
  const cfG = path.join(sdG, "counter.txt");
  const pub = cli(["workflow", "publish", "steps@1.0.0", WORKFLOW, "--state-dir", sdG]);
  check(pub.rc === 0, "G OK: publish steps ref");
  const sub = cli(["run", "--ref", "steps@1.0.0", "--run-id", "g1", "--adapter", "direct",
    "--input", JSON.stringify({ mode: "steps", counterFile: cfG, label: "g", n: 1, slowSec: 30 }),
    "--state-dir", sdG]);
  check(sub.rc === 0, "G OK: submit steps by ref");
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--state-dir", sdG]);
  const deadline = Date.now() + 60_000;
  let saw = false;
  while (Date.now() < deadline) {
    if (counterLines(cfG).includes("b-start")) { saw = true; break; }
    await sleep(50);
  }
  check(saw, "G OK: slow step in flight before SIGKILL");
  try {
    process.kill(-driver.pid, "SIGKILL");
  } catch {
    /* already gone */
  }
  await driver.done;
  const show = cli(["workflow", "show", "steps@1.0.0", "--state-dir", sdG]);
  check(show.rc === 0 && JSON.parse(show.out).ref === "steps@1.0.0",
    "G OK: registry survives driver SIGKILL");
  check(drive(sdG).rc === 0 && latestEntry(sdG, "g1")?.status === "done",
    "G OK: restart completes the ref run");
  const lines = counterLines(cfG);
  check(count(lines, "a") === 1 && count(lines, "b-start") === 1 &&
      count(lines, "b") === 1 && count(lines, "c") === 1,
    `G OK: exactly once across kill/restart (${lines.join(",")})`);
}

// ---------------------------------------------------------------- H
{
  const sdH = stateDirFor("corrupt");
  const registryH = path.join(WORKDIR, "corrupt-registry");
  const pub = cli(["workflow", "publish", "echo@1.0.0", WORKFLOW,
    "--registry-dir", registryH, "--state-dir", sdH]);
  check(pub.rc === 0, "H OK: publish into corrupt-leg registry");
  // Tamper with the snapshot bytes.
  const shown = JSON.parse(cli(["workflow", "show", "echo@1.0.0",
    "--registry-dir", registryH, "--state-dir", sdH]).out);
  fs.appendFileSync(shown.entryPath, "\n// tampered\n");
  const tampered = cli(["run", "--ref", "echo@1.0.0", "--input", echoInput(path.join(sdH, "c.txt"), "h", 1),
    "--registry-dir", registryH, "--state-dir", sdH]);
  check(tampered.rc === 1 && /tampered|hashes to/.test(tampered.err) && queueCount(sdH) === 0,
    `H OK: tampered snapshot refused named, nothing enqueued (${tampered.err.trim().slice(0, 90)})`);
  // Corrupt the manifest.
  fs.writeFileSync(path.join(registryH, "default.json"), "{not json");
  const corrupt = cli(["workflow", "list", "--registry-dir", registryH, "--state-dir", sdH]);
  check(corrupt.rc === 1 && /corrupt/.test(corrupt.err),
    "H OK: corrupt manifest refuses named, never treated as empty");
  const corruptPub = cli(["workflow", "publish", "echo@2.0.0", WORKFLOW,
    "--registry-dir", registryH, "--state-dir", sdH]);
  check(corruptPub.rc === 1 && /corrupt/.test(corruptPub.err),
    "H OK: publish over corrupt manifest refused named");
}

// ---------------------------------------------------------------- I
{
  let threw = "";
  try {
    parseWorkflowRef("echo@latest", "test");
  } catch (e) {
    threw = e instanceof WorkflowRefRefusal ? e.message : String(e);
  }
  check(/unpinned/.test(threw), "I OK: host-direct parse refuses @latest unpinned");
  const host = new Host({ stateDir: sdA });
  let hostThrew = "";
  try {
    host.submitWorkflowRef("echo", { input: { mode: "echo", counterFile: cfA, label: "i", n: 1 } });
  } catch (e) {
    hostThrew = e instanceof Error ? e.message : String(e);
  }
  check(/unpinned/.test(hostThrew), "I OK: host-direct submitWorkflowRef refuses bare name");

  const keyed = cli(["run", "--ref", "echo@1.0.0", "--adapter", "direct",
    "--idempotency-key", "ref-key-1", "--input", echoInput(cfA, "i-key", 1), "--state-dir", sdA]);
  const keyedAgain = cli(["run", "--ref", "echo@1.0.0", "--adapter", "direct",
    "--idempotency-key", "ref-key-1", "--input", echoInput(cfA, "i-key", 1), "--state-dir", sdA]);
  check(keyed.rc === 0 && keyedAgain.rc === 0 && /idempotent duplicate/.test(keyedAgain.out),
    "I OK: same key + same ref duplicates named");
  const keyedConflict = cli(["run", "--ref", "echo@2.0.0", "--adapter", "direct",
    "--idempotency-key", "ref-key-1", "--input", echoInput(cfA, "i-key", 1), "--state-dir", sdA]);
  check(keyedConflict.rc === 1 && /idempotency-key conflict/.test(keyedConflict.err),
    "I OK: same key + different version conflicts named");
  drive(sdA);
  check(count(counterLines(cfA), "i-key") === 1, "I OK: keyed ref run executed exactly once");
}

console.log(
  FAILURES.length
    ? `\n${FAILURES.length}/${checks} checks FAILED`
    : `\nall ${checks} checks passed`,
);
process.exit(FAILURES.length ? 1 : 0);
