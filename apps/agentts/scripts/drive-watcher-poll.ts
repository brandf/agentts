#!/usr/bin/env bun
/**
 * drive-watcher-poll — the in-shell poll step of the drive-watcher
 * workflow (workflows/library/drive-watcher.ts). BACKLOG heading
 * 9594 (verified 2026-12-09): alarm when the queue says "running"
 * but no live process is advancing the drive; plus the Dec 9
 * delivery-latency leg: a delivery record nobody has recorded yet
 * triggers verification + record + relay in the trigger turn.
 *
 * One poll, no loop: the launcher (cron today, a loop periodic
 * tomorrow) owns the cadence. This script owns the filesystem:
 *   - <stateDir>/queue.json        run entries (status, enqueuedAt)
 *   - <stateDir>/deliveries/*.json delivery records by runId
 *   - <resumeDir>/progress.jsonl   tier-1 progress (mtime = advance)
 *   - ps output                     live-process evidence
 *   - watcher state file            seen deliveries + alarmed stale
 *                                   runs — the cross-shift record:
 *                                   a watcher restart re-reads it
 *                                   and never double-fires.
 *
 * Classification (conservative — doubt alarms, never suppresses):
 *   - unrecordedDelivery: delivery file whose runId is not in the
 *     watcher state's seen set. Recorded in state on this poll
 *     (unless --dry-run), so it triggers exactly once.
 *   - staleRun: queue status "running", enqueued longer than
 *     --stale-seconds ago, no ps line naming the runId or its
 *     resumeDir, AND progress.jsonl absent or not written within
 *     --stale-seconds. A live ps line OR fresh progress clears it.
 *     Alarmed once per runId (state), named in every summary while
 *     it stays stale so the trigger turn can re-check.
 *
 * Usage:
 *   bun scripts/drive-watcher-poll.ts --state-dir <dir>
 *     [--watcher-state <file>] [--now <ISO>] [--stale-seconds <n>]
 *     [--ps-file <file>] [--dry-run]
 * Tests ALWAYS pass a temp --state-dir + --ps-file + --now: a test
 * poll must never read the real queue or record real deliveries.
 *
 * Exit codes: 0 = poll ran (alarms are a result, not a failure);
 * 2 = bad arguments. One JSON summary line on stdout.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { execFileSync } from "node:child_process";

export interface WatcherState {
  seenDeliveries: Record<string, string>;
  alarmedStale: Record<string, string>;
}

export interface DeliveryAlarm {
  runId: string;
  deliveredAt: string | null;
  verdict: string | null;
}

export interface StaleAlarm {
  runId: string;
  enqueuedAt: string | null;
  ageSeconds: number;
  progressAgeSeconds: number | null;
  resumeDir: string | null;
  firstAlarm: boolean;
}

export interface PollSummary {
  unrecordedDeliveries: DeliveryAlarm[];
  staleRuns: StaleAlarm[];
  runningCount: number;
  deliveryCount: number;
  dryRun: boolean;
  note: string | null;
}

function arg(name: string, argv: string[]): string | null {
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : null;
}

function fail(message: string): never {
  console.log(JSON.stringify({ error: "args", message }));
  process.exit(2);
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

export function loadState(file: string): WatcherState {
  const raw = readJson(file) as Partial<WatcherState> | null;
  return {
    seenDeliveries:
      raw && typeof raw.seenDeliveries === "object" && raw.seenDeliveries !== null
        ? (raw.seenDeliveries as Record<string, string>)
        : {},
    alarmedStale:
      raw && typeof raw.alarmedStale === "object" && raw.alarmedStale !== null
        ? (raw.alarmedStale as Record<string, string>)
        : {},
  };
}

/** Pure classification, exported for unit checks: given the queue
 * entries, delivery records, ps text, progress mtimes and prior
 * state, name the alarms. No I/O. */
export function classify(args: {
  queue: { runId: string; status: string; enqueuedAt?: string; resumeDir?: string }[];
  deliveries: { runId: string; deliveredAt: string | null; verdict: string | null }[];
  psText: string;
  progressMtimeMs: Record<string, number | null>;
  state: WatcherState;
  nowMs: number;
  staleSeconds: number;
}): PollSummary & { nextState: WatcherState } {
  const nextState: WatcherState = {
    seenDeliveries: { ...args.state.seenDeliveries },
    alarmedStale: { ...args.state.alarmedStale },
  };
  const nowIso = new Date(args.nowMs).toISOString();

  const unrecordedDeliveries: DeliveryAlarm[] = [];
  for (const d of args.deliveries) {
    if (!(d.runId in nextState.seenDeliveries)) {
      unrecordedDeliveries.push(d);
      nextState.seenDeliveries[d.runId] = nowIso;
    }
  }

  const staleRuns: StaleAlarm[] = [];
  let runningCount = 0;
  for (const entry of args.queue) {
    if (entry.status !== "running") continue;
    runningCount++;
    const enqueuedMs = entry.enqueuedAt ? Date.parse(entry.enqueuedAt) : NaN;
    const ageSeconds = Number.isFinite(enqueuedMs)
      ? Math.floor((args.nowMs - enqueuedMs) / 1000)
      : Number.MAX_SAFE_INTEGER;
    if (ageSeconds <= args.staleSeconds) continue;
    const liveProcess =
      args.psText.includes(entry.runId) ||
      (entry.resumeDir !== undefined && entry.resumeDir !== "" && args.psText.includes(entry.resumeDir));
    if (liveProcess) continue;
    const progressMs = args.progressMtimeMs[entry.runId] ?? null;
    const progressAgeSeconds =
      progressMs === null ? null : Math.floor((args.nowMs - progressMs) / 1000);
    if (progressAgeSeconds !== null && progressAgeSeconds <= args.staleSeconds) continue;
    const firstAlarm = !(entry.runId in nextState.alarmedStale);
    if (firstAlarm) nextState.alarmedStale[entry.runId] = nowIso;
    staleRuns.push({
      runId: entry.runId,
      enqueuedAt: entry.enqueuedAt ?? null,
      ageSeconds,
      progressAgeSeconds,
      resumeDir: entry.resumeDir ?? null,
      firstAlarm,
    });
  }

  return {
    unrecordedDeliveries,
    staleRuns,
    runningCount,
    deliveryCount: args.deliveries.length,
    dryRun: false,
    note:
      unrecordedDeliveries.length === 0 && staleRuns.length === 0
        ? "clean: no unrecorded deliveries, no stale running drives"
        : null,
    nextState,
  };
}

