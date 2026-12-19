// message-queue.ts — the file-based message queue for lead-to-lead
// communication (BACKLOG.md line 3208; Brandon approved Nov 27, 2026).
//
// A lead sends through the `message-send` workflow
// (workflows/library/message-send.ts), dispatched on demand from
// any role's loop config — the send entry point a lead's workflow
// can invoke. The first caller is the self-poll notify: on
// detecting a landing, the self-poll sends the notification
// through the send script (scripts/message-queue-send.ts), and the
// recipient lead's next poll picks it up.
//
// The queue replaces the platform handoff as the primary path
// (defect 4: the platform handoff never reliably delivers). One JSON
// file per message in a shared directory; the receiving lead's loop
// polls for messages addressed to it (a `message-check` periodic
// entry in each role's loop config, dispatched to
// workflows/library/message-check.ts). The platform handoff stays as
// a fallback, used only when the queue is unavailable (see
// isQueueAvailable).
//
// Ownership (hard question 1): the queue owns the message format and
// the polling interval, in ONE place — this module. The six loops
// call it; they do not each decide it. The format is versioned
// (version 1); an unknown version or an unknown top-level field is
// refused loudly, never silently accepted — a format drift must fail
// at send time, not sit unread in the inbox.
//
// Pickup (hard question 2): move-on-read. A poll moves each received
// message from the inbox into `read/` — the delivery record survives
// as the file itself, never deleted. A message is delivered exactly
// once: the poll reads only the inbox, never `read/`. The sender
// learns pickup happened via deliveryStatus (read/inbox/unknown).
//
// Down lead (hard question 3): messages queue until the lead returns.
// The queue is durable files; there is no sender retry loop and no
// expiry. The queue holds; the sender does nothing after send; the
// recipient's next poll picks the backlog up in timestamp order.
//
// Path resolution: the queue dir arrives in the workflow input
// (queueDir) when the launcher supplies it; otherwise the module
// default (the goal workspace's hidden_files/messages). The workflow
// never reads process.env — the default is derived from the home
// directory, not the environment. Tests ALWAYS supply an explicit
// dir: a test run must never poll the real inbox (a live test that
// polled the real dir could consume a real message).
//
// Atomicity: sends write to a temp file in the same directory, then
// link it into place — a reader never sees a partial message, and
// the link fails with EEXIST when the destination already exists,
// so a concurrent send with the same id cannot overwrite the
// first. A leftover `.tmp-` file is a send that never completed;
// the poll ignores it (it was never sent).
//
// Duplicate id (sender-wiring build, BACKLOG.md line 3258, NOTE 2):
// REFUSE. A duplicate explicit id is a caller retry or a caller
// bug — production ids are uuids, so a collision never happens by
// chance. Overwriting would lose the first send's body; generating
// a fresh id would break the caller's id tracking (deliveryStatus
// of the id passed would be unknown). The sender sees the refusal
// synchronously (sendMessage throws, naming the id + where the
// original sits — inbox or read); the poll never sees a duplicate,
// because the second send never lands. A caller that wants a retry
// to succeed must use a fresh id.
//
// Concurrency: two polls for the same recipient racing on one file
// resolve by atomic rename — the loser gets ENOENT on the move and
// skips the file (it was delivered by the other poll). The
// `parallel: true` dispatch-table flag is safe for this reason.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import type { JsonValue } from "./dispatch";

/** The six lead roles. The queue is lead-to-lead: the Director is
 * not a loop lead and is not a recipient — the Director reads what
 * the leads report up, not the queue. */
export const KNOWN_RECIPIENTS = [
  "program-management",
  "implementation",
  "quality",
  "landing",
  "fleet-ops",
  "knowledge",
] as const;
export type QueueRole = (typeof KNOWN_RECIPIENTS)[number];

/** The shared queue directory (the goal workspace's hidden_files).
 * Derived from the home directory at call time, not cached at
 * import — the home is stable per machine, and a function keeps
 * the default testable. */
