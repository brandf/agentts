/**
 * message-send — the send step of the file-based message queue.
 *
 * The send entry point a lead's workflow can invoke: a lead job (or
 * the self-poll notify, via the send script) dispatches this
 * workflow with sender + recipient + subject + body, and the
 * message lands in the shared queue directory for the recipient
 * lead's next poll (the `message-check` periodic in each role's
 * loop config). One send per run: the workflow sends exactly one
 * message and reports whether it went out (sent + id + file) — it
 * never batches, and it never reads the inbox.
 *
 * Shape: a THIN workflow. A workflow run through the C host bundles
 * to import-free output (host.ts bundleHasModuleSyntax refuses any
 * bundle that still contains import/export statements after
 * Bun.build, and Bun leaves node builtins as external imports), so
 * this file cannot import the queue module
 * (workflows/library/message-queue.ts — it reads the filesystem).
 * The file I/O lives in scripts/message-queue-send.ts, a plain Bun
 * process this workflow reaches through an exec trap — the same
 * shape as message-check.ts for the poll side. This file imports
 * only the trap API and the shared triage helpers, so it bundles
 * clean. The script is the single place that knows the queue
 * format; the workflow only validates the input, runs the script,
 * and shapes its one-line JSON summary into the result.
 *
 * The queue being unavailable is a RESULT, not a failure: the
 * workflow returns queueAvailable false + sent false + the
 * platform-handoff note and the lead falls back to the platform
 * handoff for that round. A duplicate explicit id is a REFUSAL:
 * the script exits 2 with error "duplicate-id", the workflow
 * returns verdict failed, and the note names the id + where the
 * original sits (inbox/read) — the sender sees it synchronously;
 * the poll never sees a duplicate, because the second send never
 * lands. A bad sender/recipient/subject/body refuses the same way
 * (the script exits 2; the sender is static per role in the loop
 * config, so an unknown one is a config error).
 *
 * Two-layer input (the dispatch-table shape): project carries the
 * repo + state dir; run carries sender + recipient + subject +
 * body + the optional metadata/id/timestamp/queue-dir (tests ALWAYS
 * supply a queue dir — a test run must never send to the real
 * inbox), runId, dryRun, and the optional bunPath. runId is used
 * for the cancel check, exactly as message-check does.
 */
import { exec } from "../../src/agentts";
import { cancelCheckScript, parseRunStatus, shellQuote } from "./triage";
import type { JsonValue } from "./dispatch";

export const MESSAGE_SEND_BUN_PATH = "/opt/hatch-image/bin/bun";

/** The six loop roles. The script owns membership validation; the
 * workflow only requires non-empty sender/recipient strings and
 * lets the script refuse an unknown one (exit 2). */
export type MessageSendRole =
  | "program-management"
  | "implementation"
  | "quality"
  | "landing"
  | "fleet-ops"
  | "knowledge";

export interface MessageSendProjectConfig {
  linearProject: string;
  repo: string;
  stateDir: string;
  roster?: Record<string, string>;
  thresholds?: Record<string, number>;
}

export interface MessageSendRunInput {
  sender: string;
  recipient: string;
  subject: string;
  body: string;
  metadata?: Record<string, JsonValue>;
  id?: string;
  timestamp?: string;
  queueDir?: string;
  runId?: string;
  dryRun?: boolean;
  bunPath?: string;
}

export interface MessageSendInput {
  project: MessageSendProjectConfig;
  run: MessageSendRunInput;
  launchedBy?: string;
  owner: string;
}

export interface MessageSendResult {
  workflow: "message-send";
  sender: string;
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
  /** Whether the message went out. False on a dry run, on an
   * unavailable queue, and on a refusal (the verdict says which). */
  sent: boolean;
  /** The sent (or would-be, on a dry run) message id. Null on a
   * refusal — the message never existed. */
  id: string | null;
  /** The sent (or would-be, on a dry run) file name. Null on a
   * refusal. */
  file: string | null;
  note: string | null;
}