function main(): number {
  const argv = process.argv.slice(2);
  const stateDir = arg("--state-dir", argv);
  if (stateDir === null || stateDir === "") fail("drive-watcher-poll: --state-dir <dir> is required");
  const watcherStateFile =
    arg("--watcher-state", argv) ?? path.join(stateDir, "drive-watcher-state.json");
  const nowArg = arg("--now", argv);
  const nowMs = nowArg === null ? Date.now() : Date.parse(nowArg);
  if (!Number.isFinite(nowMs)) fail("drive-watcher-poll: --now is not a timestamp: " + nowArg);
  const staleArg = arg("--stale-seconds", argv);
  const staleSeconds = staleArg === null ? 900 : Number(staleArg);
  if (!Number.isFinite(staleSeconds) || staleSeconds < 0)
    fail("drive-watcher-poll: --stale-seconds must be a non-negative number");
  const dryRun = argv.includes("--dry-run");

  const queueRaw = readJson(path.join(stateDir, "queue.json"));
  const queueEntries = Array.isArray(queueRaw) ? queueRaw : [];
  const queue = queueEntries
    .filter((e): e is Record<string, unknown> => typeof e === "object" && e !== null)
    .map((e) => ({
      runId: typeof e.runId === "string" ? e.runId : "",
      status: typeof e.status === "string" ? e.status : "",
      enqueuedAt: typeof e.enqueuedAt === "string" ? e.enqueuedAt : undefined,
      resumeDir:
        typeof (e.input as Record<string, unknown> | undefined)?.resumeDir === "string"
          ? ((e.input as Record<string, unknown>).resumeDir as string)
          : undefined,
    }))
    .filter((e) => e.runId !== "");

  const deliveriesDir = path.join(stateDir, "deliveries");
  const deliveries: DeliveryAlarm[] = [];
  let deliveryFiles: string[] = [];
  try {
    deliveryFiles = fs.readdirSync(deliveriesDir).filter((f) => f.endsWith(".json")).sort();
  } catch {
    deliveryFiles = [];
  }
  for (const file of deliveryFiles) {
    const runId = file.slice(0, -".json".length);
    const raw = readJson(path.join(deliveriesDir, file)) as Record<string, unknown> | null;
    const output = (raw?.output ?? raw) as Record<string, unknown> | null;
    deliveries.push({
      runId,
      deliveredAt: typeof raw?.deliveredAt === "string" ? raw.deliveredAt : null,
      verdict: typeof output?.verdict === "string" ? output.verdict : null,
    });
  }

  const psFile = arg("--ps-file", argv);
  let psText = "";
  if (psFile !== null) {
    try {
      psText = fs.readFileSync(psFile, "utf8");
    } catch {
      fail("drive-watcher-poll: --ps-file unreadable: " + psFile);
    }
  } else {
    try {
      psText = execFileSync("ps", ["-eo", "pid,args"], { encoding: "utf8" });
    } catch {
      psText = "";
    }
  }

  const progressMtimeMs: Record<string, number | null> = {};
  for (const entry of queue) {
    if (entry.status !== "running" || entry.resumeDir === undefined) continue;
    try {
      progressMtimeMs[entry.runId] = fs.statSync(path.join(entry.resumeDir, "progress.jsonl")).mtimeMs;
    } catch {
      progressMtimeMs[entry.runId] = null;
    }
  }

  const state = loadState(watcherStateFile);
  const result = classify({
    queue,
    deliveries,
    psText,
    progressMtimeMs,
    state,
    nowMs,
    staleSeconds,
  });

  if (!dryRun) {
    fs.mkdirSync(path.dirname(watcherStateFile), { recursive: true });
    const tmp = watcherStateFile + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(result.nextState, null, 2) + "\n");
    fs.renameSync(tmp, watcherStateFile);
  }

  const { nextState: _next, ...summary } = result;
  console.log(JSON.stringify({ ...summary, dryRun }));
  return 0;
}

if (import.meta.main) {
  process.exit(main());
}
