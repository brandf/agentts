#!/usr/bin/env bun
/**
 * Typed artifacts by name (backlog slice 16).
 *
 * putArtifact<T>({name, value}) publishes a typed output in
 * <stateDir>/artifacts/; getArtifact<T>({name}) consumes it
 * by name from a later run / another process / after a
 * restart, validated against the producer type at put and
 * the consumer type at get.
 *
 *   A. Round-trip: put v1, CLI list/get, a fresh run gets
 *      the exact value; query + journal name the pass.
 *   B. Versions: put v2, latest vs pinned v1, hash chain.
 *   C. Type mismatch: a consumer workflow whose type
 *      drifted refuses named ArtifactTypeMismatch, value
 *      never delivered, artifact unchanged.
 *   D. Hostile workflow legs: bad put (value violates the
 *      producer type), missing get, traversal name, direct
 *      trap garbage op — all refused named, nothing written.
 *   E. CLI: put untyped JSON a workflow get type-checks
 *      (valid passes, drifted shape mismatches); hostile
 *      CLI flags/subcommands/JSON refused named.
 *   F. Corrupt store: tampered record refused named on
 *      get/list/put, bytes untouched, never served/reset.
 *   G. Cross-shift kill: driver SIGKILLed after the put,
 *      mid-exec; artifact survives, restart completes,
 *      exactly one version (put replayed, not duplicated).
 *   H. Mock adapter: host-owned trap, round-trip exact.
 *   I. Store units: retention prune + pruned-pin refusal,
 *      oversize refusal, name validation.
 *
 *   ARTIFACTS_WORKDIR=<dir> bun tests/test-artifacts.ts
 *   Exit 0 on PASS, 1 on any mismatch.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { getArtifactVersion, putArtifact } from "../src/artifacts";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-artifacts.ts");
const MISMATCH = path.join(ROOT, "tests", "workflows", "workflow-artifacts-mismatch.ts");
const WORKDIR = process.env.ARTIFACTS_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "artifacts-"));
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
function cliAsync(args: string[], detached = false) {
  const p = spawn(BUN, [path.join(ROOT, "src", "cli.ts"), ...args], {
    env: { ...process.env, AGENTTS_WORKER_SERVER: "http://127.0.0.1:9" },
    detached,
  });
  let out = "";
  let err = "";
  p.stdout.on("data", (d) => (out += d));
  p.stderr.on("data", (d) => (err += d));
  const done = new Promise<{ rc: number; out: string; err: string }>((resolve) => {
    p.on("close", (rc) => resolve({ rc: rc ?? 1, out, err }));
  });
  return { done, out: () => out, pid: p.pid ?? -1 };
}
function stateDirFor(name: string): string {
  const d = path.join(WORKDIR, name);
  fs.mkdirSync(d, { recursive: true });
  return d;
}
function runWorkflow(
  sd: string,
  runId: string,
  mode: string,
  extra: object = {},
  workflow = WORKFLOW,
  adapter = "direct",
): any {
  const sub = cli([
    "run", workflow, "--run-id", runId, "--adapter", adapter,
    "--input", JSON.stringify({ mode, ...extra }), "--state-dir", sd,
  ]);
  if (sub.rc !== 0) return { __submitRc: sub.rc, __err: sub.err, __out: sub.out };
  const drv = cli(["queue", "run", "--adapter", adapter, "--state-dir", sd]);
  const res = cli(["result", runId, "--state-dir", sd]);
  try {
    const parsed = JSON.parse(res.out);
    return { ...parsed, __driveRc: drv.rc, __driveErr: drv.err };
  } catch {
    return { __raw: res.out, __err: res.err, __rc: res.rc, __driveRc: drv.rc, __driveErr: drv.err };
  }
}
function resultValue(r: any): any {
  return r?.value ?? r?.result ?? r;
}
function journal(sd: string, runId: string): any[] {
  const p = path.join(sd, "journals", `${runId}.journal`);
  if (!fs.existsSync(p)) return [];
  return fs.readFileSync(p, "utf8").split("\n").filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return null; } })
    .filter(Boolean);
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

// ---------------------------------------------------------------- A+B
const sd = stateDirFor("main");
{
  const put1 = resultValue(runWorkflow(sd, "put1", "put", { score: 7 }));
  check(put1.ref?.name === "report" && put1.ref?.version === 1 && put1.ref?.typeName === "Report" && /^[0-9a-f]{64}$/.test(put1.ref?.hash ?? ""),
    `A OK: putArtifact<Report> published report v1 with type + hash (${JSON.stringify(put1.ref)})`);
  const list = cli(["artifact", "list", "--json", "--state-dir", sd]);
  const listed = list.rc === 0 ? JSON.parse(list.out) : {};
  check(listed.artifacts?.length === 1 && listed.artifacts[0].name === "report" && listed.artifacts[0].version === 1 && listed.corrupt?.length === 0,
    `A OK: artifact list names report v1, no corrupt (${list.out.trim().slice(0, 200)})`);
  const got = cli(["artifact", "get", "report", "--state-dir", sd]);
  const gotParsed = got.rc === 0 ? JSON.parse(got.out) : {};
  check(gotParsed.value?.score === 7 && gotParsed.value?.title === "weekly" && gotParsed.producerRunId === "put1",
    `A OK: artifact get returns exact value + producer provenance (${got.out.trim().slice(0, 200)})`);
  const get1 = resultValue(runWorkflow(sd, "get1", "get"));
  check(get1.report?.score === 7 && get1.report?.tags?.join(",") === "a,b" && !get1.errorName,
    `A OK: fresh run getArtifact<Report> round-trips exact value cross-process (${JSON.stringify(get1.report)})`);
  const q = cli(["query", "put1", "--state-dir", sd]);
  const parsedQ = q.rc === 0 ? JSON.parse(q.out) : {};
  check(parsedQ.artifacts?.length === 1 && parsedQ.artifacts[0].op === "put" && parsedQ.artifacts[0].name === "report" && parsedQ.artifacts[0].version === 1,
    `A OK: query names the artifact pass (${JSON.stringify(parsedQ.artifacts)})`);
  check(journal(sd, "get1").some((e) => e.event === "artifact-get" && e.name === "report" && e.version === 1 && e.typeName === "Report"),
    `A OK: journal carries artifact-get with version + consumer type`);

  const put2 = resultValue(runWorkflow(sd, "put2", "put", { score: 9 }));
  check(put2.ref?.version === 2 && put2.ref?.hash !== put1.ref?.hash,
    `B OK: second put appends v2 with a new hash (${JSON.stringify(put2.ref)})`);
  const latest = resultValue(runWorkflow(sd, "get2", "get"));
  check(latest.report?.score === 9, `B OK: get defaults to latest v2 (score=${latest.report?.score})`);
  const pinned = resultValue(runWorkflow(sd, "getpinned", "get-pinned"));
  check(pinned.report?.score === 7, `B OK: pinned get version 1 returns the v1 value (score=${pinned.report?.score})`);
  const rec = JSON.parse(fs.readFileSync(path.join(sd, "artifacts", "report.json"), "utf8"));
  check(rec.versions.length === 2 && rec.versions[1].previousHash === rec.versions[0].hash && rec.versions[0].previousHash === null,
    `B OK: hash chain v2.previousHash == v1.hash`);
  const cliPinned = cli(["artifact", "get", "report", "--version", "1", "--state-dir", sd]);
  check(cliPinned.rc === 0 && JSON.parse(cliPinned.out).value.score === 7,
    `B OK: CLI get --version 1 pins v1`);
}

// ---------------------------------------------------------------- C+D
{
  const mm = resultValue(runWorkflow(sd, "mismatch1", "get", {}, MISMATCH));
  check(mm.errorName === "ArtifactTypeMismatch" && /Report/.test(mm.errorMessage ?? "") && /OtherReport/.test(mm.errorMessage ?? "") && !mm.verdict,
    `C OK: drifted consumer type refused named ArtifactTypeMismatch, nothing delivered (${mm.errorName}: ${(mm.errorMessage ?? "").slice(0, 180)})`);
  const after = cli(["artifact", "get", "report", "--state-dir", sd]);
  check(after.rc === 0 && JSON.parse(after.out).version === 2,
    `C OK: artifact unchanged after mismatch (still v2)`);

  const bad = resultValue(runWorkflow(sd, "badput", "bad-put"));
  check(bad.errorName === "ArtifactTypeMismatch" && !bad.ref,
    `D OK: put violating producer type refused named, no ref (${bad.errorName}: ${(bad.errorMessage ?? "").slice(0, 140)})`);
  const missing = resultValue(runWorkflow(sd, "missing1", "missing-get"));
  check(missing.errorName === "ArtifactRefusal" && /never-put.*not found/.test(missing.errorMessage ?? ""),
    `D OK: missing get refused named, never a silent null (${(missing.errorMessage ?? "").slice(0, 140)})`);
  const hostile = resultValue(runWorkflow(sd, "hostile1", "hostile-name"));
  check(!!hostile.errorName && !fs.existsSync(path.join(sd, "escape.json")) && !fs.existsSync(path.join(WORKDIR, "escape.json")),
    `D OK: traversal artifact name refused, no file escaped (${hostile.errorName}: ${(hostile.errorMessage ?? "").slice(0, 120)})`);
  const direct = resultValue(runWorkflow(sd, "hostile2", "hostile-direct"));
  check(direct.errorName === "ArtifactRefusal" && /op/.test(direct.errorMessage ?? ""),
    `D OK: direct trap garbage op refused named (${(direct.errorMessage ?? "").slice(0, 140)})`);
  const still = cli(["artifact", "get", "report", "--state-dir", sd]);
  check(JSON.parse(still.out).version === 2, `D OK: hostile legs wrote nothing (report still v2)`);
}

// ---------------------------------------------------------------- E
{
  const cliPut = cli(["artifact", "put", "cli-report", JSON.stringify({ title: "cli", score: 3, tags: [] }), "--state-dir", sd]);
  check(cliPut.rc === 0 && JSON.parse(cliPut.out).version === 1 && JSON.parse(cliPut.out).typeName === null,
    `E OK: CLI put untyped JSON v1 (${cliPut.out.trim().slice(0, 160)})`);
  const cliGet = resultValue(runWorkflow(sd, "cliget1", "cli-get"));
  check(cliGet.report?.score === 3 && !cliGet.errorName,
    `E OK: workflow getArtifact<Report> accepts CLI-put value satisfying Report`);
  cli(["artifact", "put", "cli-report", JSON.stringify({ title: "cli", score: "high" }), "--state-dir", sd]);
  const cliBad = resultValue(runWorkflow(sd, "cliget2", "cli-get"));
  check(cliBad.errorName === "ArtifactTypeMismatch",
    `E OK: CLI-put drifted shape refused at workflow get named (${(cliBad.errorMessage ?? "").slice(0, 140)})`);
  const hostileCli: [string[], RegExp, string][] = [
    [["artifact", "bogus", "--state-dir", sd], /unknown subcommand/, "unknown subcommand"],
    [["artifact", "get", "report", "--bogus", "1", "--state-dir", sd], /unknown flag/, "unknown flag"],
    [["artifact", "get", "report", "--version", "1", "--version", "2", "--state-dir", sd], /given 2 times/, "duplicate flag"],
    [["artifact", "get", "report", "--version", "x", "--state-dir", sd], /--version needs an integer/, "garbage version"],
    [["artifact", "get", "--state-dir", sd], /exactly one/, "missing name"],
    [["artifact", "put", "x", "{nope", "--state-dir", sd], /not valid JSON/, "invalid JSON"],
    [["artifact", "put", "../escape", "{}", "--state-dir", sd], /invalid/, "traversal name"],
    [["artifact", "get", "no-such", "--state-dir", sd], /not found/, "missing artifact"],
    [["artifact", "get", "report", "--version", "99", "--state-dir", sd], /no version 99/, "absent version"],
  ];
  for (const [args, re, label] of hostileCli) {
    const r = cli(args);
    check(r.rc === 1 && re.test(r.err), `E OK: CLI hostile ${label} refused named rc1 (${r.err.trim().slice(0, 140)})`);
  }
}

// ---------------------------------------------------------------- F
{
  const p = path.join(sd, "artifacts", "report.json");
  const rec = JSON.parse(fs.readFileSync(p, "utf8"));
  rec.versions[1].value.score = 1000; // tamper: hash no longer matches
  fs.writeFileSync(p, JSON.stringify(rec, null, 1) + "\n");
  const tampered = fs.readFileSync(p, "utf8");
  const got = cli(["artifact", "get", "report", "--state-dir", sd]);
  check(got.rc === 1 && /integrity|corrupt/.test(got.err),
    `F OK: tampered artifact refused named on CLI get (${got.err.trim().slice(0, 160)})`);
  const list = cli(["artifact", "list", "--json", "--state-dir", sd]);
  const listed = JSON.parse(list.out);
  check(list.rc === 1 && listed.corrupt?.length === 1 && listed.artifacts.some((a: any) => a.name === "cli-report"),
    `F OK: list names the corrupt file, still lists the rest, rc1`);
  const wfGet = resultValue(runWorkflow(sd, "corruptget", "get"));
  check(wfGet.errorName === "ArtifactRefusal" && !wfGet.report,
    `F OK: workflow get of corrupt artifact refused named, nothing delivered`);
  const wfPut = resultValue(runWorkflow(sd, "corruptput", "put", { score: 5 }));
  check(wfPut.errorName === "ArtifactRefusal" && fs.readFileSync(p, "utf8") === tampered,
    `F OK: put over corrupt record refused named, bytes untouched (history never silently reset)`);
}

// ---------------------------------------------------------------- G
{
  const sdG = stateDirFor("kill");
  const counter = path.join(sdG, "counter.txt");
  const sub = cli([
    "run", WORKFLOW, "--run-id", "kill1", "--adapter", "direct",
    "--input", JSON.stringify({ mode: "put-exec", score: 11, counterFile: counter }),
    "--state-dir", sdG,
  ]);
  check(sub.rc === 0, `G OK: put-exec submitted (${sub.rc} ${sub.err.trim().slice(0, 160)})`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--state-dir", sdG], true);
  const saw = await waitFor(
    () => fs.existsSync(counter) && fs.existsSync(path.join(sdG, "artifacts", "report.json")),
    60_000,
    "put landed and exec started",
  );
  check(saw, `G OK: artifact put landed before the kill, exec in flight`);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const got = cli(["artifact", "get", "report", "--state-dir", sdG]);
  check(got.rc === 0 && JSON.parse(got.out).value.score === 11 && JSON.parse(got.out).version === 1,
    `G OK: artifact survives driver SIGKILL cross-shift (v1 score 11)`);
  const q = cli(["query", "kill1", "--state-dir", sdG]);
  const parsedQ = q.rc === 0 ? JSON.parse(q.out) : {};
  check(parsedQ.artifacts?.some((a: any) => a.op === "put" && a.version === 1),
    `G OK: query after kill names the put (${JSON.stringify(parsedQ.artifacts)})`);
  const drv2 = cli(["queue", "run", "--adapter", "direct", "--state-dir", sdG]);
  const res = cli(["result", "kill1", "--state-dir", sdG]);
  const value = resultValue(JSON.parse(res.out));
  const rec = JSON.parse(fs.readFileSync(path.join(sdG, "artifacts", "report.json"), "utf8"));
  const counterLines = fs.readFileSync(counter, "utf8").split("\n").filter(Boolean).length;
  check(drv2.rc === 0 && value.report?.score === 11 && rec.versions.length === 1,
    `G OK: restart completes, get exact, exactly one version — put replayed not duplicated (counter=${counterLines})`);
}

// ---------------------------------------------------------------- H
{
  const sdH = stateDirFor("mock");
  const rt = resultValue(runWorkflow(sdH, "mock1", "put-get", { score: 4 }, WORKFLOW, "mock"));
  check(rt.ref?.version === 1 && rt.report?.score === 4 && !rt.errorName,
    `H OK: mock adapter round-trip exact — artifact trap is host-owned (${JSON.stringify(rt.report)})`);
}

// ---------------------------------------------------------------- I
{
  const sdI = stateDirFor("units");
  for (let i = 1; i <= 33; i++) putArtifact(sdI, "many", { i }, {});
  const latest = getArtifactVersion(sdI, "many");
  check(latest.version.version === 33 && latest.record.versions.length === 32 && latest.record.prunedThrough === 1,
    `I OK: retention keeps last 32 versions, prunedThrough named`);
  let prunedMsg = "";
  try { getArtifactVersion(sdI, "many", 1); } catch (e) { prunedMsg = e instanceof Error ? e.message : String(e); }
  check(/pruned/.test(prunedMsg), `I OK: pinned get of pruned version refused named (${prunedMsg.slice(0, 120)})`);
  let bigMsg = "";
  try { putArtifact(sdI, "big", { blob: "x".repeat(1024 * 1024) }, {}); } catch (e) { bigMsg = e instanceof Error ? e.message : String(e); }
  check(/over the .* cap/.test(bigMsg) && !fs.existsSync(path.join(sdI, "artifacts", "big.json")),
    `I OK: oversize value refused named, nothing written`);
  let nameMsg = "";
  try { putArtifact(sdI, "a//b", {}, {}); } catch (e) { nameMsg = e instanceof Error ? e.message : String(e); }
  check(/invalid/.test(nameMsg), `I OK: malformed name refused named`);
}

console.log(
  FAILURES.length
    ? `FAIL artifacts: ${FAILURES.length}/${checks} checks failed`
    : `PASS artifacts: ${checks} checks OK`,
);
process.exit(FAILURES.length ? 1 : 0);