export function defaultQueueDir(): string {
  return path.join(os.homedir(), "workspace", "goals", "agentts-r2-milestone", "hidden_files", "messages");
}

/** Resolve the queue dir: an explicit non-empty dir wins; otherwise
 * the module default. Pure. */
export function resolveQueueDir(explicit?: string): string {
  return typeof explicit === "string" && explicit !== "" ? explicit : defaultQueueDir();
}

/** One message (version 1 of the format). `metadata` is free-form
 * JSON for the sender's bookkeeping (e.g. the task id the message
 * answers); the queue never reads it. */
export interface QueueMessage {
  version: 1;
  id: string;
  sender: string;
  recipient: string;
  timestamp: string;
  subject: string;
  body: string;
  metadata?: Record<string, JsonValue>;
}

/** The fields a sender supplies. `id` / `timestamp` default to
 * generated (a uuid + now) when absent — tests pass them for
 * determinism. */
export interface SendMessageInput {
  sender: string;
  recipient: string;
  subject: string;
  body: string;
  metadata?: Record<string, JsonValue>;
  id?: string;
  timestamp?: string;
}

const MESSAGE_FIELDS = ["version", "id", "sender", "recipient", "timestamp", "subject", "body", "metadata"];

/** Validate a decoded message value (pure). Returns the error
 * strings; empty means the message is a valid version-1 message. */
export function validateMessage(value: unknown): string[] {
  const errors: string[] = [];
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return ["message-queue: message must be a JSON object"];
  }
  const m = value as Record<string, unknown>;
  for (const k of Object.keys(m)) {
    if (!MESSAGE_FIELDS.includes(k)) errors.push("message-queue: unknown field " + JSON.stringify(k));
  }
  if (m.version !== 1) errors.push("message-queue: version must be 1");
  if (typeof m.id !== "string" || m.id === "") errors.push("message-queue: id must be a non-empty string");
  if (typeof m.sender !== "string" || m.sender === "") {
    errors.push("message-queue: sender must be a non-empty string");
  } else if (!(KNOWN_RECIPIENTS as readonly string[]).includes(m.sender)) {
    errors.push("message-queue: unknown sender " + JSON.stringify(m.sender));
  }
  if (typeof m.recipient !== "string" || m.recipient === "") {
    errors.push("message-queue: recipient must be a non-empty string");
  } else if (!(KNOWN_RECIPIENTS as readonly string[]).includes(m.recipient)) {
    errors.push("message-queue: unknown recipient " + JSON.stringify(m.recipient));
  }
  if (typeof m.timestamp !== "string" || m.timestamp === "" || Number.isNaN(Date.parse(m.timestamp))) {
    errors.push("message-queue: timestamp must be an ISO date string");
  }
  if (typeof m.subject !== "string" || m.subject === "") {
    errors.push("message-queue: subject must be a non-empty string");
  }
  if (typeof m.body !== "string") errors.push("message-queue: body must be a string");
  if (m.metadata !== undefined) {
    if (typeof m.metadata !== "object" || m.metadata === null || Array.isArray(m.metadata)) {
      errors.push("message-queue: metadata must be an object");
    } else if (!isJsonValue(m.metadata)) {
      errors.push("message-queue: metadata must hold JSON values only");
    }
  }
  return errors;
}

/** A recursive JSON-value check (plain JSON only — no undefined,
 * functions, or cycles). Pure. */
function isJsonValue(value: unknown): boolean {
  if (value === null) return true;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return true;
  if (Array.isArray(value)) return value.every(isJsonValue);
  if (typeof value === "object") return Object.values(value as Record<string, unknown>).every(isJsonValue);
  return false;
}

/** The file name for a message: the compact ISO timestamp (sortable
 * = chronological) + sender + id (the uuid guarantees uniqueness
 * even for same-millisecond sends). Pure. */
export function messageFileName(message: QueueMessage): string {
  const compact = message.timestamp.replace(/[-:.]/g, "");
  return compact + "-" + message.sender + "-" + message.id + ".json";
}

