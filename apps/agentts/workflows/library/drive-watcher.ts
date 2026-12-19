/**
 * drive-watcher — one poll of the drive watcher as a workflow.
 *
 * BACKLOG heading 9594 (verified 2026-12-09): alarm when the queue
 * says "running" but no live process is advancing the drive. The
 * Dec 9 delivery-latency leg rides the same poll: a delivery record
 * nobody has recorded yet is named in the result so the trigger
 * turn verifies + records + relays in that turn, not ~30 minutes
 * later when a human notices. The interim mechanism is the
 * landing-delivery-watcher cron (5m, Landing chat); this workflow
 * is the machine's own shape — a loop periodic dispatches it, the
 * result is the trigger payload, the launcher sends the alarm.
 * The workflow itself sends no messages and merges nothing.
 *
 * Shape: THIN workflow, same as message-check. A workflow run
 * through the C host bundles to import-free output, so the file
 * I/O + ps scan live in scripts/drive-watcher-poll.ts, reached
 * through an exec trap; this file validates the input, runs the
 * script, and shapes its one-line JSON summary into the result.
 * The script owns classification + the cross-shift watcher state
 * (seen deliveries, alarmed stale runs — a restart re-reads it
 * and never double-fires).
 *
 * Trigger/poll semantics within AgentTS primitives: there is no
 * filesystem-watch or timer trap a workflow can park on — a
 * workflow run is one poll. Cadence is the launcher's (loop
 * periodic / cron). That is the named primitive gap: a native
 * watch trap would remove the poll latency (≤ cadence) but is not
 * faked here.
 *
 * Input: project carries repo + stateDir; run carries the optional
 * watcher-state override, now/staleSeconds (tests ALWAYS supply
 * temp state + psFile — a test poll must never read the real
 * queue), dryRun, bunPath. owner required, never assumed.
 */
import { exec } from "../../src/agentts";
import { shellQuote } from "./triage";

export const DRIVE_WATCHER_BUN_PATH = "/opt/hatch-image/bin/bun";

export interface DriveWatcherProjectConfig {
  repo: string;
  stateDir: string;
}

export interface DriveWatcherRunInput {
  watcherState?: string;
  now?: string;
  staleSeconds?: number;
  psFile?: string;
  dryRun?: boolean;
  bunPath?: string;
}

export interface DriveWatcherInput {
  project: DriveWatcherProjectConfig;
  run: DriveWatcherRunInput;
  launchedBy?: string;
  owner: string;
}

export interface DriveWatcherResult {
  workflow: "drive-watcher";
  verdict: "completed" | "failed";
  dryRun: boolean;
  owner: string;
  launchedBy: string;
  /** True when either alarm list is non-empty — the launcher
   * alarms in the trigger turn; clean polls stay silent. */
  alarm: boolean;
  unrecordedDeliveries: { runId: string; deliveredAt: string | null; verdict: string | null }[];
  staleRuns: {
    runId: string;
    enqueuedAt: string | null;
    ageSeconds: number;
    progressAgeSeconds: number | null;
    resumeDir: string | null;
    firstAlarm: boolean;
  }[];
  runningCount: number;
  deliveryCount: number;
  note: string | null;
}

function refused(reasons: string[]): DriveWatcherResult {
  return {
    workflow: "drive-watcher",
    verdict: "failed",
    dryRun: false,
    owner: "",
    launchedBy: "",
    alarm: false,
    unrecordedDeliveries: [],
    staleRuns: [],
    runningCount: 0,
    deliveryCount: 0,
    note: reasons.join("; "),
  };
}

export function pollScript(args: {
  bunPath: string;
  scriptPath: string;
  stateDir: string;
  watcherState?: string;
  now?: string;
  staleSeconds?: number;
  psFile?: string;
  dryRun: boolean;
}): string {
  const parts = [
    shellQuote(args.bunPath),
    shellQuote(args.scriptPath),
    "--state-dir",
    shellQuote(args.stateDir),
  ];
  if (args.watcherState !== undefined && args.watcherState !== "")
    parts.push("--watcher-state", shellQuote(args.watcherState));
  if (args.now !== undefined && args.now !== "") parts.push("--now", shellQuote(args.now));
  if (args.staleSeconds !== undefined)
    parts.push("--stale-seconds", shellQuote(String(args.staleSeconds)));
  if (args.psFile !== undefined && args.psFile !== "") parts.push("--ps-file", shellQuote(args.psFile));
  if (args.dryRun) parts.push("--dry-run");
  return parts.join(" ");
}

