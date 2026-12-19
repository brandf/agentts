#!/usr/bin/env bun
/**
 * message-queue-send — the in-shell send step of the message-send
 * workflow (workflows/library/message-send.ts).
 *
 * A workflow run through the C host bundles to import-free output
 * (host.ts bundleHasModuleSyntax refuses any bundle that still
 * contains import/export statements after Bun.build, and Bun leaves
 * node builtins as external imports), so the workflow itself cannot
 * import the queue module (workflows/library/message-queue.ts,
 * which reads the filesystem). The file I/O lives here, in a plain
 * Bun process the workflow reaches through an exec trap — the same
 * shape as message-queue-poll.ts for the message-check workflow.
 * Only a one-line JSON summary is printed on stdout.
 *
 * The script is also the first caller's entry point: the self-poll
 * notify (BACKLOG.md line 3258) invokes it from the shell when the
 * self-poll detects a landing — the send entry point a lead's
 * workflow can invoke, and a bash script can invoke, is the same
 * script.
 *
 * Usage:
 *   bun scripts/message-queue-send.ts --sender <role> --recipient <role>
 *     --subject <s> --body <b>
 *     [--id <id>] [--timestamp <ts>] [--metadata-json <json>]
 *     [--queue-dir <dir>] [--dry-run]
 *
 * The queue dir defaults to the shared messages directory
 * (resolveQueueDir) when --queue-dir is omitted. A dry run
 * validates the input (including the duplicate-id check for an
 * explicit --id) and reports what WOULD be sent, writing nothing.
 *
 * Exit codes: 0 = the send ran — including the queue being
 * unavailable, which is a result (queueAvailable false + the
 * platform-handoff note), not a failure; 2 = bad arguments, a
 * validation refusal, or a duplicate explicit id. On refusal one
 * JSON line {"error": ..., "message": ...} is printed on stdout.
 * The error kind names the refusal: "args" (bad arguments),
 * "refused" (validation), "duplicate-id" (the id is already
 * inbox/read — the message names the id + where the original
 * sits, so the sender can tell "already sent" from "bad input").
 * A re-invoked self-poll that re-sends the same notification id
 * gets "duplicate-id": the first send already landed, and the
 * sender sees that instead of a silent second delivery.
 *
 * The summary carries the sent id + file (the sender's delivery
 * record); the body is never printed back (the ~48KB sub-run
 * result cap — a long body must not truncate the result).
 */
import {
  buildMessage,
  deliveryStatus,
  isQueueAvailable,
  KNOWN_RECIPIENTS,
  messageFileName,
  resolveQueueDir,
  sendMessage,
  validateMessage,
  type SendMessageInput,
} from "../workflows/library/message-queue";
import type { JsonValue } from "../workflows/library/dispatch";

function fail(kind: string, message: string, code: number): never {
  console.log(JSON.stringify({ error: kind, message }));
  process.exit(code);
}

function arg(name: string, argv: string[]): string | null {
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : null;
}

function unavailableNote(queueDir: string): string {
  return (
    "the message queue is unavailable (the queue directory " +
    queueDir +
    " cannot be created or is not writable) — use the platform handoff for this round"
  );
}

function main(): number {
  const argv = process.argv.slice(2);
  const sender = arg("--sender", argv);
  const recipient = arg("--recipient", argv);
  const subject = arg("--subject", argv);
  const body = arg("--body", argv);
  if (sender === null || sender === "") {
    fail("args", "message-queue-send: --sender <role> is required", 2);
  }
  if (recipient === null || recipient === "") {
    fail("args", "message-queue-send: --recipient <role> is required", 2);
  }
  if (!(KNOWN_RECIPIENTS as readonly string[]).includes(sender)) {
    fail("args", "message-queue-send: unknown sender " + JSON.stringify(sender), 2);
  }
  if (!(KNOWN_RECIPIENTS as readonly string[]).includes(recipient)) {
    fail("args", "message-queue-send: unknown recipient " + JSON.stringify(recipient), 2);
  }
  if (subject === null || subject === "") {
    fail("args", "message-queue-send: --subject <text> is required", 2);
  }
  if (body === null) {
    fail("args", "message-queue-send: --body <text> is required", 2);
  }
  const queueDir = resolveQueueDir(arg("--queue-dir", argv) ?? undefined);
  const dryRun = argv.includes("--dry-run");

  let metadata: Record<string, JsonValue> | undefined;
  const metadataJson = arg("--metadata-json", argv);
  if (metadataJson !== null) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(metadataJson);
    } catch {
      fail("args", "message-queue-send: --metadata-json is not JSON", 2);
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      fail("args", "message-queue-send: --metadata-json must be a JSON object", 2);
    }
    metadata = parsed as Record<string, JsonValue>;
  }
  const id = arg("--id", argv);
  const timestamp = arg("--timestamp", argv);
  const input: SendMessageInput = {
    sender,
    recipient,
    subject,
    body,
    ...(metadata !== undefined ? { metadata } : {}),
    ...(id !== null ? { id } : {}),
    ...(timestamp !== null ? { timestamp } : {}),
  };

  // Validate before the availability check: a refusal is a sender
  // error that must surface loudly, even when the queue is down.
  // (sendMessage re-validates — a direct library caller gets the
  // same guard; the script only pre-validates to order the two
  // outcomes.)
  const message = buildMessage(input);
  const errors = validateMessage(message);
  if (errors.length > 0) {
    fail("refused", "message-queue: refusing to send: " + errors.join("; "), 2);
  }

  if (!isQueueAvailable(queueDir)) {
    console.log(
      JSON.stringify({
        sent: false,
        queueAvailable: false,
        id: null,
        file: null,
        note: unavailableNote(queueDir),
      }),
    );
    return 0;
  }

  if (dryRun) {
    // A dry run validates (above) and checks the duplicate, then
    // reports what WOULD be sent, writing nothing. Only an explicit
    // --id can be a duplicate — a generated id cannot collide.
    if (id !== null && deliveryStatus(queueDir, id) !== "unknown") {
      fail(
        "duplicate-id",
        "message-queue: refusing to send: duplicate id " +
          JSON.stringify(id) +
          " already " +
          deliveryStatus(queueDir, id),
        2,
      );
    }
    console.log(
      JSON.stringify({
        sent: false,
        queueAvailable: true,
        id: message.id,
        file: messageFileName(message),
        note: "dry run — nothing written",
      }),
    );
    return 0;
  }

  let sent: { id: string; file: string };
  try {
    sent = sendMessage(queueDir, input);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    // The duplicate refusal is the module's own wording — only
    // that throw names a duplicate id. Anything else here is the
    // send itself failing (the queue went away mid-send, the disk
    // filled): a "send" error, not a refusal.
    if (msg.includes("duplicate id")) {
      fail("duplicate-id", msg, 2);
    }
    fail("send", msg, 2);
  }
  console.log(
    JSON.stringify({
      sent: true,
      queueAvailable: true,
      id: sent.id,
      file: sent.file,
      note: null,
    }),
  );
  return 0;
}

process.exit(main());
