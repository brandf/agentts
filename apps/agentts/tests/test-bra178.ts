// test-bra178 — the GC suite (BRA-178).
//
// §A: pure unit checks — classifyRun, path helpers, live paths,
//     the sweep/collect/ledger/finalize parsers + script builders,
//     the collected-record shape (gc.ts vs src/run-ledger.ts),
//     the append-once rule, the report builder.
// §B: `agentts check` on workflows/library/gc.ts (entry
//     collectRuns(GarbageCollectInput)).
// §C: suite-inventory + run.sh + README §1.21 + CHANGELOG wiring.
// §D: live runs on scratch state dirs only — never the production
//     port 18741, never the production state dir, never the real
//     Linear. A test that submits in-process sets
//     AGENTTS_WORKER_SERVER to the throwaway server (random port)
//     before submitting.
//
// §D cases (each case gets its own swept scratch dir + its own
// drive state dir, except D9 which reuses one swept dir twice):
//   D1 an old completed run is collected (queue entry gone,
//     journal gone, work dir gone, blobs gone, archive present
//     with journal + run.json, ledger has the collected record,
//     re-running the run is refused, the frozen closure survives).
//   D2 a kept run older than the retention is NOT collected,
//     skipped `kept`.
//   D3 a running run and a held run are never collected at any
//     age, skipped `live`.
//   D4 a young terminal run is NOT collected, skipped `too-young`.
//   D5 two runs sharing one frozen hash — collect one, the other
//     still resumes (the frozen closure survives; the queued run
//     drives to done afterwards).
//   D6 dry-run plans exactly the eligible runs and collects
//     nothing (the scratch state dir is unchanged afterwards).
//   D7 the cancel check refuses a cancelled runId before any
//     collection (nothing collected, cancelChecked true on the
//     cancelled path; the no-entry refusal reports cancelChecked
//     false — the triage refused() lesson).
//   D7c a cancelled entry for this runId in the SWEPT queue does
//     NOT trigger the refusal — the check reads the project queue
//     (the queue the run was submitted into), not the swept queue.
//   D8 a corrupt journal entry in the set refuses the WHOLE run
//     and nothing is deleted (and a corrupt queue entry does the
//     same).
//   D9 idempotency — run GC twice over the same scratch dir; the
//     second run reclaims nothing and refuses nothing
//     (already-collected runs appear in `skipped` with that
//     reason), and the ledger gains exactly ONE collected record
//     for the run in total — the second run appends no duplicate.
//   D10 --keep on agentts run marks the queue entry kept
//     (keep: true on the entry; absent without the flag).
//
// Run: bun tests/test-bra178.ts — run from apps/agentts.
// Exit 0 = all checks pass; any failure exits 1. A failed check
// prints the § + case + detail to stderr and the summary exits 1.

import * as fs from "node:fs";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

import {
  loadLedger,
  meanWallMsForWorkflow,
  meanTokensForWorkflow,
  buildCollectedRecord,
  appendCollectedRecord,
  isCollectedRecord,
  collectedRecordsFor,
} from "../src/run-ledger";
import {
  GC_DEFAULT_RETENTION_DAYS,
  GC_COLLECTED_REASON,
  GC_KNOWN_LIMIT,
  GC_TERMINAL_STATUSES,
  gcPrefixFor,
  isTerminalStatus,
  isLiveStatus,
  normalizePath,
  isPathUnder,
  classifyRun,
  archivePathFor,
  livePathsForRun,
  collectedRecordJson,
  parseSweepSummary,
  trapErrorMessage,
  parseCollectLine,
  parseLedgerLine,
  parseFinalizeLine,
  sweepScript,
  collectRunScript,
  appendLedgerScript,
  finalizeQueueScript,
  buildGcReport,
} from "../workflows/library/gc";

const ROOT = path.resolve(import.meta.dir, "..");
const REPO = path.resolve(ROOT, "..", "..");
const WORKDIR =
  process.env.BRA178_WORKDIR ?? fs.mkdtempSync(path.join(process.env.TMPDIR ?? "/tmp", "bra178-"));
