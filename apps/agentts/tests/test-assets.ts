#!/usr/bin/env bun
/**
 * Asset-triggered runs + backfill (backlog slice 12).
 *
 * `agentts asset add <name> --watch <data> --run <wf>`: a
 * content-hash change on the watched file starts the workflow
 * exactly once; `--every 1h` partitions time and missed
 * intervals backfill one named run each.
 *
 *   A. Change starts once, cross-shift: asset added in one
 *      process, data changed with no process running, queue
 *      run in a third process detects + drives it in the same
 *      pass; unchanged/same-bytes checks start nothing;
 *      flipping back is a new change (sequence 2); explicit
 *      check queues exactly once; placeholders + provenance.
 *   B. Explicit backfill named: [from,to) materializes one
 *      deterministic run per interval, named by interval;
 *      re-running skips every interval; an overlapping range
 *      starts only the new interval.
 *   C. Missed intervals backfilled: coverage left 3 intervals
 *      behind (downtime, simulated by rewinding the persisted
 *      coveredThrough — the cross-shift record) plus a data
 *      change: one check backfills the missed intervals
 *      (missed=true) then starts the change; next check is
 *      quiet.
 *   D. Hostile creation refused named, nothing written: bad/
 *      duplicate name, missing/dir watch file, missing
 *      workflow, garbage --every, unknown placeholder,
 *      duplicated flag, missing flag value, bad input JSON,
 *      unknown subcommand.
 *   E. Hostile backfill/check refused named, nothing started:
 *      unknown asset, no-interval asset, unaligned bounds,
 *      empty/backwards/bad range, over-cap range, disabled
 *      asset, missing --from/--to.
 *   F. Failure isolation + retry: a deleted data file fails
 *      its check named without advancing the baseline and
 *      without blocking another asset's change; restoring it
 *      with new content starts exactly once. A pre-created
 *      triggered-runId collision fails named, baseline put.
 *   G. Disable/enable/remove + corrupt store: disabled asset
 *      accounts nothing, re-enable fires the accumulated
 *      change; corrupt store named, queue drive still works,
 *      list/add refuse without overwriting.
 *   H. Concurrent checks start one run.
 *
 * Every leg uses fresh CLI processes over a state dir, so
 * cross-shift is by construction.
 *
 *   DURABLETS_HOST=<built C host> bun tests/test-assets.ts
 *   (run.sh sets DURABLETS_HOST and runs this in tier 1.)
 *   Exit 0 on PASS, 1 on any mismatch.
 */
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";

const WORKDIR = process.env.ASSETS_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "assets-"));
fs.mkdirSync(WORKDIR, { recursive: true });

const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-automation.ts");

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
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("close", (rc) => resolve({ rc: rc ?? 1, out, err }));
  });
}
function stateDirFor(name: string): string {
  const d = path.join(WORKDIR, name);
  fs.mkdirSync(d, { recursive: true });
  return d;
}
function queueEntries(stateDir: string): any[] {
  const p = path.join(stateDir, "queue.json");
  if (!fs.existsSync(p)) return [];
  const q = JSON.parse(fs.readFileSync(p, "utf8"));
  return Array.isArray(q) ? q : q.entries;
}
function latestEntry(stateDir: string, runId: string): any {
  const es = queueEntries(stateDir).filter((e) => e.runId === runId);
  return es[es.length - 1];
}
function log(stateDir: string): string[] {
  const p = path.join(stateDir, "counter.txt.log");
  return fs.existsSync(p) ? fs.readFileSync(p, "utf8").trim().split("\n").filter(Boolean) : [];
}
function inputFor(stateDir: string, label: string, note: string): string {
  return JSON.stringify({
    counterFile: path.join(stateDir, "counter.txt"),
    mode: "exec",
    label,
    note,
  });
}
function addAsset(
  stateDir: string,
  name: string,
  dataFile: string,
  label: string,
  extra: string[] = [],
  note = "{{kind}} {{asset}} {{intervalStart}}..{{intervalEnd}} hash={{hash}} prev={{previousHash}}",
) {
  return cli([
    "asset", "add", name, "--watch", dataFile, "--run", WORKFLOW,
    "--input", inputFor(stateDir, label, note),
    "--adapter", "direct", "--state-dir", stateDir, ...extra,
  ]);
}
function listAssets(stateDir: string): any[] {
  const r = cli(["asset", "list", "--json", "--state-dir", stateDir]);
  return r.rc === 0 ? JSON.parse(r.out) : [];
}
function drive(stateDir: string) {
  return cli(["queue", "run", "--adapter", "direct", "--state-dir", stateDir]);
}
function sha(s: string): string {
  return crypto.createHash("sha256").update(s).digest("hex");
}