/** The inbox is the queue dir itself; `read/` holds delivered
 * messages (the delivery record); `invalid/` holds files that
 * failed validation (preserved for inspection, never silently
 * dropped). */
export function readDir(queueDir: string): string {
  return path.join(queueDir, "read");
}
export function invalidDir(queueDir: string): string {
  return path.join(queueDir, "invalid");
}

/** Create the queue dirs (inbox + read/ + invalid/) when missing.
 * Throws on failure — the caller treats a throw as "queue
 * unavailable" and falls back to the platform handoff. */
export function ensureQueueDirs(queueDir: string): void {
  fs.mkdirSync(queueDir, { recursive: true });
  fs.mkdirSync(readDir(queueDir), { recursive: true });
  fs.mkdirSync(invalidDir(queueDir), { recursive: true });
  fs.accessSync(queueDir, fs.constants.W_OK);
}

/** Is the queue usable for send + poll — the dirs exist or are
 * creatable, and the inbox is writable. Never throws: false means
 * "use the platform handoff for this round". */
export function isQueueAvailable(queueDir: string): boolean {
  try {
    ensureQueueDirs(queueDir);
    return true;
  } catch {
    return false;
  }
}

/** Build the version-1 message for a send input: `id` / `timestamp`
 * default to generated (a uuid + now) when absent — tests pass them
 * for determinism. Pure — the dry run in the send script validates
 * the same message sendMessage would write. */
export function buildMessage(input: SendMessageInput): QueueMessage {
  return {
    version: 1,
    id: input.id ?? randomUUID(),
    sender: input.sender,
    recipient: input.recipient,
    timestamp: input.timestamp ?? new Date().toISOString(),
    subject: input.subject,
    body: input.body,
    ...(input.metadata !== undefined ? { metadata: input.metadata } : {}),
  };
}

/** Send one message: validate, refuse a duplicate explicit id,
 * then write atomically (temp file in the same directory, linked
 * into place — a reader never sees a partial message, and the
 * link fails when the destination already exists, so a concurrent
 * send with the same id cannot overwrite the first). Returns the
 * message id + the file name. Throws on validation failure, on a
 * duplicate id, or on an unavailable queue — the caller falls back
 * to the platform handoff on a throw (except a duplicate id,
 * which is the sender's error, not the queue's: the first send
 * already landed). */
export function sendMessage(queueDir: string, input: SendMessageInput): { id: string; file: string } {
  const message = buildMessage(input);
  const errors = validateMessage(message);
  if (errors.length > 0) throw new Error("message-queue: refusing to send: " + errors.join("; "));
  ensureQueueDirs(queueDir);
  // Duplicate explicit id — REFUSE (see the module header). The
  // pre-check names the id + where the original sits for the
  // error; the link below is the atomicity the pre-check cannot
  // give on its own (check-then-act races a concurrent send).
  const prior = deliveryStatus(queueDir, message.id);
  if (prior !== "unknown") {
    throw new Error(
      "message-queue: refusing to send: duplicate id " + JSON.stringify(message.id) + " already " + prior,
    );
  }
  const file = messageFileName(message);
  const tmp = file + ".tmp-" + process.pid + "-" + randomUUID().slice(0, 8);
  const tmpPath = path.join(queueDir, tmp);
  const destPath = path.join(queueDir, file);
  fs.writeFileSync(tmpPath, JSON.stringify(message, null, 2) + "\n", "utf8");
  try {
    fs.linkSync(tmpPath, destPath);
  } catch (e) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // The temp file is already gone — nothing to clean up.
    }
    if ((e as NodeJS.ErrnoException).code === "EEXIST") {
      throw new Error(
        "message-queue: refusing to send: duplicate id " +
          JSON.stringify(message.id) +
          " already " +
          deliveryStatus(queueDir, message.id),
      );
    }
    throw e;
  }
  try {
    fs.unlinkSync(tmpPath);
  } catch {
    // The temp file is already gone — nothing to clean up.
  }
  return { id: message.id, file };
}

