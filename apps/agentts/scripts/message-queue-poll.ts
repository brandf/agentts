#!/usr/bin/env bun
/**
 * message-queue-poll — the in-shell poll step of the message-check
 * workflow (workflows/library/message-check.ts).
 *
 * A workflow run through the C host bundles to import-free output
 * (host.ts bundleHasModuleSyntax refuses any bundle that still
 * contains import/export statements after Bun.build, and Bun leaves
 * node builtins as external imports), so the workflow itself cannot
 * import the queue module (workflows/library/message-queue.ts,
 * which reads the filesystem). The file I/O lives here, in a plain
 * Bun process the workflow reaches through an exec trap — the same
 * shape as daily-feed-publish.ts for the daily-feed workflow. Only
 * a one-line JSON summary is printed on stdout.
 *
 * Usage:
 *   bun scripts/message-queue-poll.ts --recipient <role>
 *     [--queue-dir <dir>] [--dry-run]
 *
 * The queue dir defaults to the shared messages directory
 * (resolveQueueDir) when --queue-dir is omitted. A dry run scans
 * and validates and reports what WOULD be received, moving nothing.
 *
 * Exit codes: 0 = the poll ran — including the queue being
 * unavailable, which is a result (queueAvailable false + the
 * platform-handoff note), not a failure; 2 = bad arguments or an
 * unknown recipient. On failure one JSON line {"error": ...,
 * "message": ...} is printed on stdout.
 *
 * The received list in the summary is capped at 100 entries (the
 * ~48KB sub-run-result cap: a long down-lead backlog must not
 * truncate the result silently); receivedTotal carries the full
 * count and the note names the truncation when it applies. The poll
 * itself still moves every matching message to read/ — delivery is
 * never capped, only the summary is.
 */
import {
  isQueueAvailable,
  KNOWN_RECIPIENTS,
  pollMessages,
  resolveQueueDir,
  type PollResult,
} from "../workflows/library/message-queue";

const SUMMARY_CAP = 100;

function fail(kind: string, message: string, code: number): never {
  console.log(JSON.stringify({ error: kind, message }));
  process.exit(code);
}

function arg(name: string, argv: string[]): string | null {
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : null;
}

function main(): number {
  const argv = process.argv.slice(2);
  const recipient = arg("--recipient", argv);
  if (recipient === null || recipient === "") {
    fail("args", "message-queue-poll: --recipient <role> is required", 2);
  }
  if (!(KNOWN_RECIPIENTS as readonly string[]).includes(recipient)) {
    fail("args", "message-queue-poll: unknown recipient " + JSON.stringify(recipient), 2);
  }
  const queueDir = resolveQueueDir(arg("--queue-dir", argv) ?? undefined);
  const dryRun = argv.includes("--dry-run");

  if (!isQueueAvailable(queueDir)) {
    console.log(
      JSON.stringify({
        queueAvailable: false,
        receivedCount: 0,
        receivedTotal: 0,
        received: [],
        invalid: [],
        leftForOthers: 0,
        skippedTemp: 0,
        note:
          "the message queue is unavailable (the queue directory " +
          queueDir +
          " cannot be created or is not writable) — use the platform handoff for this round",
      }),
    );
    return 0;
  }

  let result: PollResult;
  try {
    result = pollMessages(queueDir, recipient, { dryRun });
  } catch (e) {
    fail("poll", "message-queue-poll: " + (e instanceof Error ? e.message : String(e)), 2);
  }
  // The summary carries METADATA only — never bodies (the ~48KB
  // sub-run-result cap). receivedCount/receivedTotal are the full
  // counts; `received` is the first SUMMARY_CAP metadata entries.
  const received = result.received.slice(0, SUMMARY_CAP).map((m) => ({
    id: m.id,
    sender: m.sender,
    subject: m.subject,
    timestamp: m.timestamp,
  }));
  console.log(
    JSON.stringify({
      queueAvailable: true,
      receivedCount: result.received.length,
      receivedTotal: result.received.length,
      received,
      invalid: result.invalid,
      leftForOthers: result.leftForOthers,
      skippedTemp: result.skippedTemp,
      note:
        result.received.length > SUMMARY_CAP
          ? "showing the first " + SUMMARY_CAP + " of " + result.received.length + " received messages"
          : null,
    }),
  );
  return 0;
}

process.exit(main());