// ---------------------------------------------------------------- A. change starts once
{
  const sd = stateDirFor("a-change");
  const data = path.join(sd, "data.txt");
  fs.writeFileSync(data, "v1\n");
  const add = addAsset(sd, "feed", data, "feed-run", ["--owner", "lead-x"]);
  check(add.rc === 0 && add.out.includes("baseline") && queueEntries(sd).length === 0,
    `A OK: asset added, baseline recorded, nothing started (${add.rc} ${add.err.trim()})`);
  const quiet = cli(["asset", "check", "--state-dir", sd]);
  check(quiet.rc === 0 && quiet.out.includes("unchanged") && queueEntries(sd).length === 0,
    `A OK: unchanged check starts nothing (${quiet.out.trim()})`);
  fs.writeFileSync(data, "v2\n");
  const d = drive(sd);
  const runId1 = `asset-feed-change-1-${sha("v2\n").slice(0, 12)}`;
  check(d.rc === 0 && log(sd).join(",") === "feed-run" &&
    latestEntry(sd, runId1)?.status === "done" &&
    latestEntry(sd, runId1)?.asset?.kind === "change" &&
    latestEntry(sd, runId1)?.asset?.seq === 1 &&
    latestEntry(sd, runId1)?.launchedBy === "asset:feed" &&
    latestEntry(sd, runId1)?.owner === "lead-x",
    `A OK: data change started run once and queue run drove it same pass (log=${log(sd)} ${d.err.trim().slice(0, 200)})`);
  const q = cli(["query", runId1, "--state-dir", sd]);
  const query = q.rc === 0 ? JSON.parse(q.out) : {};
  check(query.asset?.asset === "feed" && query.asset?.hash === sha("v2\n") &&
    query.asset?.previousHash === sha("v1\n"),
    `A OK: query carries asset provenance cross-process (${q.out.trim().slice(0, 200)})`);
  const res = cli(["result", runId1, "--state-dir", sd]);
  check(res.rc === 0 && res.out.includes(`change feed .. hash=${sha("v2\n")} prev=${sha("v1\n")}`),
    `A OK: input placeholders substituted from the change (${res.out.trim().slice(0, 200)})`);
  fs.writeFileSync(data, "v2\n"); // same bytes, new mtime
  const again = cli(["asset", "check", "--state-dir", sd]);
  const d2 = drive(sd);
  check(again.rc === 0 && again.out.includes("unchanged") && d2.rc === 0 &&
    log(sd).length === 1 && listAssets(sd)[0].fireCount === 1,
    `A OK: same-bytes rewrite + re-drive start nothing twice (log=${log(sd)})`);
  fs.writeFileSync(data, "v1\n"); // flip back: a new change
  const c1 = cli(["asset", "check", "feed", "--state-dir", sd]);
  const c2 = cli(["asset", "check", "feed", "--state-dir", sd]);
  const runId2 = `asset-feed-change-2-${sha("v1\n").slice(0, 12)}`;
  check(c1.rc === 0 && c1.out.includes("data changed") && c1.out.includes(runId2) &&
    c2.rc === 0 && c2.out.includes("unchanged") &&
    queueEntries(sd).filter((e) => e.runId === runId2).length === 1,
    `A OK: flip-back is change seq 2 queued exactly once (${c1.out.trim()} | ${c2.out.trim()})`);
  const d3 = drive(sd);
  check(d3.rc === 0 && log(sd).join(",") === "feed-run,feed-run" &&
    latestEntry(sd, runId2)?.status === "done" && listAssets(sd)[0].changeCount === 2,
    `A OK: second change drove to done (log=${log(sd)})`);
}