/** Parse the script's one-line JSON summary. Throws on malformed
 * output — a script that prints something unparseable is a defect,
 * not a result. */
export function parsePollSummary(stdout: string): {
  unrecordedDeliveries: DriveWatcherResult["unrecordedDeliveries"];
  staleRuns: DriveWatcherResult["staleRuns"];
  runningCount: number;
  deliveryCount: number;
  note: string | null;
} {
  const line = stdout
    .trim()
    .split("\n")
    .filter((l) => l.trim() !== "")
    .at(-1);
  if (line === undefined) throw new Error("the poll script printed nothing");
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    throw new Error("the poll summary is not JSON: " + line.slice(0, 200));
  }
  if (typeof parsed !== "object" || parsed === null)
    throw new Error("the poll summary is not an object");
  const p = parsed as Record<string, unknown>;
  if (!Array.isArray(p.unrecordedDeliveries) || !Array.isArray(p.staleRuns))
    throw new Error("the poll summary is missing unrecordedDeliveries / staleRuns");
  return {
    unrecordedDeliveries: p.unrecordedDeliveries as DriveWatcherResult["unrecordedDeliveries"],
    staleRuns: p.staleRuns as DriveWatcherResult["staleRuns"],
    runningCount: typeof p.runningCount === "number" ? p.runningCount : 0,
    deliveryCount: typeof p.deliveryCount === "number" ? p.deliveryCount : 0,
    note: typeof p.note === "string" ? p.note : null,
  };
}

export default function driveWatcher(input: DriveWatcherInput): DriveWatcherResult {
  const dryRun = input.run?.dryRun === true;
  const bun =
    typeof input.run?.bunPath === "string" && input.run.bunPath !== ""
      ? input.run.bunPath
      : DRIVE_WATCHER_BUN_PATH;

  if (typeof input.project?.repo !== "string" || input.project.repo === "")
    return refused(["drive-watcher: project has no repo string"]);
  if (typeof input.project?.stateDir !== "string" || input.project.stateDir === "")
    return refused(["drive-watcher: project has no stateDir string"]);
  if (typeof input.owner !== "string" || input.owner === "")
    return refused(["drive-watcher: owner is required"]);

  const poll = exec({
    cmd: "/bin/sh",
    args: [
      "-c",
      pollScript({
        bunPath: bun,
        scriptPath: input.project.repo + "/apps/agentts/scripts/drive-watcher-poll.ts",
        stateDir: input.project.stateDir,
        watcherState: input.run.watcherState,
        now: input.run.now,
        staleSeconds: input.run.staleSeconds,
        psFile: input.run.psFile,
        dryRun,
      }),
    ],
  });
  if (poll.exitCode === 2) {
    let message = (poll.stdout ?? "").trim().slice(0, 200);
    try {
      const parsed = JSON.parse((poll.stdout ?? "").trim()) as { message?: unknown };
      if (typeof parsed.message === "string") message = parsed.message;
    } catch {
      // Fall through with the raw stdout.
    }
    return refused(["poll: " + message]);
  }
  if (poll.exitCode !== 0)
    throw new Error(
      "drive-watcher: poll failed unexpectedly (rc " +
        poll.exitCode +
        "): " +
        ((poll.stderr ?? "") + (poll.stdout ?? "")).slice(0, 200),
    );
  let summary: ReturnType<typeof parsePollSummary>;
  try {
    summary = parsePollSummary(poll.stdout);
  } catch (e) {
    throw new Error("drive-watcher: poll summary is malformed: " + (e as Error).message);
  }

  return {
    workflow: "drive-watcher",
    verdict: "completed",
    dryRun,
    owner: input.owner,
    launchedBy: input.launchedBy ?? "",
    alarm: summary.unrecordedDeliveries.length > 0 || summary.staleRuns.length > 0,
    unrecordedDeliveries: summary.unrecordedDeliveries,
    staleRuns: summary.staleRuns,
    runningCount: summary.runningCount,
    deliveryCount: summary.deliveryCount,
    note: summary.note,
  };
}