function refused(reasons: string[]): MessageSendResult {
  return {
    workflow: "message-send",
    sender: "",
    recipient: "",
    runId: null,
    verdict: "failed",
    dryRun: false,
    owner: "",
    launchedBy: "",
    cancelChecked: false,
    cancelled: false,
    queueAvailable: false,
    sent: false,
    id: null,
    file: null,
    note: reasons.join("; "),
  };
}

/** The send command: bun + the send script + sender + recipient +
 * subject + body, with the optional id / timestamp / metadata /
 * queue-dir and --dry-run when the run asks for them. */
export function sendScript(args: {
  bunPath: string;
  scriptPath: string;
  sender: string;
  recipient: string;
  subject: string;
  body: string;
  metadata?: Record<string, JsonValue>;
  id?: string;
  timestamp?: string;
  queueDir?: string;
  dryRun: boolean;
}): string {
  const parts = [
    shellQuote(args.bunPath),
    shellQuote(args.scriptPath),
    "--sender",
    shellQuote(args.sender),
    "--recipient",
    shellQuote(args.recipient),
    "--subject",
    shellQuote(args.subject),
    "--body",
    shellQuote(args.body),
  ];
  if (args.id !== undefined && args.id !== "") parts.push("--id", shellQuote(args.id));
  if (args.timestamp !== undefined && args.timestamp !== "") parts.push("--timestamp", shellQuote(args.timestamp));
  if (args.metadata !== undefined) parts.push("--metadata-json", shellQuote(JSON.stringify(args.metadata)));
  if (args.queueDir !== undefined && args.queueDir !== "") parts.push("--queue-dir", shellQuote(args.queueDir));
  if (args.dryRun) parts.push("--dry-run");
  return parts.join(" ");
}

/** Parse the script's one-line JSON summary. Throws on malformed
 * output — a script that prints something unparseable is a defect,
 * not a result. */
export function parseSendSummary(stdout: string): {
  queueAvailable: boolean;
  sent: boolean;
  id: string | null;
  file: string | null;
  note: string | null;
} {
  const line = stdout.trim().split("\n").filter((l) => l.trim() !== "").at(-1);
  if (line === undefined) throw new Error("the send script printed nothing");
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    throw new Error("the send summary is not JSON: " + line.slice(0, 200));
  }
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error("the send summary is not an object");
  }
  const p = parsed as Record<string, unknown>;
  if (typeof p.queueAvailable !== "boolean" || typeof p.sent !== "boolean") {
    throw new Error("the send summary is missing queueAvailable / sent");
  }
  return {
    queueAvailable: p.queueAvailable,
    sent: p.sent,
    id: typeof p.id === "string" ? p.id : null,
    file: typeof p.file === "string" ? p.file : null,
    note: typeof p.note === "string" ? p.note : null,
  };
}

