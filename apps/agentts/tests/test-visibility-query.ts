#!/usr/bin/env bun
/**
 * Search attributes / visibility query (next-slices
 * 2026-12-23 slice 4): `agentts search` over indexed run
 * fields — status, workflow, recorded token cost, age —
 * ANDed with the slice-19 search-attribute predicates,
 * namespace-scoped, derived from durable queue + journal
 * records only.
 *
 *   A. Fields: status / workflow (basename, suffix, full
 *      path) / cost window / attr+cost AND / limit return
 *      matching runs only; rows carry workflow, enqueuedAt,
 *      ageMs, costTokens.
 *   B. Unknown cost is never 0: a run with no recorded token
 *      cost (and a still-queued run) is excluded by any cost
 *      bound — --max-cost 0 finds only the recorded-0 run —
 *      and plain output names cost=unknown.
 *   C. Age from the recorded enqueuedAt: older-than /
 *      younger-than / window select by recorded age.
 *   D. Empty result is explicit (rc 0, runs: [] / "no runs
 *      match"), not an error.
 *   E. Namespace scope: another namespace's matching run
 *      never leaks into default search; its own namespace
 *      finds it.
 *   F. Hostile: unknown flag/field, malformed cost/age,
 *      duplicated flags, conflicting cost/age bounds, bad
 *      status, empty workflow, positional garbage — refused
 *      named, nothing returned as a match; host-direct calls
 *      refuse the same way (VisibilityQueryRefusal).
 *   G. Cross-shift: driver SIGKILLed mid-exec; a fresh
 *      process query over the durable records returns the
 *      same matches before and after restart completes the
 *      run exactly once.
 *
 *   VISIBILITY_QUERY_WORKDIR=<dir> bun tests/test-visibility-query.ts
 *   Exit 0 on PASS, 1 on any mismatch.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { Host } from "../src/host";
import {
  VisibilityQueryRefusal,
  parseAgeBoundFlag,
  parseCostBoundFlag,
  validateVisibilityQuery,
} from "../src/run-lifecycle";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-visibility-query.ts");
const OTHER = path.join(ROOT, "tests", "workflows", "workflow-visibility-other.ts");
const WORKDIR =
  process.env.VISIBILITY_QUERY_WORKDIR ||
  fs.mkdtempSync(path.join(os.tmpdir(), "visibility-query-"));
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
  return { done, pid: p.pid ?? -1 };
}
function stateDirFor(name: string): string {
  const d = path.join(WORKDIR, name);
  fs.mkdirSync(d, { recursive: true });
  return d;
}
function submit(
  sd: string,
  runId: string,
  input: Record<string, unknown>,
  opts: { workflow?: string; adapter?: string; ns?: string; extraArgs?: string[] } = {},
): { rc: number; out: string; err: string } {
  return cli([
    "run", opts.workflow ?? WORKFLOW, "--run-id", runId,
    "--adapter", opts.adapter ?? "mock",
    "--input", JSON.stringify(input),
    ...(opts.extraArgs ?? []),
    ...(opts.ns ? ["--namespace", opts.ns] : []),
    "--state-dir", sd,
  ]);
}
function drive(sd: string, adapter = "mock", ns?: string): { rc: number; out: string; err: string } {
  return cli([
    "queue", "run", "--adapter", adapter,
    ...(ns ? ["--namespace", ns] : []),
    "--state-dir", sd,
  ]);
}
function search(sd: string, args: string[], ns?: string): any[] {
  const r = cli([
    "search", ...args, "--json",
    ...(ns ? ["--namespace", ns] : []),
    "--state-dir", sd,
  ]);
  if (r.rc !== 0) return [{ __rc: r.rc, __err: r.err }];
  return JSON.parse(r.out).runs;
}
const ids = (runs: any[]): string => runs.map((r) => r.runId).sort().join(",");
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
const sd = stateDirFor("fields");
{
  const subs = [
    submit(sd, "cheap", { tokensEst: 10 }, { extraArgs: ["--search-attr", "team=platform"] }),
    submit(sd, "pricey", { tokensEst: 500 }, { extraArgs: ["--search-attr", "team=platform"] }),
    submit(sd, "free", { tokensEst: 0 }),
    submit(sd, "unknown", {}),
    submit(sd, "other", { tokensEst: 10 }, { workflow: OTHER }),
  ];
  check(subs.every((s) => s.rc === 0),
    `A OK: five runs submitted (${subs.map((s) => s.rc).join(",")})`);
  const drv = drive(sd);
  check(drv.rc === 0, `A OK: queue drive completes them (${drv.rc} ${drv.err.trim().slice(0, 160)})`);
  const queued = submit(sd, "queued1", { tokensEst: 10 });
  check(queued.rc === 0, `A OK: queued run submitted after drive (${queued.rc})`);

  check(ids(search(sd, ["--status", "done"])) === "cheap,free,other,pricey,unknown",
    `A OK: --status done returns only done runs (${ids(search(sd, ["--status", "done"]))})`);
  check(ids(search(sd, ["--status", "queued"])) === "queued1",
    `A OK: --status queued returns only the queued run`);
  check(ids(search(sd, ["--workflow", "workflow-visibility-query.ts"])) ===
      "cheap,free,pricey,queued1,unknown",
    `A OK: --workflow basename excludes the other workflow (${ids(search(sd, ["--workflow", "workflow-visibility-query.ts"]))})`);
  check(ids(search(sd, ["--workflow", "workflows/workflow-visibility-other.ts"])) === "other" &&
      ids(search(sd, ["--workflow", OTHER])) === "other",
    `A OK: --workflow path suffix and full path both match`);
  check(ids(search(sd, ["--min-cost", "100"])) === "pricey",
    `A OK: --min-cost 100 returns only the 500-token run (${ids(search(sd, ["--min-cost", "100"]))})`);
  check(ids(search(sd, ["--min-cost", "10", "--max-cost", "10"])) === "cheap,other",
    `A OK: inclusive cost window 10..10 (${ids(search(sd, ["--min-cost", "10", "--max-cost", "10"]))})`);
  check(ids(search(sd, ["--attr", "team=platform", "--max-cost", "100"])) === "cheap" &&
      ids(search(sd, ["--attr", "team=platform", "--min-cost", "100"])) === "pricey",
    `A OK: attribute predicate ANDs with cost bounds`);
  check(ids(search(sd, ["--status", "done", "--workflow", "workflow-visibility-query.ts",
      "--min-cost", "1", "--max-cost", "1000"])) === "cheap,pricey",
    `A OK: status+workflow+cost all AND together`);
  check(search(sd, ["--status", "done", "--limit", "2"]).length === 2,
    `A OK: --limit caps the match set`);

  const cheapRow = search(sd, ["--attr", "team=platform", "--max-cost", "100"])[0];
  check(cheapRow?.costTokens === 10 && typeof cheapRow?.ageMs === "number" &&
      cheapRow.ageMs >= 0 && typeof cheapRow?.enqueuedAt === "string" &&
      cheapRow.workflow.endsWith("workflow-visibility-query.ts"),
    `A OK: row carries workflow/enqueuedAt/ageMs/costTokens (${JSON.stringify(cheapRow)})`);

  // B: unknown cost is never 0.
  check(ids(search(sd, ["--max-cost", "0"])) === "free",
    `B OK: --max-cost 0 finds only the recorded-0 run, not unknown/queued (${ids(search(sd, ["--max-cost", "0"]))})`);
  check(ids(search(sd, ["--max-cost", "100000"])) === "cheap,free,other,pricey",
    `B OK: any cost bound excludes unknown-cost and queued runs (${ids(search(sd, ["--max-cost", "100000"]))})`);
  const unknownRow = search(sd, ["--status", "done"]).find((r: any) => r.runId === "unknown");
  check(unknownRow?.costTokens === null,
    `B OK: unknown-cost row reports costTokens null, not 0 (${JSON.stringify(unknownRow?.costTokens)})`);
  const plain = cli(["search", "--status", "done", "--state-dir", sd]);
  check(plain.rc === 0 && /unknown workflow=workflow-visibility-query\.ts cost=unknown/.test(plain.out) &&
      /pricey workflow=workflow-visibility-query\.ts cost=500 tokens/.test(plain.out),
    `B OK: plain output names workflow + recorded/unknown cost (${plain.out.trim().split("\n").join(" | ").slice(0, 240)})`);

  // D: empty is explicit, not an error.
  const emptyJson = cli(["search", "--min-cost", "999999", "--json", "--state-dir", sd]);
  const emptyPlain = cli(["search", "--workflow", "no-such-workflow.ts", "--state-dir", sd]);
  check(emptyJson.rc === 0 && JSON.parse(emptyJson.out).runs.length === 0 &&
      emptyPlain.rc === 0 && /no runs match/.test(emptyPlain.out),
    `D OK: empty match set is explicit rc 0 in JSON and plain output`);
}

// ---------------------------------------------------------------- C
{
  // Age is read from the recorded enqueuedAt: backdate two
  // runs' queue records (every entry; latest wins in search).
  const queuePath = path.join(sd, "queue.json");
  const entries = JSON.parse(fs.readFileSync(queuePath, "utf8"));
  const now = Date.now();
  for (const e of entries) {
    if (e.runId === "cheap") e.enqueuedAt = new Date(now - 2 * 3_600_000).toISOString();
    if (e.runId === "pricey") e.enqueuedAt = new Date(now - 30 * 60_000).toISOString();
  }
  fs.writeFileSync(queuePath, JSON.stringify(entries, null, 2));

  check(ids(search(sd, ["--older-than", "1h"])) === "cheap",
    `C OK: --older-than 1h returns only the 2h-old run (${ids(search(sd, ["--older-than", "1h"]))})`);
  check(!ids(search(sd, ["--younger-than", "1h"])).split(",").includes("cheap") &&
      ids(search(sd, ["--younger-than", "1h"])).split(",").includes("pricey"),
    `C OK: --younger-than 1h excludes the 2h-old run, keeps the 30m-old one`);
  check(ids(search(sd, ["--older-than", "10m", "--younger-than", "1h"])) === "pricey",
    `C OK: age window 10m..1h returns only the 30m-old run (${ids(search(sd, ["--older-than", "10m", "--younger-than", "1h"]))})`);
  const cheapRow = search(sd, ["--older-than", "1h"])[0];
  check(typeof cheapRow?.ageMs === "number" && cheapRow.ageMs >= 2 * 3_600_000 - 60_000,
    `C OK: ageMs derives from recorded enqueuedAt (${cheapRow?.ageMs})`);
  check(ids(search(sd, ["--older-than", "0ms", "--status", "done"])) ===
      "cheap,free,other,pricey,unknown",
    `C OK: --older-than 0ms matches every run with a recorded age`);
}

// ---------------------------------------------------------------- E
{
  const add = cli(["namespace", "add", "proj-a", "--state-dir", sd]);
  check(add.rc === 0, `E OK: namespace proj-a added (${add.rc})`);
  const sub = submit(sd, "ns-cheap", { tokensEst: 10 }, {
    ns: "proj-a",
    extraArgs: ["--search-attr", "team=platform"],
  });
  check(sub.rc === 0 && drive(sd, "mock", "proj-a").rc === 0,
    `E OK: proj-a run submitted and driven (${sub.rc})`);
  check(!ids(search(sd, ["--attr", "team=platform", "--max-cost", "100"])).includes("ns-cheap") &&
      ids(search(sd, ["--workflow", "workflow-visibility-query.ts", "--status", "done"]))
        .split(",").every((id) => id !== "ns-cheap"),
    `E OK: default-namespace query never leaks the proj-a run`);
  check(ids(search(sd, ["--attr", "team=platform", "--max-cost", "100"], "proj-a")) === "ns-cheap",
    `E OK: proj-a query finds its own run by attr+cost`);
}

// ---------------------------------------------------------------- F
{
  const hostile: [string, string[]][] = [
    ["unknown flag", ["--bogus", "1"]],
    ["unknown field flag", ["--owner", "x"]],
    ["malformed min-cost", ["--min-cost", "abc"]],
    ["negative max-cost", ["--max-cost", "-5"]],
    ["exponent cost", ["--min-cost", "1e3"]],
    ["missing cost value", ["--max-cost"]],
    ["duplicated workflow", ["--workflow", "a.ts", "--workflow", "b.ts"]],
    ["duplicated min-cost", ["--min-cost", "1", "--min-cost", "2"]],
    ["unitless age", ["--older-than", "5"]],
    ["negative age", ["--older-than", "-1h"]],
    ["garbage age", ["--younger-than", "soon"]],
    ["conflicting cost bounds", ["--min-cost", "100", "--max-cost", "10"]],
    ["conflicting age bounds", ["--older-than", "1h", "--younger-than", "30m"]],
    ["equal age bounds", ["--older-than", "1h", "--younger-than", "1h"]],
    ["bad status", ["--status", "bogus"]],
    ["empty workflow", ["--workflow", ""]],
    ["positional garbage", ["cheap"]],
    ["bad limit", ["--limit", "0"]],
  ];
  for (const [label, args] of hostile) {
    const r = cli(["search", ...args, "--json", "--state-dir", sd]);
    check(r.rc === 1 && /search refused/.test(r.err) && r.out.trim() === "",
      `F OK: hostile ${label} refused named, nothing returned (${r.err.trim().slice(0, 140)})`);
  }
  check(ids(search(sd, ["--min-cost", "100"])) === "pricey",
    `F OK: valid query still works after hostile refusals (nothing corrupted)`);

  // Host-direct + pure-helper refusals (no CLI in between).
  const host = new Host({ stateDir: sd });
  const hostHostile: [string, () => unknown][] = [
    ["unknown field", () => host.searchRuns([], { bogus: 1 } as any)],
    ["conflicting cost", () => host.searchRuns([], { minCostTokens: 5, maxCostTokens: 1 })],
    ["conflicting age", () => host.searchRuns([], { olderThanMs: 10, youngerThanMs: 10 })],
    ["negative cost", () => host.searchRuns([], { maxCostTokens: -1 })],
    ["fractional age", () => host.searchRuns([], { olderThanMs: 1.5 })],
    ["bad status", () => host.searchRuns([], { status: "bogus" })],
    ["bad limit", () => host.searchRuns([], { limit: 0 })],
    ["empty workflow", () => host.searchRuns([], { workflow: "  " })],
    ["non-object query", () => validateVisibilityQuery("done", "search")],
    ["garbage cost flag", () => parseCostBoundFlag("--min-cost", "1,000", "search")],
    ["garbage age flag", () => parseAgeBoundFlag("--older-than", "1w", "search")],
  ];
  for (const [label, fn] of hostHostile) {
    let refused = false;
    try {
      fn();
    } catch (e) {
      refused = e instanceof VisibilityQueryRefusal && /nothing searched/.test(e.message);
    }
    check(refused, `F OK: host-direct hostile ${label} refuses VisibilityQueryRefusal named`);
  }
  check(host.searchRuns([], { minCostTokens: 100 }).map((r) => r.runId).join() === "pricey",
    `F OK: host-direct query returns matching runs only`);
}

// ---------------------------------------------------------------- G
{
  const sdK = stateDirFor("kill");
  const cheap = submit(sdK, "k-cheap", { tokensEst: 10 });
  check(cheap.rc === 0 && drive(sdK).rc === 0, `G OK: cheap run done before kill leg`);
  const counterFile = path.join(sdK, "counter.txt");
  const slow = submit(sdK, "k-slow", { skipJob: true, counterFile, slowSec: 30 },
    { adapter: "direct" });
  check(slow.rc === 0, `G OK: slow exec-only run submitted (${slow.rc})`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--state-dir", sdK], true);
  const counter = (): string[] =>
    fs.existsSync(counterFile)
      ? fs.readFileSync(counterFile, "utf8").split("\n").filter(Boolean)
      : [];
  const saw = await waitFor(() => counter().includes("slow"), 60_000, "slow exec in flight");
  check(saw, `G OK: slow exec in flight before the kill (counter=${counter().join(",")})`);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;

  // Fresh-process queries over the durable records only.
  check(ids(search(sdK, ["--workflow", "workflow-visibility-query.ts"])) === "k-cheap,k-slow",
    `G OK: fresh query after SIGKILL finds both runs (${ids(search(sdK, ["--workflow", "workflow-visibility-query.ts"]))})`);
  check(ids(search(sdK, ["--max-cost", "100"])) === "k-cheap" &&
      ids(search(sdK, ["--status", "done"])) === "k-cheap",
    `G OK: cost/status query after kill matches recorded state only (slow unknown-cost, not done)`);

  const drv2 = drive(sdK, "direct");
  const lines = counter();
  check(drv2.rc === 0 && lines.filter((l) => l === "after").length === 1,
    `G OK: restart completes the killed run exactly once (counter=${lines.join(",")})`);
  check(ids(search(sdK, ["--status", "done"])) === "k-cheap,k-slow" &&
      ids(search(sdK, ["--max-cost", "100"])) === "k-cheap",
    `G OK: post-restart query returns the same cost matches, both now done`);
}

console.log(
  FAILURES.length
    ? `FAIL visibility-query: ${FAILURES.length}/${checks} checks failed`
    : `PASS visibility-query: ${checks} checks OK`,
);
process.exit(FAILURES.length ? 1 : 0);