const STATE_DIR = path.join(WORKDIR, "state");
const SERVER_DIR = STATE_DIR;
const PORT = 30000 + Math.floor(Math.random() * 20000);
const SERVER_URL = `http://127.0.0.1:${PORT}`;
const BUN = "/opt/hatch-image/bin/bun";
const GC_WF = path.join(ROOT, "workflows", "library", "gc.ts");
const HELLO_WF = path.join(ROOT, "workflows", "library", "hello.ts");
const NOW = new Date("2026-11-21T12:00:00.000Z");
const NOW_ISO = NOW.toISOString();
const DAY_MS = 86_400_000;
const daysAgo = (n: number): string => new Date(NOW.getTime() - n * DAY_MS).toISOString();

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let passed = 0;
let failed = 0;
function check(ok: boolean, label: string, detail = ""): void {
  if (ok) {
    passed++;
    // One " OK:" line per passing check — the tier-1 counter
    // counts " OK:" occurrences, so a silent pass would make the
    // section's checks invisible to it.
    console.log(` OK: ${label}`);
  } else {
    failed++;
    console.error(`FAIL: ${label}${detail ? " — " + detail : ""}`);
  }
}
function fail(label: string, detail = ""): void {
  check(false, label, detail);
}
function eq(actual: unknown, expected: unknown, label: string): void {
  check(
    actual === expected,
    label,
    `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
  );
}

function cli(args: string[], extraEnv: Record<string, string> = {}): { rc: number; out: string; err: string } {
  const r = spawnSync(BUN, [path.join(ROOT, "src", "cli.ts"), ...args], {
    encoding: "utf8",
    cwd: ROOT,
    env: {
      ...process.env,
      AGENTTS_WORKER_SERVER: SERVER_URL,
      DQUICKTS: process.env.DQUICKTS ?? `${process.env.HOME}/workspace/dquickts-build-minimal`,
      ...extraEnv,
    },
  });
  return { rc: r.status ?? 1, out: r.stdout ?? "", err: r.stderr ?? "" };
}

let server: ReturnType<typeof spawn> | null = null;
async function startServer(): Promise<void> {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  server = spawn(BUN, [path.join(ROOT, "src", "agentts-worker.ts"), "--state-dir", SERVER_DIR, "--port", String(PORT)], {
    stdout: "ignore",
    stderr: "ignore",
    env: { ...process.env },
  });
  // Load tolerance (defect 21): the server typically comes up in
  // ~0.4–1s (measured quiet and under CPU load), but the 10s
  // deadline expired once in a tier-1 (the 211 resumed run, Nov 24)
  // — the deadline is a liveness bound, not a performance assertion,
  // so 60s buys 6x headroom over the observed failure at no cost
  // when the server comes up fast (the poll returns as soon as
  // /health is OK). A server that never comes up still fails, after
  // 60s instead of 10s.
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      const res = await fetch(`${SERVER_URL}/health`);
      if (res.ok) return;
    } catch { /* not up yet */ }
    if (Date.now() > deadline) throw new Error("bra178 server did not come up");
    await sleep(50);
  }
}
async function stopServer(): Promise<void> {
  if (!server) return;
  const s = server;
  server = null;
  try {
    s.kill(9);
  } catch { /* already dead */ }
  await s.exited;
}

function readJson(p: string): Record<string, any> | null {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8")) as Record<string, any>;
  } catch {
    return null;
  }
}

/** Drive one collectRuns input through the CLI (submit + queue
 * run + result) and return the parsed result JSON, or null on a
 * CLI failure. The GC run is submitted into `driveState` (its own
 * queue entry lives there); the swept dir is `input.run.stateDir`
 * (a scratch dir, never the production state). */
function driveGc(
  runId: string,
  input: unknown,
  driveState: string,
): Record<string, any> | null {
  const inputFile = path.join(WORKDIR, `input-${runId}.json`);
  fs.writeFileSync(inputFile, JSON.stringify(input));
  const ownerFlag = (input as any)?.owner as string | undefined;
  const launchedByFlag = (input as any)?.launchedBy as string | undefined;
  const sub = cli([
    "run", GC_WF,
    "--run-id", runId,
    "--input-file", inputFile,
    "--state-dir", driveState,
    "--adapter", "direct", "--clock", "real", "--gates", "hold",
    ...(ownerFlag ? ["--owner", ownerFlag] : []),
    "--launched-by", launchedByFlag ?? "director",
  ]);
  check(sub.rc === 0, `SUBMIT: CLI run exits 0 for ${runId} (got ${sub.rc}: ${(sub.out + sub.err).slice(0, 200)})`);
  check(sub.out.includes(`RUN ${runId}`), `SUBMIT: submit prints RUN ${runId}`);
  if (sub.rc !== 0) return null;
  const drive = cli(["queue", "run", "--state-dir", driveState, "--gates", "hold"]);
  check(drive.rc === 0, `DRIVE: queue run exits 0 for ${runId} (got ${drive.rc}: ${(drive.out + drive.err).slice(0, 300)})`);
  if (drive.rc !== 0) return null;
  const res = cli(["result", runId, "--state-dir", driveState]);
  check(res.rc === 0, `RESULT: result exits 0 for ${runId} (got ${res.rc}: ${(res.out + res.err).slice(0, 300)})`);
  if (res.rc !== 0) return null;
  try {
    return JSON.parse(res.out) as Record<string, any>;
  } catch {
    fail(`RESULT: result for ${runId} is not JSON (got ${JSON.stringify(res.out.slice(0, 200))})`);
    return null;
  }
}

function gcInput(over: Record<string, any> = {}): Record<string, any> {
  return {
    project: { linearProject: "P-BRA-2", repo: REPO, stateDir: STATE_DIR, roster: {}, retentionDays: 30, ...over.project },
    run: {
      gcId: "BRA-178-GC",
      stateDir: path.join(WORKDIR, "swept"),
      archiveDir: path.join(WORKDIR, "swept", "archive"),
      now: NOW_ISO,
      ...over.run,
    },
    launchedBy: "director",
    owner: "owner-L-A",
    ...over.top,
  };
}

// ------------------------------------------------------------------ fixtures
interface FixtureRun {
  runId: string;
  status: string;
  keep?: boolean;
  /** Ledger finishedAt (done/failed) or journal last wallTs
   * (cancelled/live). Absent + no journal = undated. */
  finishedAt?: string;
  workflow?: string;
  frozenHash?: string;
  /** Absolute work dir path; created with a marker file. */
  workDir?: string;
  corruptJournal?: boolean;
  corruptRunEntry?: boolean;
  noJournal?: boolean;
  noRunEntry?: boolean;
  /** Done/failed without a ledger record (dated from the journal
   * when one exists, undated otherwise). */
  noLedger?: boolean;
  noBlobs?: boolean;
}

/** Seed a scratch state dir with fixture runs: queue.json +
 * journals + run entries + blobs + work dirs + ledger lines.
 * Cancelled runs get NO ledger record (the engine writes none
 * for them — host.ts); their date comes from the journal. */
function seedSweptDir(dir: string, runs: FixtureRun[]): void {
  fs.mkdirSync(path.join(dir, "journals"), { recursive: true });
  fs.mkdirSync(path.join(dir, "runs"), { recursive: true });
  fs.mkdirSync(path.join(dir, "blobs"), { recursive: true });
  fs.mkdirSync(path.join(dir, "slices"), { recursive: true });
  fs.mkdirSync(path.join(dir, "ledger"), { recursive: true });
  const queue: Record<string, unknown>[] = [];
  const ledgerLines: string[] = [];
  for (const r of runs) {
    const prefix = gcPrefixFor(r.runId);
    const workflow = r.workflow ?? "workflows/library/hello.ts";
    const entry: Record<string, unknown> = {
      runId: r.runId,
      workflowPath: workflow,
      adapter: "direct",
      status: r.status,
      ...(r.keep ? { keep: true } : {}),
      ...(r.frozenHash ? { frozenHash: r.frozenHash } : {}),
      ...(r.workDir ? { input: { run: { workDir: r.workDir } } } : {}),
      enqueuedAt: daysAgo(50),
    };
    queue.push(entry);
    if (!r.noJournal) {
      const wallTs = r.finishedAt ?? NOW_ISO;
      const lines = [
        JSON.stringify({ event: "lifecycle-started", runId: r.runId, wallTs: daysAgo(50) }),
        JSON.stringify({ event: "lifecycle-done", runId: r.runId, wallTs }),
      ];
      if (r.corruptJournal) lines.push("{not json");
      fs.writeFileSync(path.join(dir, "journals", prefix + ".journal"), lines.join("\n") + "\n");
    }
    if (!r.noRunEntry) {
      const snap = path.join(dir, "blobs", prefix + ".snap");
      const out = path.join(dir, "slices", prefix + ".out");
      const log = path.join(dir, "slices", prefix + ".log");
      if (r.corruptRunEntry) {
        fs.writeFileSync(path.join(dir, "runs", prefix + ".json"), "{corrupt");
      } else {
        fs.writeFileSync(
          path.join(dir, "runs", prefix + ".json"),
          JSON.stringify({
            runId: r.runId,
            status: r.status === "done" ? "done" : r.status === "failed" ? "failed" : "running",
            snap, out, log,
            env: {}, rc: 0, kind: "done", ordinal: 0, fork: null, parentForkId: null, branch: null,
            ...(r.frozenHash ? { frozenHash: r.frozenHash } : {}),
          }) + "\n",
        );
      }
      if (!r.noBlobs) {
        fs.writeFileSync(snap, "snap for " + r.runId + "\n");
        fs.writeFileSync(out, "out for " + r.runId + "\n");
        fs.writeFileSync(log, "log for " + r.runId + "\n");
      }
    }
    if (!r.noLedger && (r.status === "done" || r.status === "failed") && r.finishedAt !== undefined) {
      ledgerLines.push(JSON.stringify({
        version: 1,
        runId: r.runId,
        workflow,
        status: r.status,
        adapter: "direct",
        startedAt: daysAgo(50),
        finishedAt: r.finishedAt,
        wallMs: 1000,
        gateHoldMs: 0,
        traps: { total: 1, byType: {}, jobsCompleted: 0, jobsFailed: 0 },
        tokens: { total: null, reportedTraps: 0, totalTraps: 1 },
        error: null,
      }));
    }
    if (r.frozenHash) {
      const frozenDir = path.join(dir, "frozen", r.frozenHash);
      fs.mkdirSync(frozenDir, { recursive: true });
      fs.writeFileSync(path.join(frozenDir, "entry.ts"), "// frozen closure for " + r.frozenHash + "\n");
    }
    if (r.workDir) {
      fs.mkdirSync(r.workDir, { recursive: true });
      fs.writeFileSync(path.join(r.workDir, "marker.txt"), "work for " + r.runId + "\n");
    }
  }
  fs.writeFileSync(path.join(dir, "queue.json"), JSON.stringify(queue, null, 2) + "\n");
  fs.writeFileSync(path.join(dir, "ledger", "run-ledger.jsonl"), ledgerLines.join("\n") + (ledgerLines.length > 0 ? "\n" : ""));
}

function readQueue(dir: string): Record<string, any>[] {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, "queue.json"), "utf8")) as Record<string, any>[];
  } catch {
    return [];
  }
}

function ledgerLines(dir: string): Record<string, any>[] {
  const file = path.join(dir, "ledger", "run-ledger.jsonl");
  if (!fs.existsSync(file)) return [];
  const out: Record<string, any>[] = [];
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as Record<string, any>);
    } catch { /* a corrupt line is the ledger's business, not this helper's */ }
  }
  return out;
}

function collectedCount(dir: string, runId: string): number {
  return ledgerLines(dir).filter((l) => l.kind === "collected" && l.runId === runId).length;
}

/** Snapshot a swept dir for before/after comparison: the file list
 * + the queue + ledger contents (the two files GC may rewrite). */
function snapshot(dir: string): string {
  const files: string[] = [];
  const walk = (d: string, rel: string): void => {
    if (!fs.existsSync(d)) return;
    for (const name of fs.readdirSync(d).sort()) {
      const p = path.join(d, name);
      const r = rel === "" ? name : rel + "/" + name;
      const st = fs.statSync(p);
      if (st.isDirectory()) walk(p, r);
      else files.push(r + ":" + st.size);
    }
  };
  walk(dir, "");
  const queue = fs.existsSync(path.join(dir, "queue.json")) ? fs.readFileSync(path.join(dir, "queue.json"), "utf8") : "<missing>";
  const ledger = fs.existsSync(path.join(dir, "ledger", "run-ledger.jsonl"))
    ? fs.readFileSync(path.join(dir, "ledger", "run-ledger.jsonl"), "utf8")
    : "<missing>";
  return JSON.stringify({ files, queue, ledger });
}

/** Every journal line of a driven GC run stays well under the
 * ~60KB exec-trap stdout cap (a trap over the cap crashes the
 * host deterministically, so a completed run + bounded journal
 * lines prove the bound for these fixtures). */
function assertJournalBounded(driveState: string, runId: string): void {
  const journal = path.join(driveState, "journals", gcPrefixFor(runId) + ".journal");
  check(fs.existsSync(journal), `D-cap: the ${runId} journal exists`);
  if (!fs.existsSync(journal)) return;
  let max = 0;
  for (const line of fs.readFileSync(journal, "utf8").split("\n")) {
    if (line.length > max) max = line.length;
  }
  check(max < 60_000, `D-cap: the longest ${runId} journal line is ${max} bytes (< 60,000)`);
}

// ------------------------------------------------------------------ §A
function sectionA(): void {
  eq(GC_DEFAULT_RETENTION_DAYS, 30, "A policy: the retention default is 30 days");
  eq(GC_COLLECTED_REASON, "retention-expired", "A policy: the collected reason is retention-expired");
  check(GC_KNOWN_LIMIT.includes("frozen closures are never deleted"), "A policy: the known limit names frozen closures");
  check(!GC_KNOWN_LIMIT.includes("follow-up"), "A policy: queue keep verb landed, known limit no longer names it a follow-up");
  check(GC_KNOWN_LIMIT.includes("operator's to prune"), "A policy: the known limit names archive pruning");

  // classifyRun: the decision order is live -> kept -> undated -> age.
  {
    const base = { nowMs: NOW.getTime(), retentionDays: 30 };
    eq(classifyRun({ ...base, status: "running", keep: false, finishedAt: daysAgo(400) }).decision, "skip", "A classify: a running run never collects, at any age");
    eq(classifyRun({ ...base, status: "running", keep: false, finishedAt: daysAgo(400) }).reason, "live", "A classify: a running run skips as live");
    eq(classifyRun({ ...base, status: "held", keep: false, finishedAt: daysAgo(400) }).reason, "live", "A classify: a held run skips as live (held is not terminal)");
    eq(classifyRun({ ...base, status: "queued", keep: false, finishedAt: null }).reason, "live", "A classify: a queued run skips as live");
    eq(classifyRun({ ...base, status: "done", keep: true, finishedAt: daysAgo(400) }).reason, "kept", "A classify: a kept run never collects, at any age");
    eq(classifyRun({ ...base, status: "failed", keep: true, finishedAt: daysAgo(400) }).reason, "kept", "A classify: a kept failed run skips as kept");
    eq(classifyRun({ ...base, status: "done", keep: false, finishedAt: null }).reason, "undated", "A classify: a terminal run with no date skips as undated");
    eq(classifyRun({ ...base, status: "done", keep: false, finishedAt: "not-a-date" }).reason, "undated", "A classify: an unparseable finishedAt skips as undated");
    eq(classifyRun({ ...base, status: "done", keep: false, finishedAt: daysAgo(5) }).reason, "too-young", "A classify: a 5-day-old run skips as too-young");
    const old = classifyRun({ ...base, status: "done", keep: false, finishedAt: daysAgo(40) });
    eq(old.decision, "collect", "A classify: a 40-day-old run collects");
    eq(old.reason, null, "A classify: a collect carries no skip reason");
    check(Math.abs((old.ageDays ?? 0) - 40) < 0.001, "A classify: the age is 40 days");
    eq(classifyRun({ ...base, status: "cancelled", keep: false, finishedAt: daysAgo(40) }).decision, "collect", "A classify: a cancelled run dated from its journal collects when old");
    eq(classifyRun({ ...base, status: "done", keep: false, finishedAt: daysAgo(30) }).decision, "collect", "A classify: exactly at the retention boundary collects");
    eq(classifyRun({ ...base, status: "done", keep: false, finishedAt: daysAgo(29) }).decision, "skip", "A classify: one day inside the retention skips");
    eq(classifyRun({ ...base, status: "done", keep: false, finishedAt: daysAgo(400) }).decision, "collect", "A classify: a failed run collects like a done run");
    eq(classifyRun({ ...base, status: "weird", keep: false, finishedAt: daysAgo(400) }).decision, "skip", "A classify: an unknown status never collects");
  }

  // Statuses.
  eq(isTerminalStatus("done"), true, "A status: done is terminal");
  eq(isTerminalStatus("failed"), true, "A status: failed is terminal");
  eq(isTerminalStatus("cancelled"), true, "A status: cancelled is terminal");
  eq(isTerminalStatus("running"), false, "A status: running is not terminal");
  eq(isLiveStatus("held"), true, "A status: held is live");
  eq(isLiveStatus("done"), false, "A status: done is not live");
  check(JSON.stringify([...GC_TERMINAL_STATUSES].sort()) === JSON.stringify(["cancelled", "done", "failed"]), "A status: the terminal set is done/failed/cancelled");

  // Path helpers.
  eq(gcPrefixFor("trap/child"), "trap_child", "A prefix: a child run id flattens to one name");
  eq(gcPrefixFor("run-plain"), "run-plain", "A prefix: a plain run id is unchanged");
  eq(normalizePath("/a/b/../c/./d"), "/a/c/d", "A path: normalization resolves .. and .");
  eq(isPathUnder("/s/state/work-x", "/s/state"), true, "A path: a work dir under the state dir is under it");
  eq(isPathUnder("/s/state", "/s/state"), false, "A path: the state dir itself is not under itself");
  eq(isPathUnder("/s/state2/work", "/s/state"), false, "A path: a sibling prefix is not under");
  eq(isPathUnder("/s/state/../other", "/s/state"), false, "A path: a .. escape is not under");
  eq(archivePathFor("/s/state/archive", "run-a"), "/s/state/archive/run-a", "A archive: the archive path is archive/<runId>");
  eq(archivePathFor("/s/state/archive", "trap/child"), "/s/state/archive/trap_child", "A archive: a child run id flattens in the archive");

  // Live paths: the explicit delete list, with the guards.
  {
    const live = livePathsForRun({
      stateDir: "/s/state",
      archiveDir: "/s/state/archive",
      runId: "run-a",
      workDir: "/s/state/work-a",
      snap: null, out: null, log: null,
    });
    check(live.paths.includes("/s/state/journals/run-a.journal"), "A paths: the journal is deleted");
    check(live.paths.includes("/s/state/runs/run-a.json"), "A paths: the run entry is deleted");
    check(live.paths.includes("/s/state/runs/run-a.json.bak"), "A paths: the run entry .bak is deleted");
    check(live.paths.includes("/s/state/runs/run-a.gate-answers.json"), "A paths: the gate-answers file is deleted");
    check(live.paths.includes("/s/state/blobs/run-a.snap"), "A paths: the snap blob is deleted");
    check(live.paths.includes("/s/state/slices/run-a.out"), "A paths: the out slice is deleted");
    check(live.paths.includes("/s/state/slices/run-a.log"), "A paths: the log slice is deleted");
    check(live.paths.includes("/s/state/work-a"), "A paths: the work dir under the state dir is deleted");
    check(!live.paths.some((p) => p.includes("frozen")), "A paths: frozen closures are never in the delete list");
    eq(live.excludedWorkDir, false, "A paths: a work dir under the state dir is not excluded");
    const self = livePathsForRun({ stateDir: "/s/state", archiveDir: "/s/state/archive", runId: "run-a", workDir: "/s/state", snap: null, out: null, log: null });
    check(!self.paths.includes("/s/state"), "A paths: the state dir itself is never deleted");
    eq(self.excludedWorkDir, true, "A paths: the state dir as work dir is excluded");
    const outside = livePathsForRun({ stateDir: "/s/state", archiveDir: "/s/state/archive", runId: "run-a", workDir: "/elsewhere/work", snap: null, out: null, log: null });
    check(!outside.paths.includes("/elsewhere/work"), "A paths: a work dir outside the state dir is never deleted");
    eq(outside.excludedWorkDir, true, "A paths: an outside work dir is excluded");
    const arch = livePathsForRun({ stateDir: "/s/state", archiveDir: "/s/state/archive", runId: "run-a", workDir: "/s/state/archive/run-a", snap: null, out: null, log: null });
    check(!arch.paths.includes("/s/state/archive/run-a"), "A paths: a work dir under the archive dir is never deleted");
    eq(arch.excludedWorkDir, true, "A paths: an archive work dir is excluded");
    const custom = livePathsForRun({
      stateDir: "/s/state", archiveDir: "/s/state/archive", runId: "run-a", workDir: null,
      snap: "/custom/snap.bin", out: "/custom/out.txt", log: null,
    });
    check(custom.paths.includes("/custom/snap.bin"), "A paths: a run entry's non-conventional snap is deleted");
    check(custom.paths.includes("/custom/out.txt"), "A paths: a run entry's non-conventional out is deleted");
  }

  // Sweep summary parsing.
  {
    const good = JSON.stringify({
      ok: true, gcId: "G", now: NOW_ISO, retentionDays: 30,
      runs: [{ runId: "r1", status: "done", keep: false, workflow: "w", finishedAt: daysAgo(40), frozenHash: null, workDir: null, snap: null, out: null, log: null }],
      alreadyCollected: ["r0"],
    });
    const s = parseSweepSummary(good);
    eq(s.runs.length, 1, "A sweep: one run parses");
    eq(s.runs[0]?.runId, "r1", "A sweep: the run id parses");
    eq(s.alreadyCollected[0], "r0", "A sweep: already-collected parses");
    const withNoise = "some log line\n" + good + "\n";
    eq(parseSweepSummary(withNoise).gcId, "G", "A sweep: the JSON line is found among log lines");
    let threw = false;
    try { parseSweepSummary("no json here"); } catch { threw = true; }
    check(threw, "A sweep: no JSON line throws");
    threw = false;
    try { parseSweepSummary(JSON.stringify({ ok: false, gcId: "G", now: NOW_ISO, retentionDays: 30, runs: [], alreadyCollected: [] })); } catch { threw = true; }
    check(threw, "A sweep: ok false throws");
    threw = false;
    try {
      parseSweepSummary(JSON.stringify({ ok: true, gcId: "G", now: NOW_ISO, retentionDays: 30, runs: [{ runId: "r1" }], alreadyCollected: [] }));
    } catch { threw = true; }
    check(threw, "A sweep: a malformed run throws");
  }

  // Collect / ledger / finalize line parsing.
  {
    eq(parseCollectLine("COLLECTED run-a /s/archive/run-a\n", "run-a"), "/s/archive/run-a", "A collect: the archive path parses");
    let threw = false;
    try { parseCollectLine("COLLECTED run-b /s/archive/run-b\n", "run-a"); } catch { threw = true; }
    check(threw, "A collect: a line naming the wrong run throws");
    threw = false;
    try { parseCollectLine("nothing here\n", "run-a"); } catch { threw = true; }
    check(threw, "A collect: no COLLECTED line throws");
    eq(parseLedgerLine("LEDGER-APPENDED run-a\n", "run-a"), "appended", "A ledger: APPENDED parses");
    eq(parseLedgerLine("LEDGER-DUPLICATE run-a\n", "run-a"), "duplicate", "A ledger: DUPLICATE parses");
    threw = false;
    try { parseLedgerLine("LEDGER-APPENDED run-b\n", "run-a"); } catch { threw = true; }
    check(threw, "A ledger: a line naming the wrong run throws");
    const fin = parseFinalizeLine("QUEUE-REWROTE 2 5\n", 2);
    eq(fin.removed, 2, "A finalize: removed parses");
    eq(fin.remaining, 5, "A finalize: remaining parses");
    threw = false;
    try { parseFinalizeLine("QUEUE-REWROTE 1 5\n", 2); } catch { threw = true; }
    check(threw, "A finalize: a removed count that disagrees with the collected count throws");
    eq(trapErrorMessage(""), "(no output)", "A error: empty output");
    eq(trapErrorMessage("SWEEP-ERROR boom\nsecond line"), "SWEEP-ERROR boom", "A error: first line only");
  }

  // Script builders: shape only (the §D cases drive them).
  {
    const sweep = sweepScript({ stateDir: "/s/state", archiveDir: "/s/archive", gcId: "G", now: NOW_ISO, retentionDays: 30 });
    check(sweep.includes("queue.json"), "A script: the sweep reads queue.json");
    check(sweep.includes("run-ledger.jsonl"), "A script: the sweep reads the ledger");
    check(sweep.includes("SWEEP-ERROR"), "A script: the sweep names its refusal");
    check(sweep.includes("GC_SWEEP_PY"), "A script: the sweep is an inline python heredoc");
    check(sweep.includes("50000"), "A script: the sweep carries the ~50KB bound");
    check(!sweep.includes("scripts/"), "A script: the sweep needs no separate script");
    const collect = collectRunScript({
      stateDir: "/s/state", archiveDir: "/s/archive", runId: "run-a",
      finishedAt: daysAgo(40), workflow: "w", frozenHash: "h1", collectedAt: NOW_ISO,
      deletePaths: ["/s/state/journals/run-a.journal"], journalPath: "/s/state/journals/run-a.journal",
      runEntryPath: "/s/state/runs/run-a.json",
    });
    check(collect.includes("cp -a"), "A script: the collect archives with cp -a");
    check(collect.includes("rm -rf"), "A script: the collect deletes with rm -rf");
    check(collect.includes("run.json"), "A script: the collect writes run.json into the archive");
    check(collect.includes("COLLECTED"), "A script: the collect prints a COLLECTED line");
    check(collect.includes("GC_RUNJSON_PY"), "A script: run.json is written by an inline python heredoc");
    check(!collect.includes("scripts/"), "A script: the collect needs no separate script");
    const ledger = appendLedgerScript({ stateDir: "/s/state", runId: "run-a", recordJson: "{}" });
    check(ledger.includes("LEDGER-DUPLICATE"), "A script: the ledger trap checks for a duplicate first");
    check(ledger.includes("LEDGER-APPENDED"), "A script: the ledger trap prints LEDGER-APPENDED");
    const fin = finalizeQueueScript({ stateDir: "/s/state", collectedRunIds: ["run-a"] });
    check(fin.includes("queue.lock"), "A script: the finalize takes the enqueue lock");
    check(fin.includes("holder.json"), "A script: the finalize writes a lock holder record");
    check(fin.includes('copyfile(queue_path, queue_path + ".bak")'), "A script: the finalize backs up the previous good queue");
    check(fin.includes("QUEUE-REWROTE"), "A script: the finalize prints QUEUE-REWROTE");
    check(fin.includes("30000"), "A script: the finalize carries the 30s stale/wait windows");
  }

  // The collected-record shape: gc.ts mirrors src/run-ledger.ts.
  {
    const viaGc = JSON.parse(collectedRecordJson({
      runId: "run-a", workflow: "w", finishedAt: daysAgo(40),
      archivePath: "/s/archive/run-a", reason: GC_COLLECTED_REASON, collectedAt: NOW_ISO,
    })) as Record<string, any>;
    const viaEngine = buildCollectedRecord({
      runId: "run-a", workflow: "w", finishedAt: daysAgo(40),
      archivePath: "/s/archive/run-a", reason: GC_COLLECTED_REASON, collectedAt: NOW_ISO,
    }) as unknown as Record<string, any>;
    check(JSON.stringify(viaGc) === JSON.stringify(viaEngine), "A record: gc.ts's collected record is byte-identical in shape to run-ledger.ts's");
    eq(viaGc.kind, "collected", "A record: the kind is collected");
    eq(viaGc.status, "collected", "A record: the status is collected, never done/failed");
    eq(viaGc.wallMs, null, "A record: a collection measures no wall time");
    eq(viaGc.tokens?.total, null, "A record: a collection measures no tokens");
    eq(viaGc.collected?.archivePath, "/s/archive/run-a", "A record: the archive path is named");
    eq(viaGc.collected?.reason, "retention-expired", "A record: the reason is named");
    check(isCollectedRecord(viaGc), "A record: the type guard recognizes a collected record");
    check(!isCollectedRecord({ version: 1, runId: "r", workflow: "w", status: "done" }), "A record: the guard rejects a terminal-run record");
    // Append-once: exactly one collected record per run, ever.
    const ledgerTmp = path.join(WORKDIR, "ledger-append-test.jsonl");
    if (fs.existsSync(ledgerTmp)) fs.unlinkSync(ledgerTmp);
    eq(appendCollectedRecord(ledgerTmp, viaEngine), "appended", "A append: the first append writes the record");
    eq(appendCollectedRecord(ledgerTmp, viaEngine), "duplicate", "A append: the second append writes no duplicate");
    const loaded = loadLedger(ledgerTmp);
    eq(collectedRecordsFor(loaded.entries, "run-a").length, 1, "A append: the ledger holds exactly one collected record for the run");
    eq(loaded.entries.length, 1, "A append: the ledger holds exactly one line in total");
    // A collected record never feeds the cost model or the audit's
    // done-run count: null measurements are skipped everywhere.
    eq(meanWallMsForWorkflow(loaded.entries, "w"), null, "A append: the cost model sees no wall time in a collected record");
    eq(meanTokensForWorkflow(loaded.entries, "w"), null, "A append: the cost model sees no tokens in a collected record");
  }

  // Report builder.
  {
    const rep = buildGcReport({
      gcId: "BRA-178-A", verdict: "done", dryRun: false, owner: "L-A",
      collected: [{ runId: "r1", archivePath: "/a/r1", finishedAt: daysAgo(40), ageDays: 40 }],
      skipped: [{ runId: "r2", reason: "kept" }],
      cancelChecked: true, cancelled: false,
    });
    eq(rep.verdict, "done", "A report: verdict done");
    eq(rep.archived, 1, "A report: archived counts the collected runs");
    check(rep.knownLimit === GC_KNOWN_LIMIT, "A report: the known limit is carried verbatim");
    const rep2 = buildGcReport({
      gcId: "BRA-178-A2", verdict: "failed", dryRun: false, owner: "L-A",
      collected: [], skipped: [], cancelChecked: true, cancelled: true,
    });
    check(rep2.notes.some((n) => n.includes("cancelled")), "A report: a cancelled run is named in notes");
    const rep3 = buildGcReport({
      gcId: "BRA-178-A3", verdict: "done", dryRun: false, owner: "L-A",
      collected: [], skipped: [], cancelChecked: true, cancelled: false,
    });
    check(rep3.notes.some((n) => n.includes("nothing eligible")), "A report: an empty collection is named in notes");
  }
}

// ------------------------------------------------------------------ §B
function sectionB(): void {
  const r = spawnSync(BUN, [path.join(ROOT, "src", "cli.ts"), "check", GC_WF], {
    encoding: "utf8",
    cwd: ROOT,
    env: { ...process.env },
  });
  check(r.status === 0, `B check: agentts check exits 0 on gc.ts (got ${r.status}: ${(r.stdout + r.stderr).slice(0, 300)})`);
  check(
    r.stdout.includes("CHECK OK") && r.stdout.includes("entry collectRuns(GarbageCollectInput)"),
    `B check: entry is collectRuns(GarbageCollectInput) (got ${JSON.stringify(r.stdout.slice(0, 200))})`,
  );
}

// ------------------------------------------------------------------ §C
function sectionC(): void {
  const inv = readJson(path.join(ROOT, "suite-inventory.json"));
  const sections = Array.isArray((inv as any)?.sections) ? (inv as any).sections : [];
  const bra178 = sections.find((s: any) => s.slug === "bra178");
  check(!!bra178, "C inventory: suite-inventory.json has a bra178 section");
  eq(bra178?.file, "tests/test-bra178.ts", "C inventory: bra178 file is tests/test-bra178.ts");
  eq(bra178?.tier, 1, "C inventory: bra178 is tier 1");
  const runSh = fs.readFileSync(path.join(ROOT, "run.sh"), "utf8");
  check(runSh.includes("section bra178 1"), "C inventory: run.sh has a bra178 section");
  const readme = fs.readFileSync(path.join(ROOT, "workflows", "README.md"), "utf8");
  check(readme.includes("### 1.21"), "C inventory: workflows/README.md has §1.21 (gc)");
  check(readme.includes("| gc |"), "C inventory: workflows/README.md §1 table has the gc row");
  const changelog = fs.readFileSync(path.join(REPO, "CHANGELOG.md"), "utf8");
  check(changelog.includes("BRA-178"), "C inventory: CHANGELOG.md has a BRA-178 entry");
}

// ------------------------------------------------------------------ §D
async function sectionD(): Promise<void> {
  await startServer();
  try {
    // D1: an old completed run is collected.
    {
      const swept = path.join(WORKDIR, "d1-swept");
      const driveState = path.join(WORKDIR, "d1-drive");
      const workDir = path.join(swept, "work-run-old-1");
      seedSweptDir(swept, [
        { runId: "run-old-1", status: "done", finishedAt: daysAgo(40), frozenHash: "frozen-old-1", workDir },
      ]);
      const input = gcInput({
        project: { stateDir: driveState },
        run: { gcId: "BRA-178-D1", stateDir: swept, archiveDir: path.join(swept, "archive"), runId: "run-bra178-D1" },
      });
      const res = driveGc("run-bra178-D1", input, driveState);
      eq(res?.verdict, "done", "D1 collect: verdict done", JSON.stringify(res)?.slice(0, 300));
      eq((res?.collected as any[])?.length, 1, "D1 collect: exactly one run collected");
      eq((res?.collected as any[])?.[0]?.runId, "run-old-1", "D1 collect: run-old-1 collected");
      eq((res?.collected as any[])?.[0]?.archivePath, path.join(swept, "archive", "run-old-1"), "D1 collect: the archive path is named");
      check(Math.abs(((res?.collected as any[])?.[0]?.ageDays ?? 0) - 40) < 0.01, "D1 collect: the age is 40 days");
      eq((res?.skipped as any[])?.length, 0, "D1 collect: nothing skipped");
      eq(res?.archived, 1, "D1 collect: archived is 1");
      eq(res?.cancelChecked, true, "D1 collect: the cancel check ran");
      check(readQueue(swept).find((e) => e.runId === "run-old-1") === undefined, "D1 collect: the queue entry is gone");
      check(!fs.existsSync(path.join(swept, "journals", "run-old-1.journal")), "D1 collect: the journal is gone from live");
      check(!fs.existsSync(workDir), "D1 collect: the work dir is gone");
      check(!fs.existsSync(path.join(swept, "blobs", "run-old-1.snap")), "D1 collect: the snap blob is gone");
      check(!fs.existsSync(path.join(swept, "slices", "run-old-1.out")), "D1 collect: the out slice is gone");
      check(!fs.existsSync(path.join(swept, "slices", "run-old-1.log")), "D1 collect: the log slice is gone");
      check(!fs.existsSync(path.join(swept, "runs", "run-old-1.json")), "D1 collect: the run entry is gone");
      const archive = path.join(swept, "archive", "run-old-1");
      check(fs.existsSync(path.join(archive, "journal")), "D1 collect: the archive holds the journal");
      check(fs.readFileSync(path.join(archive, "journal"), "utf8").includes("lifecycle-started"), "D1 collect: the archived journal is the run's journal");
      check(fs.existsSync(path.join(archive, "run-entry.json")), "D1 collect: the archive holds the run entry");
      const runJson = readJson(path.join(archive, "run.json"));
      check(!!runJson, "D1 collect: the archive holds run.json");
      eq(runJson?.queueEntry?.runId, "run-old-1", "D1 collect: run.json carries the queue entry");
      eq(runJson?.ledgerRecord?.runId, "run-old-1", "D1 collect: run.json carries the ledger record");
      eq(runJson?.ledgerRecord?.finishedAt, daysAgo(40), "D1 collect: run.json's ledger record carries finishedAt");
      eq(runJson?.frozenHash, "frozen-old-1", "D1 collect: run.json carries the frozen hash");
      eq(collectedCount(swept, "run-old-1"), 1, "D1 collect: the ledger has exactly one collected record for the run");
      const rec = ledgerLines(swept).find((l) => l.kind === "collected" && l.runId === "run-old-1");
      eq(rec?.collected?.archivePath, path.join(swept, "archive", "run-old-1"), "D1 collect: the collected record names the archive path");
      eq(rec?.collected?.reason, "retention-expired", "D1 collect: the collected record names the reason");
      eq(rec?.status, "collected", "D1 collect: the collected record's status is collected, never done/failed");
      check(fs.existsSync(path.join(swept, "frozen", "frozen-old-1", "entry.ts")), "D1 collect: the frozen closure survives (never deleted in v0)");
      const again = cli(["result", "run-old-1", "--state-dir", swept]);
      check(again.out.includes("pending"), "D1 collect: the collected run has no recorded outcome (result says pending, not done)");
      // Driving the swept queue completes nothing for the collected
      // run — with no queue entry, no journal, and no snapshot
      // there is nothing to resume from.
      const redrive = cli(["queue", "run", "--state-dir", swept, "--gates", "hold"]);
      check(redrive.rc === 0, `D1 collect: re-driving the swept queue exits 0 (got ${redrive.rc})`);
      check(!redrive.out.includes("run-old-1"), "D1 collect: re-driving the swept queue never completes run-old-1");
      // The GC run's own journal carries one event per collected
      // run: sweep + cancel + collect + ledger + finalize = 5 exec
      // traps, so 5 trap-result events.
      const journal = path.join(driveState, "journals", "run-bra178-D1.journal");
      const trapResults = fs.readFileSync(journal, "utf8").split("\n").filter((l) => l.includes('"event":"trap-result"')).length;
      eq(trapResults, 5, "D1 collect: the GC journal carries 5 trap-result events (one per step, one per collected run)");
      assertJournalBounded(driveState, "run-bra178-D1");
    }

    // D2: a kept run older than the retention is NOT collected.
    {
      const swept = path.join(WORKDIR, "d2-swept");
      const driveState = path.join(WORKDIR, "d2-drive");
      const workDir = path.join(swept, "work-run-kept-1");
      seedSweptDir(swept, [
        { runId: "run-kept-1", status: "done", keep: true, finishedAt: daysAgo(40), workDir },
      ]);
      const before = snapshot(swept);
      const input = gcInput({
        project: { stateDir: driveState },
        run: { gcId: "BRA-178-D2", stateDir: swept, archiveDir: path.join(swept, "archive"), runId: "run-bra178-D2" },
      });
      const res = driveGc("run-bra178-D2", input, driveState);
      eq(res?.verdict, "done", "D2 kept: verdict done", JSON.stringify(res)?.slice(0, 300));
      eq((res?.collected as any[])?.length, 0, "D2 kept: nothing collected");
      eq((res?.skipped as any[])?.[0]?.runId, "run-kept-1", "D2 kept: the kept run is skipped");
      eq((res?.skipped as any[])?.[0]?.reason, "kept", "D2 kept: the skip reason is kept");
      check(readQueue(swept).find((e) => e.runId === "run-kept-1") !== undefined, "D2 kept: the queue entry is still there");
      check(fs.existsSync(path.join(swept, "journals", "run-kept-1.journal")), "D2 kept: the journal is still there");
      check(fs.existsSync(workDir), "D2 kept: the work dir is still there");
      eq(collectedCount(swept, "run-kept-1"), 0, "D2 kept: the ledger gains no collected record");
      check(!fs.existsSync(path.join(swept, "archive")), "D2 kept: no archive dir is created when nothing is collected");
      eq(snapshot(swept), before, "D2 kept: the swept dir is unchanged");
      assertJournalBounded(driveState, "run-bra178-D2");
    }

    // D3: a running run and a held run are never collected at any age.
    {
      const swept = path.join(WORKDIR, "d3-swept");
      const driveState = path.join(WORKDIR, "d3-drive");
      seedSweptDir(swept, [
        { runId: "run-live-1", status: "running", finishedAt: NOW_ISO },
        { runId: "run-held-1", status: "held", finishedAt: NOW_ISO },
      ]);
      const input = gcInput({
        project: { stateDir: driveState },
        run: { gcId: "BRA-178-D3", stateDir: swept, archiveDir: path.join(swept, "archive"), runId: "run-bra178-D3" },
      });
      const res = driveGc("run-bra178-D3", input, driveState);
      eq(res?.verdict, "done", "D3 live: verdict done", JSON.stringify(res)?.slice(0, 300));
      eq((res?.collected as any[])?.length, 0, "D3 live: nothing collected");
      const skipped = (res?.skipped as any[]) ?? [];
      eq(skipped.find((s: any) => s.runId === "run-live-1")?.reason, "live", "D3 live: the running run skips as live");
      eq(skipped.find((s: any) => s.runId === "run-held-1")?.reason, "live", "D3 live: the held run skips as live");
      check(readQueue(swept).length === 2, "D3 live: both queue entries are still there");
      assertJournalBounded(driveState, "run-bra178-D3");
    }

    // D4: a young terminal run is NOT collected; an undated terminal
    // run is never collected either.
    {
      const swept = path.join(WORKDIR, "d4-swept");
      const driveState = path.join(WORKDIR, "d4-drive");
      seedSweptDir(swept, [
        { runId: "run-young-1", status: "done", finishedAt: daysAgo(5) },
        { runId: "run-undated-1", status: "done", noLedger: true, noJournal: true },
      ]);
      const input = gcInput({
        project: { stateDir: driveState },
        run: { gcId: "BRA-178-D4", stateDir: swept, archiveDir: path.join(swept, "archive"), runId: "run-bra178-D4" },
      });
      const res = driveGc("run-bra178-D4", input, driveState);
      eq(res?.verdict, "done", "D4 young: verdict done", JSON.stringify(res)?.slice(0, 300));
      eq((res?.collected as any[])?.length, 0, "D4 young: nothing collected");
      const skipped = (res?.skipped as any[]) ?? [];
      eq(skipped.find((s: any) => s.runId === "run-young-1")?.reason, "too-young", "D4 young: the young run skips as too-young");
      eq(skipped.find((s: any) => s.runId === "run-undated-1")?.reason, "undated", "D4 young: the undated run skips as undated");
      check(readQueue(swept).length === 2, "D4 young: both queue entries are still there");
      assertJournalBounded(driveState, "run-bra178-D4");
    }

    // D5: two runs sharing one frozen hash — collect one, the other
    // still resumes (the frozen closure survives).
    {
      const swept = path.join(WORKDIR, "d5-swept");
      const driveState = path.join(WORKDIR, "d5-drive");
      const workDir = path.join(swept, "work-run-shared-old");
      seedSweptDir(swept, [
        { runId: "run-shared-old", status: "done", finishedAt: daysAgo(40), workDir },
      ]);
      // The surviving run is submitted for real (not hand-seeded),
      // so its queue entry + frozen closure are engine-built. It
      // stays queued while GC runs.
      const helloInput = path.join(WORKDIR, "d5-hello-input.json");
      fs.writeFileSync(helloInput, JSON.stringify({ name: "D5" }));
      const sub = cli([
        "run", HELLO_WF,
        "--run-id", "run-shared-new",
        "--input-file", helloInput,
        "--state-dir", swept,
        "--adapter", "direct", "--clock", "real", "--gates", "hold",
        "--launched-by", "director",
      ]);
      check(sub.rc === 0, `D5 shared: the surviving run submits (got ${sub.rc}: ${(sub.out + sub.err).slice(0, 200)})`);
      const queuedEntry = readQueue(swept).find((e) => e.runId === "run-shared-new");
      const sharedHash = typeof queuedEntry?.frozenHash === "string" ? queuedEntry.frozenHash : "";
      check(sharedHash !== "", "D5 shared: the submitted run has a frozen hash");
      check(fs.existsSync(path.join(swept, "frozen", sharedHash)), "D5 shared: the frozen closure exists before GC");
      // The old run shares the hash: patch its queue entry to carry
      // the same frozenHash the engine computed for hello.ts.
      const q = readQueue(swept);
      const oldEntry = q.find((e) => e.runId === "run-shared-old");
      if (oldEntry) oldEntry.frozenHash = sharedHash;
      fs.writeFileSync(path.join(swept, "queue.json"), JSON.stringify(q, null, 2) + "\n");
      const input = gcInput({
        project: { stateDir: driveState },
        run: { gcId: "BRA-178-D5", stateDir: swept, archiveDir: path.join(swept, "archive"), runId: "run-bra178-D5" },
      });
      const res = driveGc("run-bra178-D5", input, driveState);
      eq(res?.verdict, "done", "D5 shared: verdict done", JSON.stringify(res)?.slice(0, 300));
      eq((res?.collected as any[])?.length, 1, "D5 shared: exactly one run collected");
      eq((res?.collected as any[])?.[0]?.runId, "run-shared-old", "D5 shared: the old run is the one collected");
      check(fs.existsSync(path.join(swept, "frozen", sharedHash)), "D5 shared: the frozen closure survives the collection");
      check(fs.existsSync(path.join(swept, "frozen", sharedHash, "workflows", "library", "hello.ts")), "D5 shared: the frozen workflow source survives");
      const survivor = readQueue(swept).find((e) => e.runId === "run-shared-new");
      check(survivor !== undefined && survivor.status === "queued", "D5 shared: the surviving run's queue entry is intact and still queued");
      // The surviving run still resumes: drive the swept queue and
      // it completes.
      const drive = cli(["queue", "run", "--state-dir", swept, "--gates", "hold"]);
      check(drive.rc === 0, `D5 shared: queue run drives the survivor (got ${drive.rc}: ${(drive.out + drive.err).slice(0, 300)})`);
      const result = cli(["result", "run-shared-new", "--state-dir", swept]);
      check(result.rc === 0, `D5 shared: the survivor has a result (got ${result.rc})`);
      check(result.out.includes("Hello, D5!"), "D5 shared: the survivor completed with its real greeting");
      assertJournalBounded(driveState, "run-bra178-D5");
    }

    // D6: dry-run plans exactly the eligible runs and collects nothing.
    {
      const swept = path.join(WORKDIR, "d6-swept");
      const driveState = path.join(WORKDIR, "d6-drive");
      seedSweptDir(swept, [
        { runId: "run-dry-old", status: "done", finishedAt: daysAgo(40) },
        { runId: "run-dry-kept", status: "done", keep: true, finishedAt: daysAgo(40) },
        { runId: "run-dry-young", status: "done", finishedAt: daysAgo(5) },
      ]);
      const before = snapshot(swept);
      const input = gcInput({
        project: { stateDir: driveState },
        run: { gcId: "BRA-178-D6", stateDir: swept, archiveDir: path.join(swept, "archive"), dryRun: true, runId: "run-bra178-D6" },
      });
      const res = driveGc("run-bra178-D6", input, driveState);
      eq(res?.verdict, "dry-run", "D6 dry-run: verdict dry-run", JSON.stringify(res)?.slice(0, 300));
      eq((res?.collected as any[])?.length, 0, "D6 dry-run: nothing is collected");
      eq(res?.archived, 0, "D6 dry-run: archived is 0");
      eq((res?.planned as any[])?.length, 1, "D6 dry-run: exactly one run is planned");
      eq((res?.planned as any[])?.[0]?.runId, "run-dry-old", "D6 dry-run: the old run is the planned one");
      const skipped = (res?.skipped as any[]) ?? [];
      eq(skipped.find((s: any) => s.runId === "run-dry-kept")?.reason, "kept", "D6 dry-run: the kept run is planned as skipped");
      eq(skipped.find((s: any) => s.runId === "run-dry-young")?.reason, "too-young", "D6 dry-run: the young run is planned as skipped");
      eq(snapshot(swept), before, "D6 dry-run: the scratch state dir is unchanged afterwards");
      check(!fs.existsSync(path.join(swept, "archive")), "D6 dry-run: no archive dir is created");
      assertJournalBounded(driveState, "run-bra178-D6");
    }

    // D7: the cancel check refuses a cancelled runId before any
    // collection; the no-entry refusal reports cancelChecked false.
    {
      const swept = path.join(WORKDIR, "d7-swept");
      const driveState = path.join(WORKDIR, "d7-drive");
      seedSweptDir(swept, [
        { runId: "run-d7-old", status: "done", finishedAt: daysAgo(40) },
      ]);
      const before = snapshot(swept);
      const cancelState = path.join(WORKDIR, "d7-cancel-state");
      fs.mkdirSync(cancelState, { recursive: true });
      fs.writeFileSync(path.join(cancelState, "queue.json"), JSON.stringify([{ runId: "run-bra178-D7", status: "cancelled" }]));
      const input = gcInput({
        project: { stateDir: cancelState },
        run: { gcId: "BRA-178-D7", stateDir: swept, archiveDir: path.join(swept, "archive"), runId: "run-bra178-D7" },
      });
      const res = driveGc("run-bra178-D7", input, driveState);
      eq(res?.verdict, "failed", "D7 cancelled: verdict failed", JSON.stringify(res)?.slice(0, 300));
      eq(res?.cancelled, true, "D7 cancelled: cancelled is true");
      eq(res?.cancelChecked, true, "D7 cancelled: the cancel check ran");
      eq((res?.collected as any[])?.length, 0, "D7 cancelled: nothing collected");
      eq(snapshot(swept), before, "D7 cancelled: the swept dir is unchanged");
      check(!fs.existsSync(path.join(swept, "archive")), "D7 cancelled: no archive dir is created");
      assertJournalBounded(driveState, "run-bra178-D7");
      // D7b: no queue entry for the run — the check cannot verify
      // cancel status, so it refuses with cancelChecked false.
      const sweptB = path.join(WORKDIR, "d7b-swept");
      const driveStateB = path.join(WORKDIR, "d7b-drive");
      seedSweptDir(sweptB, [
        { runId: "run-d7b-old", status: "done", finishedAt: daysAgo(40) },
      ]);
      const beforeB = snapshot(sweptB);
      const noEntryState = path.join(WORKDIR, "d7b-noentry-state");
      fs.mkdirSync(noEntryState, { recursive: true });
      fs.writeFileSync(path.join(noEntryState, "queue.json"), JSON.stringify([{ runId: "some-other-run", status: "done" }]));
      const inputB = gcInput({
        project: { stateDir: noEntryState },
        run: { gcId: "BRA-178-D7B", stateDir: sweptB, archiveDir: path.join(sweptB, "archive"), runId: "run-bra178-D7B" },
      });
      const resB = driveGc("run-bra178-D7B", inputB, driveStateB);
      eq(resB?.verdict, "failed", "D7 no-entry: verdict failed", JSON.stringify(resB)?.slice(0, 300));
      eq(resB?.cancelled, false, "D7 no-entry: cancelled is false (the check never completed)");
      eq(resB?.cancelChecked, false, "D7 no-entry: cancelChecked is false — the refused() helper reads the live flag");
      check(((resB?.notes as string[]) ?? []).some((n) => n.includes("no queue entry")), "D7 no-entry: the failure names the missing queue entry");
      eq(snapshot(sweptB), beforeB, "D7 no-entry: the swept dir is unchanged");
      assertJournalBounded(driveStateB, "run-bra178-D7B");
      // D7c: a cancelled entry for this runId in the SWEPT queue
      // does NOT trigger the refusal — the cancel check reads the
      // project queue (the queue the run was submitted into), not
      // the swept queue. Regression guard for the 4694 filing: the
      // check must not follow the run.stateDir override. The swept
      // queue's cancelled entry is skipped as undated (no journal),
      // the old run is still collected, and the swept queue still
      // holds the cancelled entry afterwards.
      const sweptC = path.join(WORKDIR, "d7c-swept");
      const driveStateC = path.join(WORKDIR, "d7c-drive");
      seedSweptDir(sweptC, [
        { runId: "run-d7c-old", status: "done", finishedAt: daysAgo(40) },
        { runId: "run-bra178-D7C", status: "cancelled", noJournal: true },
      ]);
      const inputC = gcInput({
        project: { stateDir: driveStateC },
        run: { gcId: "BRA-178-D7C", stateDir: sweptC, archiveDir: path.join(sweptC, "archive"), runId: "run-bra178-D7C" },
      });
      const resC = driveGc("run-bra178-D7C", inputC, driveStateC);
      eq(resC?.verdict, "done", "D7c swept-cancelled: verdict done", JSON.stringify(resC)?.slice(0, 300));
      eq(resC?.cancelled, false, "D7c swept-cancelled: cancelled is false — the swept queue is not the cancel source");
      eq(resC?.cancelChecked, true, "D7c swept-cancelled: the cancel check ran (against the project queue)");
      eq((resC?.collected as any[])?.length, 1, "D7c swept-cancelled: exactly one run collected");
      eq((resC?.collected as any[])?.[0]?.runId, "run-d7c-old", "D7c swept-cancelled: run-d7c-old collected");
      check(readQueue(sweptC).some((e) => e.runId === "run-bra178-D7C" && e.status === "cancelled"), "D7c swept-cancelled: the swept queue still holds the cancelled entry for this runId");
      check(readQueue(sweptC).find((e) => e.runId === "run-d7c-old") === undefined, "D7c swept-cancelled: the collected run's queue entry is gone");
      assertJournalBounded(driveStateC, "run-bra178-D7C");
    }

    // D8: a corrupt journal — and a corrupt queue entry — in the set
    // refuse the WHOLE run and nothing is deleted.
    {
      const swept = path.join(WORKDIR, "d8-swept");
      const driveState = path.join(WORKDIR, "d8-drive");
      seedSweptDir(swept, [
        { runId: "run-d8-old", status: "done", finishedAt: daysAgo(40) },
        { runId: "run-d8-bad", status: "done", finishedAt: daysAgo(40), corruptJournal: true },
      ]);
      const before = snapshot(swept);
      const input = gcInput({
        project: { stateDir: driveState },
        run: { gcId: "BRA-178-D8", stateDir: swept, archiveDir: path.join(swept, "archive"), runId: "run-bra178-D8" },
      });
      const res = driveGc("run-bra178-D8", input, driveState);
      eq(res?.verdict, "failed", "D8 corrupt journal: verdict failed", JSON.stringify(res)?.slice(0, 300));
      check(((res?.notes as string[]) ?? []).some((n) => n.toLowerCase().includes("corrupt")), "D8 corrupt journal: the failure names the corruption");
      eq((res?.collected as any[])?.length, 0, "D8 corrupt journal: nothing collected");
      eq(snapshot(swept), before, "D8 corrupt journal: the swept dir is unchanged");
      check(!fs.existsSync(path.join(swept, "archive")), "D8 corrupt journal: no archive dir is created");
      assertJournalBounded(driveState, "run-bra178-D8");
      // D8b: a corrupt queue entry (no status string) refuses too.
      const sweptB = path.join(WORKDIR, "d8b-swept");
      const driveStateB = path.join(WORKDIR, "d8b-drive");
      fs.mkdirSync(path.join(sweptB, "journals"), { recursive: true });
      fs.mkdirSync(path.join(sweptB, "ledger"), { recursive: true });
      fs.writeFileSync(
        path.join(sweptB, "queue.json"),
        JSON.stringify([
          { runId: "run-d8q-1", workflowPath: "w", adapter: "direct", status: "done", enqueuedAt: daysAgo(50) },
          { runId: "run-d8q-2", workflowPath: "w", adapter: "direct", enqueuedAt: daysAgo(50) },
        ], null, 2) + "\n",
      );
      fs.writeFileSync(path.join(sweptB, "ledger", "run-ledger.jsonl"), "");
      const beforeB = snapshot(sweptB);
      const inputB = gcInput({
        project: { stateDir: driveStateB },
        run: { gcId: "BRA-178-D8B", stateDir: sweptB, archiveDir: path.join(sweptB, "archive"), runId: "run-bra178-D8B" },
      });
      const resB = driveGc("run-bra178-D8B", inputB, driveStateB);
      eq(resB?.verdict, "failed", "D8 corrupt queue: verdict failed", JSON.stringify(resB)?.slice(0, 300));
      check(((resB?.notes as string[]) ?? []).some((n) => n.toLowerCase().includes("corrupt")), "D8 corrupt queue: the failure names the corruption");
      eq(snapshot(sweptB), beforeB, "D8 corrupt queue: the swept dir is unchanged");
      assertJournalBounded(driveStateB, "run-bra178-D8B");
    }

    // D9: idempotency — run GC twice over the same scratch dir.
    {
      const swept = path.join(WORKDIR, "d9-swept");
      const driveStateA = path.join(WORKDIR, "d9a-drive");
      const driveStateB = path.join(WORKDIR, "d9b-drive");
      const workDir = path.join(swept, "work-run-d9-old");
      seedSweptDir(swept, [
        { runId: "run-d9-old", status: "done", finishedAt: daysAgo(40), workDir },
      ]);
      const inputA = gcInput({
        project: { stateDir: driveStateA },
        run: { gcId: "BRA-178-D9A", stateDir: swept, archiveDir: path.join(swept, "archive"), runId: "run-bra178-D9A" },
      });
      const resA = driveGc("run-bra178-D9A", inputA, driveStateA);
      eq(resA?.verdict, "done", "D9 first: verdict done", JSON.stringify(resA)?.slice(0, 300));
      eq((resA?.collected as any[])?.length, 1, "D9 first: one run collected");
      eq(collectedCount(swept, "run-d9-old"), 1, "D9 first: the ledger has one collected record");
      const afterFirst = snapshot(swept);
      const inputB = gcInput({
        project: { stateDir: driveStateB },
        run: { gcId: "BRA-178-D9B", stateDir: swept, archiveDir: path.join(swept, "archive"), runId: "run-bra178-D9B" },
      });
      const resB = driveGc("run-bra178-D9B", inputB, driveStateB);
      eq(resB?.verdict, "done", "D9 second: verdict done (no refusal)", JSON.stringify(resB)?.slice(0, 300));
      eq((resB?.collected as any[])?.length, 0, "D9 second: the second run reclaims nothing");
      const skippedB = (resB?.skipped as any[]) ?? [];
      eq(skippedB.find((s: any) => s.runId === "run-d9-old")?.reason, "already-collected", "D9 second: the collected run skips as already-collected");
      eq(collectedCount(swept, "run-d9-old"), 1, "D9 second: the ledger still has exactly ONE collected record for the run — no duplicate");
      eq(snapshot(swept), afterFirst, "D9 second: the swept dir is unchanged by the second run");
      check(fs.existsSync(path.join(swept, "archive", "run-d9-old", "journal")), "D9 second: the archive still holds the journal");
      assertJournalBounded(driveStateB, "run-bra178-D9B");
    }
    // D10: --keep on agentts run marks the queue entry kept.
    {
      const keepState = path.join(WORKDIR, "d10-state");
      fs.mkdirSync(keepState, { recursive: true });
      const helloInput = path.join(WORKDIR, "d10-hello-input.json");
      fs.writeFileSync(helloInput, JSON.stringify({ name: "D10" }));
      const sub = cli([
        "run", HELLO_WF,
        "--run-id", "run-d10-kept",
        "--input-file", helloInput,
        "--state-dir", keepState,
        "--adapter", "direct", "--clock", "real", "--gates", "hold",
        "--keep", "--launched-by", "director",
      ]);
      check(sub.rc === 0, `D10 keep: the --keep submit exits 0 (got ${sub.rc}: ${(sub.out + sub.err).slice(0, 200)})`);
      check(sub.out.includes("kept: true"), "D10 keep: the submit prints kept: true");
      const keptEntry = readQueue(keepState).find((e) => e.runId === "run-d10-kept");
      eq(keptEntry?.keep, true, "D10 keep: the queue entry carries keep: true");
      const sub2 = cli([
        "run", HELLO_WF,
        "--run-id", "run-d10-plain",
        "--input-file", helloInput,
        "--state-dir", keepState,
        "--adapter", "direct", "--clock", "real", "--gates", "hold",
        "--launched-by", "director",
      ]);
      check(sub2.rc === 0, `D10 keep: the plain submit exits 0 (got ${sub2.rc})`);
      const plainEntry = readQueue(keepState).find((e) => e.runId === "run-d10-plain");
      check(plainEntry?.keep === undefined, "D10 keep: without --keep the entry carries no keep flag (default false)");
    }
    // D11 (Dec 22 slice 4): human-mark verb queue keep/--unkeep,
    // each a separate CLI process (cross-shift shape); unknown
    // run refuses named, marking nothing.
    {
      const keepState = path.join(WORKDIR, "d10-state");
      const mark = cli(["queue", "keep", "run-d10-plain", "--state-dir", keepState]);
      check(mark.rc === 0 && mark.out.includes("run-d10-plain kept: true"),
        `D11 queue keep exits 0 naming the mark (got ${mark.rc}: ${(mark.out + mark.err).slice(0, 200)})`);
      eq(readQueue(keepState).find((e) => e.runId === "run-d10-plain")?.keep, true,
        "D11 queue keep sets keep: true on the entry (GC will skip it as kept)");
      const unmark = cli(["queue", "keep", "run-d10-plain", "--unkeep", "--state-dir", keepState]);
      check(unmark.rc === 0 && unmark.out.includes("kept: false"),
        `D11 --unkeep exits 0 (got ${unmark.rc})`);
      check(readQueue(keepState).find((e) => e.runId === "run-d10-plain")?.keep === undefined,
        "D11 --unkeep clears the flag (entry collectable again)");
      const unknown = cli(["queue", "keep", "run-nope", "--state-dir", keepState]);
      check(unknown.rc === 1 && /no queue entry for run run-nope/.test(unknown.err),
        `D11 hostile unknown run refuses named rc1 (got ${unknown.rc}: ${unknown.err.slice(0, 200)})`);
      eq(readQueue(keepState).find((e) => e.runId === "run-d10-kept")?.keep, true,
        "D11 other entries untouched by keep/unkeep/unknown");
    }
  } finally {
    await stopServer();
  }
}

// ------------------------------------------------------------------ main
sectionA();
sectionB();
sectionC();
await sectionD();
console.log(`\nbra178: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