// ---------------------------------------------------------------- B. explicit backfill named
{
  const sd = stateDirFor("b-backfill");
  const data = path.join(sd, "data.txt");
  fs.writeFileSync(data, "rows\n");
  const add = addAsset(sd, "hourly", data, "hourly-run", ["--every", "1h"]);
  check(add.rc === 0 && add.out.includes("every 3600000ms"),
    `B OK: partitioned asset added (${add.out.trim()})`);
  const bf = cli([
    "asset", "backfill", "hourly",
    "--from", "2026-01-01T00:00:00.000Z", "--to", "2026-01-01T03:00:00.000Z",
    "--state-dir", sd,
  ]);
  const entries = queueEntries(sd);
  check(bf.rc === 0 && entries.length === 3 &&
    bf.out.includes("backfill 2026-01-01T00:00:00.000Z..2026-01-01T01:00:00.000Z started") &&
    bf.out.includes("backfill 2026-01-01T02:00:00.000Z..2026-01-01T03:00:00.000Z started") &&
    entries.every((e) => e.asset?.kind === "backfill" && e.asset?.missed === false),
    `B OK: backfill started one named run per interval (${bf.out.trim().split("\n").join(" | ")})`);
  const d = drive(sd);
  const notes = entries.map((e) => cli(["result", e.runId, "--state-dir", sd]).out).join(" ");
  check(d.rc === 0 && log(sd).length === 3 &&
    notes.includes("backfill hourly 2026-01-01T00:00:00.000Z..2026-01-01T01:00:00.000Z") &&
    notes.includes("backfill hourly 2026-01-01T02:00:00.000Z..2026-01-01T03:00:00.000Z"),
    `B OK: backfilled intervals drove with interval placeholders (log=${log(sd)})`);
  const bf2 = cli([
    "asset", "backfill", "hourly",
    "--from", "2026-01-01T00:00:00.000Z", "--to", "2026-01-01T03:00:00.000Z",
    "--state-dir", sd,
  ]);
  check(bf2.rc === 0 && (bf2.out.match(/already materialized/g) ?? []).length === 3 &&
    queueEntries(sd).length === 3 && log(sd).length === 3,
    `B OK: re-running the same backfill skips every interval, starts nothing twice`);
  const bf3 = cli([
    "asset", "backfill", "hourly",
    "--from", "2026-01-01T02:00:00.000Z", "--to", "2026-01-01T04:00:00.000Z",
    "--state-dir", sd,
  ]);
  check(bf3.rc === 0 && queueEntries(sd).length === 4 &&
    (bf3.out.match(/already materialized/g) ?? []).length === 1 &&
    bf3.out.includes("backfill 2026-01-01T03:00:00.000Z..2026-01-01T04:00:00.000Z started"),
    `B OK: overlapping backfill starts only the new interval (${bf3.out.trim().split("\n").join(" | ")})`);
}

// ---------------------------------------------------------------- C. missed intervals + change
{
  const sd = stateDirFor("c-missed");
  const data = path.join(sd, "data.txt");
  fs.writeFileSync(data, "v1\n");
  addAsset(sd, "daily", data, "daily-run", ["--every", "1h"]);
  // Simulate downtime: coverage rewound 3 intervals behind the
  // current interval start in the persisted store.
  const storePath = path.join(sd, "assets.json");
  const store = JSON.parse(fs.readFileSync(storePath, "utf8"));
  const hourStart = Math.floor(Date.now() / 3_600_000) * 3_600_000;
  store.assets[0].coveredThrough = new Date(hourStart - 3 * 3_600_000).toISOString();
  fs.writeFileSync(storePath, JSON.stringify(store, null, 2));
  fs.writeFileSync(data, "v2\n");
  const c = cli(["asset", "check", "--json", "--state-dir", sd]);
  const outcomes = c.rc === 0 ? JSON.parse(c.out) : [];
  const backfills = outcomes.filter((o: any) => o.kind === "backfill");
  const changes = outcomes.filter((o: any) => o.kind === "change");
  check(c.rc === 0 && backfills.length >= 3 && changes.length === 1 &&
    outcomes.indexOf(backfills[0]) < outcomes.indexOf(changes[0]) &&
    queueEntries(sd).filter((e) => e.asset?.missed === true).length === backfills.length,
    `C OK: check backfilled ${backfills.length} missed intervals (missed=true) then started the change (${c.out.trim().slice(0, 300)})`);
  const asset = listAssets(sd)[0];
  check(Date.parse(asset.coveredThrough) >= hourStart && asset.lastHash === sha("v2\n"),
    `C OK: coverage + baseline advanced past the missed intervals (coveredThrough=${asset.coveredThrough})`);
  const c2 = cli(["asset", "check", "--state-dir", sd]);
  const before = queueEntries(sd).length;
  check(c2.rc === 0 && c2.out.includes("unchanged") && queueEntries(sd).length === before,
    `C OK: next check is quiet — missed intervals backfilled exactly once`);
  const d = drive(sd);
  check(d.rc === 0 && log(sd).length === before &&
    queueEntries(sd).every((e) => e.status === "done"),
    `C OK: backfilled + change runs all drove to done (log=${log(sd).length}/${before})`);
}