/** One file the poll could not use (unparsable JSON, or a failed
 * validation). The file is moved to `invalid/` — preserved, never
 * silently dropped. */
export interface InvalidMessage {
  file: string;
  reason: string;
}

/** The poll result. `received` carries the full messages (the
 * workflow returns metadata only — the collected result must stay
 * small, and the lead reads bodies from the `read/` files).
 * `taken` counts files another concurrent poll moved first (the
 * atomic-rename loser — delivered, not lost). */
export interface PollResult {
  received: QueueMessage[];
  invalid: InvalidMessage[];
  leftForOthers: number;
  skippedTemp: number;
  taken: number;
}

/** Poll the inbox for one recipient: move each matching message to
 * `read/` (move-on-read — the delivery record survives as the file
 * itself), in filename order (chronological). A malformed file is
 * moved to `invalid/` and reported, never fatal. Files for other
 * recipients are left in place. A dry run scans + validates and
 * reports what WOULD be received, moving nothing. */
export function pollMessages(queueDir: string, recipient: string, opts?: { dryRun?: boolean }): PollResult {
  const dryRun = opts?.dryRun === true;
  ensureQueueDirs(queueDir);
  const result: PollResult = { received: [], invalid: [], leftForOthers: 0, skippedTemp: 0, taken: 0 };
  let names: string[];
  try {
    names = fs.readdirSync(queueDir);
  } catch {
    return result;
  }
  names.sort();
  for (const name of names) {
    // A leftover temp file is a send that never completed — the
    // module's own temp name is `<file>.tmp-<pid>-<random>`, which
    // does NOT end in .json, so this check runs before the .json
    // filter or it would never fire.
    if (name.includes(".tmp-")) {
      result.skippedTemp++;
      continue;
    }
    if (!name.endsWith(".json")) continue;
    const filePath = path.join(queueDir, name);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(filePath);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    } catch {
      moveToInvalid(queueDir, filePath, name, result, "unparsable JSON", dryRun);
      continue;
    }
    const errors = validateMessage(parsed);
    if (errors.length > 0) {
      moveToInvalid(queueDir, filePath, name, result, errors.join("; "), dryRun);
      continue;
    }
    const message = parsed as QueueMessage;
    if (message.recipient !== recipient) {
      result.leftForOthers++;
      continue;
    }
    if (dryRun) {
      result.received.push(message);
      continue;
    }
    try {
      fs.renameSync(filePath, path.join(readDir(queueDir), name));
    } catch (e) {
      // ENOENT: another concurrent poll moved it first — it was
      // delivered, not lost. Any other error is a real failure.
      if ((e as NodeJS.ErrnoException).code === "ENOENT") {
        result.taken++;
        continue;
      }
      throw e;
    }
    result.received.push(message);
  }
  return result;
}

function moveToInvalid(
  queueDir: string,
  filePath: string,
  name: string,
  result: PollResult,
  reason: string,
  dryRun: boolean,
): void {
  if (!dryRun) {
    try {
      fs.renameSync(filePath, path.join(invalidDir(queueDir), name));
    } catch {
      // The file vanished mid-poll (another poll took it) — it is
      // not invalid, just gone; do not record it.
      return;
    }
  }
  result.invalid.push({ file: name, reason });
}

/** Where a message id sits: "read" (delivered — the file is in
 * `read/`), "inbox" (sent, not yet picked up), or "unknown" (no
 * file with this id in either). Pure read, never throws. */
export function deliveryStatus(queueDir: string, id: string): "read" | "inbox" | "unknown" {
  const suffix = "-" + id + ".json";
  for (const dir of [readDir(queueDir), queueDir]) {
    let names: string[];
    try {
      names = fs.readdirSync(dir);
    } catch {
      continue;
    }
    if (names.some((n) => n.endsWith(suffix))) return dir === readDir(queueDir) ? "read" : "inbox";
  }
  return "unknown";
}
