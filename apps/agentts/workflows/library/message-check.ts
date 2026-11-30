/**
 * message-check — the poll step of the file-based message queue.
 *
 * One poll per loop run per role: the loop's message-check periodic
 * (@hourly) dispatches this workflow with the role as recipient; the
 * workflow polls the shared queue directory and returns what the
 * recipient received. The lead reads the message bodies from the
 * `read/` files; the result carries metadata only (id, sender,
 * subject, timestamp) — a sub-run result over ~48KB is recorded as
 * truncated, so bodies never ride in the result.
 *
 * Shape: a THIN workflow. A workflow run through the C host bundles
 * to import-free output (host.ts bundleHasModuleSyntax refuses any
 * bundle that still contains import/export statements after
 * Bun.build, and Bun leaves node builtins as external imports), so
 * this file cannot import the queue module
 * (workflows/library/message-queue.ts — it reads the filesystem).
 * The file I/O lives in scripts/message-queue-poll.ts, a plain Bun
 * process this workflow reaches through an exec trap — the same
 * shape as daily-feed-publish.ts for the daily-feed workflow. This
 * file imports only the trap API and the shared triage helpers, so
 * it bundles clean. The script is the single place that knows the
 * queue format; the workflow only validates the input, runs the
 * script, and shapes its one-line JSON summary into the result.
 *
 * The queue being unavailable is a RESULT, not a failure: the
 * workflow returns queueAvailable false + the platform-handoff note
 * and the loop records it — the lead falls back to the platform
 * handoff for that round. A bad recipient refuses loudly (the
 * script exits 2; the recipient is static per role in the loop
 * config, so an unknown one is a config error).
 *
 * Two-layer input (the dispatch-table shape): project carries the
 * repo + state dir; run carries the recipient + the optional queue
 * dir override (tests ALWAYS supply one — a test run must never
 * poll the real inbox), runId, dryRun, and the optional bunPath.
 * runId is used for the cancel check, exactly as daily-feed does.
 */
import { exec } from "../../src/agentts";
import { cancelCheckScript, parseRunStatus, shellQuote } from "./triage";

export const MESSAGE_CHECK_BUN_PATH = "/opt/hatch-image/bin/bun";

/** The six loop roles. The script owns membership validation; the
 * workflow only requires a non-empty recipient string and lets the
 * script refuse an unknown one (exit 2). */
export type MessageCheckRole =
  | "program-management"
  | "implementation"
  | "quality"
  | "landing"
  | "fleet-ops"
  | "knowledge";

export interface MessageCheckProjectConfig {
  linearProject: string;
  repo: string;
  stateDir: string;
  roster?: Record<string, string>;
  thresholds?: Record<string, number>;
}

export interface MessageCheckRunInput {
  recipient: string;
  queueDir?: string;
  runId?: string;
  dryRun?: boolean;
  bunPath?: string;
}

export interface MessageCheckInput {
  project: MessageCheckProjectConfig;
  run: MessageCheckRunInput;
  launchedBy?: string;
  owner: string;
}

export interface MessageCheckReceived {
  id: string;
  sender: string;
  subject: string;
  timestamp: string;
}

export interface MessageCheckResult {
  workflow: "message-check";
  recipient: string;
  runId: string | null;
  verdict: "completed" | "failed";
  dryRun: boolean;
  owner: string;
  launchedBy: string;
  cancelChecked: boolean;
  cancelled: boolean;
  /** False when the queue directory cannot be created or written —
   * the lead falls back to the platform handoff for this round. */
  queueAvailable: boolean;
  receivedCount: number;
  /** Full count; `received` is capped at the script's summary cap. */
  receivedTotal: number;
  received: MessageCheckReceived[];
  invalid: { file: string; reason: string }[];
  leftForOthers: number;
  skippedTemp: number;
  note: string | null;
}

function refused(reasons: string[]): MessageCheckResult {
  return {
    workflow: "message-check",
    recipient: "",
    runId: null,
    verdict: "failed",
    dryRun: false,
    owner: "",
    launchedBy: "",
    cancelChecked: false,
    cancelled: false,
    queueAvailable: false,
    receivedCount: 0,
    receivedTotal: 0,
    received: [],
    invalid: [],
    leftForOthers: 0,
    skippedTemp: 0,
    note: reasons.join("; "),
  };
}

/** The poll command: bun + the poll script + the recipient, with the
 * queue-dir override and --dry-run when the run asks for them. */
export function pollScript(args: {
  bunPath: string;
  scriptPath: string;
  recipient: string;
  queueDir?: string;
  dryRun: boolean;
}): string {
  const parts = [shellQuote(args.bunPath), shellQuote(args.scriptPath), "--recipient", shellQuote(args.recipient)];
  if (args.queueDir !== undefined && args.queueDir !== "") {
    parts.push("--queue-dir", shellQuote(args.queueDir));
  }
  if (args.dryRun) parts.push("--dry-run");
  return parts.join(" ");
}

/** Parse the script's one-line JSON summary. Throws on malformed
 * output — a script that prints something unparseable is a defect,
 * not a result. */