// ---------------------------------------------------------------- D. hostile creation
{
  const sd = stateDirFor("d-hostile");
  const data = path.join(sd, "data.txt");
  fs.writeFileSync(data, "v1\n");
  const good = addAsset(sd, "good", data, "x");
  const cases: Array<[string, string[]]> = [
    ["bad name", ["asset", "add", "9bad name", "--watch", data, "--run", WORKFLOW, "--state-dir", sd]],
    ["duplicate name", ["asset", "add", "good", "--watch", data, "--run", WORKFLOW, "--state-dir", sd]],
    ["missing watch file", ["asset", "add", "a1", "--watch", path.join(sd, "nope.txt"), "--run", WORKFLOW, "--state-dir", sd]],
    ["watch is a directory", ["asset", "add", "a2", "--watch", sd, "--run", WORKFLOW, "--state-dir", sd]],
    ["missing workflow", ["asset", "add", "a3", "--watch", data, "--run", path.join(sd, "nope.ts"), "--state-dir", sd]],
    ["garbage every", ["asset", "add", "a4", "--watch", data, "--run", WORKFLOW, "--every", "hourly", "--state-dir", sd]],
    ["zero every", ["asset", "add", "a5", "--watch", data, "--run", WORKFLOW, "--every", "0s", "--state-dir", sd]],
    ["overlong every", ["asset", "add", "a6", "--watch", data, "--run", WORKFLOW, "--every", "32d", "--state-dir", sd]],
    ["unknown placeholder", ["asset", "add", "a7", "--watch", data, "--run", WORKFLOW, "--input", JSON.stringify({ note: "{{hsh}}" }), "--state-dir", sd]],
    ["duplicated flag", ["asset", "add", "a8", "--watch", data, "--watch", data, "--run", WORKFLOW, "--state-dir", sd]],
    ["missing flag value", ["asset", "add", "a9", "--watch", "--run", WORKFLOW, "--state-dir", sd]],
    ["bad input json", ["asset", "add", "a10", "--watch", data, "--run", WORKFLOW, "--input", "{nope", "--state-dir", sd]],
    ["missing watch flag", ["asset", "add", "a11", "--run", WORKFLOW, "--state-dir", sd]],
    ["unknown subcommand", ["asset", "explode", "--state-dir", sd]],
  ];
  let allRefused = good.rc === 0;
  for (const [label, args] of cases) {
    const r = cli(args);
    if (r.rc === 0 || !/refused/i.test(r.err)) {
      allRefused = false;
      console.log(`  hostile case ${label}: rc=${r.rc} err=${r.err.trim().slice(0, 160)}`);
    }
  }
  check(allRefused && listAssets(sd).length === 1 && listAssets(sd)[0].name === "good",
    `D OK: ${cases.length} hostile creations refused named, store unchanged`);
}