export default function sendQueuedMessage(input: MessageSendInput): MessageSendResult {
  const dryRun = input.run?.dryRun === true;
  const sender = typeof input.run?.sender === "string" ? input.run.sender : "";
  const recipient = typeof input.run?.recipient === "string" ? input.run.recipient : "";
  const subject = typeof input.run?.subject === "string" ? input.run.subject : "";
  const body = typeof input.run?.body === "string" ? input.run.body : null;
  const runId = typeof input.run?.runId === "string" && input.run.runId !== "" ? input.run.runId : null;
  const bun = typeof input.run?.bunPath === "string" && input.run.bunPath !== "" ? input.run.bunPath : MESSAGE_SEND_BUN_PATH;

  if (typeof input.project?.linearProject !== "string" || input.project.linearProject === "") {
    return refused(["message-send: project has no linearProject string"]);
  }
  if (typeof input.project?.repo !== "string" || input.project.repo === "") {
    return refused(["message-send: project has no repo string"]);
  }
  if (typeof input.project?.stateDir !== "string" || input.project.stateDir === "") {
    return refused(["message-send: project has no stateDir string"]);
  }
  if (sender === "") {
    return refused(["message-send: run has no sender string"]);
  }
  if (recipient === "") {
    return refused(["message-send: run has no recipient string"]);
  }
  if (subject === "") {
    return refused(["message-send: run has no subject string"]);
  }
  if (body === null) {
    return refused(["message-send: run has no body string"]);
  }
  if (
    input.run?.metadata !== undefined &&
    (typeof input.run.metadata !== "object" || input.run.metadata === null || Array.isArray(input.run.metadata))
  ) {
    return refused(["message-send: run metadata must be an object"]);
  }
  if (typeof input.owner !== "string" || input.owner === "") {
    return refused(["message-send: owner is required"]);
  }

  // 1. Cancel check (when runId is present): read the run's status
  // from queue.json in-shell and refuse, writing nothing, when it
  // is cancelled. Check-then-act before the send step.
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
        "message-send: cancel check failed unexpectedly (rc " +
          check.exitCode +
          "): " +
          ((check.stderr ?? "") + (check.stdout ?? "")).slice(0, 200),
      );
    }
    let status: string;
    try {
      status = parseRunStatus(check.stdout);
    } catch (e) {
      throw new Error("message-send: cancel status is malformed: " + (e as Error).message);
    }
    cancelChecked = true;
    if (status === "cancelled") {
      return {
        workflow: "message-send",
        sender,
        recipient,
        runId,
        verdict: "failed",
        dryRun,
        owner: input.owner,
        launchedBy: input.launchedBy ?? "",
        cancelChecked: true,
        cancelled: true,
        queueAvailable: false,
        sent: false,
        id: null,
        file: null,
        note: "run " + runId + " was cancelled before the send",
      };
    }
  }

  // 2. Send: the script does the file I/O and prints one JSON line.
  // Exit 2 = bad arguments, a validation refusal, or a duplicate
  // explicit id — refuse loudly with the script's message (a
  // duplicate names the id + where the original sits). Any other
  // non-zero exit is a defect in the script and throws.
  const send = exec({
    cmd: "/bin/sh",
    args: [
      "-c",
      sendScript({
        bunPath: bun,
        scriptPath: input.project.repo + "/apps/agentts/scripts/message-queue-send.ts",
        sender,
        recipient,
        subject,
        body,
        metadata: input.run.metadata,
        id: input.run.id,
        timestamp: input.run.timestamp,
        queueDir: input.run.queueDir,
        dryRun,
      }),
    ],
  });
  if (send.exitCode === 2) {
    let message = (send.stdout ?? "").trim().slice(0, 200);
    try {
      const parsed = JSON.parse((send.stdout ?? "").trim()) as { message?: unknown };
      if (typeof parsed.message === "string") message = parsed.message;
    } catch {
      // Fall through with the raw stdout.
    }
    return refused(["send: " + message]);
  }
  if (send.exitCode !== 0) {
    throw new Error(
      "message-send: send failed unexpectedly (rc " +
        send.exitCode +
        "): " +
        ((send.stderr ?? "") + (send.stdout ?? "")).slice(0, 200),
    );
  }
  let summary: ReturnType<typeof parseSendSummary>;
  try {
    summary = parseSendSummary(send.stdout);
  } catch (e) {
    throw new Error("message-send: send summary is malformed: " + (e as Error).message);
  }

  // 3. Report. The queue being unavailable is a result, not a
  // failure — the verdict stays completed and the note names the
  // platform handoff fallback. `sent` is the field that says
  // whether the message went out.
  return {
    workflow: "message-send",
    sender,
    recipient,
    runId,
    verdict: "completed",
    dryRun,
    owner: input.owner,
    launchedBy: input.launchedBy ?? "",
    cancelChecked,
    cancelled: false,
    queueAvailable: summary.queueAvailable,
    sent: summary.sent,
    id: summary.id,
    file: summary.file,
    note: summary.note,
  };
}