export function parsePollSummary(stdout: string): {
  queueAvailable: boolean;
  receivedCount: number;
  receivedTotal: number;
  received: MessageCheckReceived[];
  invalid: { file: string; reason: string }[];
  leftForOthers: number;
  skippedTemp: number;
  note: string | null;
} {
  const line = stdout.trim().split("\n").filter((l) => l.trim() !== "").at(-1);
  if (line === undefined) throw new Error("the poll script printed nothing");
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    throw new Error("the poll summary is not JSON: " + line.slice(0, 200));
  }
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error("the poll summary is not an object");
  }
  const p = parsed as Record<string, unknown>;
  if (typeof p.queueAvailable !== "boolean" || typeof p.receivedCount !== "number" || !Array.isArray(p.received)) {
    throw new Error("the poll summary is missing queueAvailable / receivedCount / received");
  }
  return {
    queueAvailable: p.queueAvailable,
    receivedCount: p.receivedCount,
    receivedTotal: typeof p.receivedTotal === "number" ? p.receivedTotal : p.receivedCount,
    received: p.received as MessageCheckReceived[],
    invalid: Array.isArray(p.invalid) ? (p.invalid as { file: string; reason: string }[]) : [],
    leftForOthers: typeof p.leftForOthers === "number" ? p.leftForOthers : 0,
    skippedTemp: typeof p.skippedTemp === "number" ? p.skippedTemp : 0,
    note: typeof p.note === "string" ? p.note : null,
  };
}

export default function checkMessages(input: MessageCheckInput): MessageCheckResult {
  const dryRun = input.run?.dryRun === true;
  const recipient = typeof input.run?.recipient === "string" ? input.run.recipient : "";
  const runId = typeof input.run?.runId === "string" && input.run.runId !== "" ? input.run.runId : null;
  const bun = typeof input.run?.bunPath === "string" && input.run.bunPath !== "" ? input.run.bunPath : MESSAGE_CHECK_BUN_PATH;

  if (typeof input.project?.linearProject !== "string" || input.project.linearProject === "") {
    return refused(["message-check: project has no linearProject string"]);
  }
  if (typeof input.project?.repo !== "string" || input.project.repo === "") {
    return refused(["message-check: project has no repo string"]);
  }
  if (typeof input.project?.stateDir !== "string" || input.project.stateDir === "") {
    return refused(["message-check: project has no stateDir string"]);
  }
  if (recipient === "") {
    return refused(["message-check: run has no recipient string"]);
  }
  if (typeof input.owner !== "string" || input.owner === "") {
    return refused(["message-check: owner is required"]);
  }

  // 1. Cancel check (when runId is present): read the run's status
  // from queue.json in-shell and refuse, writing nothing, when it
  // is cancelled. Check-then-act before the poll step.
  let cancelChecked = false;
  if (runId !== null) {
    const check = exec({ cmd: "/bin/sh", args: ["-c", cancelCheckScript(input.project.stateDir, runId)] });
    if (check.exitCode === 2) {
      return refused(["cancel check: no queue entry for run " + runId]);
    }
    if (check.exitCode === 3) {
      return refused(["cancel check: " + (check.stdout ?? "").trim().slice(0, 200)]);
    }
    if (check.exitCode !== 0) {
      throw new Error(
        "message-check: cancel check failed unexpectedly (rc " +
          check.exitCode +
          "): " +
          ((check.stderr ?? "") + (check.stdout ?? "")).slice(0, 200),
      );
    }
    let status: string;
    try {
      status = parseRunStatus(check.stdout);
    } catch (e) {
      throw new Error("message-check: cancel status is malformed: " + (e as Error).message);
    }
    cancelChecked = true;
    if (status === "cancelled") {
      return {
        workflow: "message-check",
        recipient,
        runId,
        verdict: "failed",
        dryRun,
        owner: input.owner,
        launchedBy: input.launchedBy ?? "",
        cancelChecked: true,
        cancelled: true,
        queueAvailable: false,
        receivedCount: 0,
        receivedTotal: 0,
        received: [],
        invalid: [],
        leftForOthers: 0,
        skippedTemp: 0,
        note: "run " + runId + " was cancelled before the poll",
      };
    }
  }

  // 2. Poll: the script does the file I/O and prints one JSON line.
  // Exit 2 = bad arguments or an unknown recipient — refuse loudly
  // (the recipient is static per role in the loop config, so an
  // unknown one is a config error). Any other non-zero exit is a
  // defect in the script and throws.
  const poll = exec({
    cmd: "/bin/sh",
    args: [
      "-c",
      pollScript({
        bunPath: bun,
        scriptPath: input.project.repo + "/apps/agentts/scripts/message-queue-poll.ts",
        recipient,
        queueDir: input.run.queueDir,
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
  if (poll.exitCode !== 0) {
    throw new Error(
      "message-check: poll failed unexpectedly (rc " +
        poll.exitCode +
        "): " +
        ((poll.stderr ?? "") + (poll.stdout ?? "")).slice(0, 200),
    );
  }
  let summary: ReturnType<typeof parsePollSummary>;
  try {
    summary = parsePollSummary(poll.stdout);
  } catch (e) {
    throw new Error("message-check: poll summary is malformed: " + (e as Error).message);
  }

  // 3. Report. The queue being unavailable is a result, not a
  // failure — the verdict stays completed and the note names the
  // platform handoff fallback.
  return {
    workflow: "message-check",
    recipient,
    runId,
    verdict: "completed",
    dryRun,
    owner: input.owner,
    launchedBy: input.launchedBy ?? "",
    cancelChecked,
    cancelled: false,
    queueAvailable: summary.queueAvailable,
    receivedCount: summary.receivedCount,
    receivedTotal: summary.receivedTotal,
    received: summary.received,
    invalid: summary.invalid,
    leftForOthers: summary.leftForOthers,
    skippedTemp: summary.skippedTemp,
    note: summary.note,
  };
}