// ---------------------------------------------------------------- E. hostile backfill/check
{
  const sd = stateDirFor("e-hostile-bf");
  const data = path.join(sd, "data.txt");
  fs.writeFileSync(data, "v1\n");
  addAsset(sd, "plain", data, "x");
  addAsset(sd, "hourly", data, "y", ["--every", "1h"]);
  cli(["asset", "disable", "hourly", "--state-dir", sd]);
  const disabledBf = cli(["asset", "backfill", "hourly", "--from", "2026-01-01T00:00:00.000Z", "--to", "2026-01-01T01:00:00.000Z", "--state-dir", sd]);
  const cases: Array<[string, string[]]> = [
    ["check unknown", ["asset", "check", "nope", "--state-dir", sd]],
    ["backfill unknown", ["asset", "backfill", "nope", "--from", "2026-01-01T00:00:00.000Z", "--to", "2026-01-01T01:00:00.000Z", "--state-dir", sd]],
    ["backfill no interval", ["asset", "backfill", "plain", "--from", "2026-01-01T00:00:00.000Z", "--to", "2026-01-01T01:00:00.000Z", "--state-dir", sd]],
    ["missing from/to", ["asset", "backfill", "plain", "--state-dir", sd]],
  ];
  cli(["asset", "enable", "hourly", "--state-dir", sd]);
  cases.push(
    ["unaligned from", ["asset", "backfill", "hourly", "--from", "2026-01-01T00:30:00.000Z", "--to", "2026-01-01T02:00:00.000Z", "--state-dir", sd]],
    ["unaligned to", ["asset", "backfill", "hourly", "--from", "2026-01-01T00:00:00.000Z", "--to", "2026-01-01T02:30:00.000Z", "--state-dir", sd]],
    ["empty range", ["asset", "backfill", "hourly", "--from", "2026-01-01T01:00:00.000Z", "--to", "2026-01-01T01:00:00.000Z", "--state-dir", sd]],
    ["backwards range", ["asset", "backfill", "hourly", "--from", "2026-01-01T02:00:00.000Z", "--to", "2026-01-01T01:00:00.000Z", "--state-dir", sd]],
    ["bad instant", ["asset", "backfill", "hourly", "--from", "yesterday-ish", "--to", "2026-01-01T01:00:00.000Z", "--state-dir", sd]],
    ["over cap", ["asset", "backfill", "hourly", "--from", "2026-01-01T00:00:00.000Z", "--to", "2026-01-20T00:00:00.000Z", "--state-dir", sd]],
  );
  let allRefused = disabledBf.rc !== 0 && /refused/i.test(disabledBf.err) && /disabled/.test(disabledBf.err);
  for (const [label, args] of cases) {
    const r = cli(args);
    if (r.rc === 0 || !/refused/i.test(r.err)) {
      allRefused = false;
      console.log(`  hostile case ${label}: rc=${r.rc} err=${r.err.trim().slice(0, 160)}`);
    }
  }
  check(allRefused && queueEntries(sd).length === 0,
    `E OK: ${cases.length + 1} hostile backfill/check cases refused named, nothing started`);
}

// ---------------------------------------------------------------- F. failure isolation + retry
{
  const sd = stateDirFor("f-failure");
  const dataA = path.join(sd, "a.txt");
  const dataB = path.join(sd, "b.txt");
  fs.writeFileSync(dataA, "a1\n");
  fs.writeFileSync(dataB, "b1\n");
  addAsset(sd, "gone", dataA, "gone-run");
  addAsset(sd, "live", dataB, "live-run");
  fs.rmSync(dataA);
  fs.writeFileSync(dataB, "b2\n");
  const c = cli(["asset", "check", "--state-dir", sd]);
  const assets = listAssets(sd);
  const gone = assets.find((a) => a.name === "gone");
  check(c.rc === 1 && /gone/.test(c.out) && /cannot be read/.test(c.out) &&
    c.out.includes("data changed") &&
    queueEntries(sd).length === 1 && queueEntries(sd)[0].asset?.asset === "live" &&
    gone.lastHash === sha("a1\n") && typeof gone.lastError === "string",
    `F OK: deleted data file fails named, baseline put, other asset still started (${c.out.trim().split("\n").join(" | ")})`);
  fs.writeFileSync(dataA, "a2\n");
  const c2 = cli(["asset", "check", "gone", "--state-dir", sd]);
  const c3 = cli(["asset", "check", "gone", "--state-dir", sd]);
  check(c2.rc === 0 && c2.out.includes("data changed") && c3.out.includes("unchanged") &&
    queueEntries(sd).filter((e) => e.asset?.asset === "gone").length === 1 &&
    listAssets(sd).find((a) => a.name === "gone").lastError === undefined,
    `F OK: restored file retries and starts exactly once, error cleared`);
}
{
  const sd = stateDirFor("f-collision");
  const data = path.join(sd, "data.txt");
  fs.writeFileSync(data, "v1\n");
  addAsset(sd, "feed", data, "feed-run");
  const squatterId = `asset-feed-change-1-${sha("v2\n").slice(0, 12)}`;
  const sub = cli([
    "run", WORKFLOW, "--run-id", squatterId, "--adapter", "direct",
    "--input", inputFor(sd, "squatter", "x"), "--state-dir", sd,
  ]);
  fs.writeFileSync(data, "v2\n");
  const c = cli(["asset", "check", "--state-dir", sd]);
  check(sub.rc === 0 && c.rc === 1 && /already exists without this asset's provenance/.test(c.out) &&
    listAssets(sd)[0].lastHash === sha("v1\n") && !log(sd).includes("feed-run"),
    `F OK: triggered-runId collision fails named, baseline not advanced (${c.out.trim()})`);
}

// ---------------------------------------------------------------- G. disable/enable/remove + corrupt
{
  const sd = stateDirFor("g-lifecycle");
  const data = path.join(sd, "data.txt");
  fs.writeFileSync(data, "v1\n");
  addAsset(sd, "feed", data, "feed-run");
  cli(["asset", "disable", "feed", "--state-dir", sd]);
  fs.writeFileSync(data, "v2\n");
  const c = cli(["asset", "check", "--state-dir", sd]);
  check(c.rc === 0 && c.out.includes("disabled") && queueEntries(sd).length === 0,
    `G OK: disabled asset accounts nothing (${c.out.trim()})`);
  cli(["asset", "enable", "feed", "--state-dir", sd]);
  const c2 = cli(["asset", "check", "--state-dir", sd]);
  check(c2.rc === 0 && c2.out.includes("data changed") && queueEntries(sd).length === 1,
    `G OK: re-enable fires the accumulated change`);
  const rm = cli(["asset", "remove", "feed", "--state-dir", sd]);
  const rmUnknown = cli(["asset", "remove", "feed", "--state-dir", sd]);
  check(rm.rc === 0 && rmUnknown.rc !== 0 && /refused/i.test(rmUnknown.err) &&
    listAssets(sd).length === 0 && queueEntries(sd).length === 1,
    `G OK: remove works (triggered run stays), unknown remove refused named`);
}
{
  const sd = stateDirFor("g-corrupt");
  const data = path.join(sd, "data.txt");
  fs.writeFileSync(data, "v1\n");
  addAsset(sd, "feed", data, "feed-run");
  fs.writeFileSync(path.join(sd, "assets.json"), "{corrupt");
  const sub = cli([
    "run", WORKFLOW, "--run-id", "hand", "--adapter", "direct",
    "--input", inputFor(sd, "hand-run", "x"), "--state-dir", sd,
  ]);
  const d = drive(sd);
  const list = cli(["asset", "list", "--state-dir", sd]);
  const add = addAsset(sd, "another", data, "y");
  check(sub.rc === 0 && d.rc === 0 && latestEntry(sd, "hand")?.status === "done" &&
    /asset/.test(d.err) && list.rc !== 0 && /corrupt/.test(list.err) &&
    add.rc !== 0 && fs.readFileSync(path.join(sd, "assets.json"), "utf8") === "{corrupt",
    `G OK: corrupt store named, drive still completes, list/add refuse without overwriting`);
}

// ---------------------------------------------------------------- H. concurrent checks
{
  const sd = stateDirFor("h-concurrent");
  const data = path.join(sd, "data.txt");
  fs.writeFileSync(data, "v1\n");
  addAsset(sd, "feed", data, "feed-run");
  fs.writeFileSync(data, "v2\n");
  const [r1, r2] = await Promise.all([
    cliAsync(["asset", "check", "--state-dir", sd]),
    cliAsync(["asset", "check", "--state-dir", sd]),
  ]);
  const entries = queueEntries(sd).filter((e) => e.asset?.asset === "feed");
  check(entries.length === 1 && r1.rc === 0 && r2.rc === 0 &&
    listAssets(sd)[0].changeCount === 1 && listAssets(sd)[0].fireCount === 1,
    `H OK: concurrent checks started one run (rc=${r1.rc}/${r2.rc} entries=${entries.length})`);
  const d = drive(sd);
  check(d.rc === 0 && log(sd).join(",") === "feed-run",
    `H OK: the one concurrent-triggered run drove once (log=${log(sd)})`);
}

console.log(
  FAILURES.length === 0
    ? `PASS test-assets (${checks} checks)`
    : `FAIL test-assets (${FAILURES.length}/${checks} failed)`,
);
process.exit(FAILURES.length === 0 ? 0 : 1);
