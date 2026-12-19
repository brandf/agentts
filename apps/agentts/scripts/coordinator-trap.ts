#!/usr/bin/env bun
/**
 * coordinator-trap — the coordinator step's shell-side worker.
 *
 * Called by workflows/library/coordinator.ts as:
 *   bun scripts/coordinator-trap.ts --server <url>
 *       --op enqueue|job-status
 *       [--slot <slot>] [--spec <spec>] [--input-json <json>]
 *       [--run-id <id>] [--trap-id <id>]
 *       [--slot-bindings-json <json>] [--priority <n>]
 *       [--slot-caller coordinator|director-launched]
 *       [--job-id <id>]
 *       --out <response-file>
 *
 * Calls the worker-server endpoint for the operation, writes the
 * FULL response JSON to the out file (atomic: temp file + rename —
 * a failure never leaves a partial response), and prints ONE line
 * to stdout: the JSON summary { ok, operation, ... }. The response
 * itself never crosses a trap boundary (a job record could push it
 * over the ~60KB exec-trap stdout cap).
 *
 * The enqueue op posts a slot-targeted trap as the coordinator
 * (slotCaller "coordinator" — Option A, Director Nov 22): the
 * server resolves slot → role → session and refuses loudly on an
 * unbound slot, a missing roster entry, a dead session, or an
 * unauthorized caller. A trapId names one trap execution
 * (coordinator-<incidentId>-<stepId>) — a re-drive adopts the
 * existing job instead of enqueueing twice (the server's trapId
 * dedup). A Director-launched workflow (e.g. main-breakage)
 * enqueues with --slot-caller director-launched — the same
 * authority rule, the caller recorded honestly; the default is
 * "coordinator" so the coordinator's behavior is unchanged.
 *
 * Exit codes: 0 = the server answered ok; 1 = the server refused
 * (unbound slot, dead session, unauthorized caller, unknown job —
 * the message is printed as one ERROR line); 2 = unreachable or
 * malformed (the message is printed as one ERROR line). Nothing
 * is enqueued on any refusal.
 *
 * This script is NOT in the tsconfig include and NOT covered by
 * `agentts check` — only the §D live runs exercise it (see
 * tests/test-role-targeted-traps.ts). Keep it small and boring.
 */
import * as fs from "node:fs";
import * as path from "node:path";

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : undefined;
}

const ARGS = process.argv.slice(2);
const SERVER = (flag(ARGS, "--server") ?? "").replace(/\/$/, "");
const OP = flag(ARGS, "--op") ?? "";
const SLOT = flag(ARGS, "--slot") ?? "";
const SPEC = flag(ARGS, "--spec") ?? "";
const INPUT_JSON = flag(ARGS, "--input-json") ?? "";
const RUN_ID = flag(ARGS, "--run-id") ?? "";
const TRAP_ID = flag(ARGS, "--trap-id") ?? "";
const SLOT_BINDINGS_JSON = flag(ARGS, "--slot-bindings-json") ?? "";
const PRIORITY = flag(ARGS, "--priority") ?? "";
const SLOT_CALLER = flag(ARGS, "--slot-caller") ?? "coordinator";
const JOB_ID = flag(ARGS, "--job-id") ?? "";
const OUT_FILE = flag(ARGS, "--out") ?? "";

function errorLine(msg: string): void {
  console.log("ERROR " + msg.replace(/\n/g, " ").slice(0, 300));
}

if (!SERVER || !OUT_FILE || (OP !== "enqueue" && OP !== "job-status")) {
  errorLine("usage: coordinator-trap.ts --server <url> --op enqueue|job-status [--slot <s>] [--spec <s>] [--input-json <json>] [--run-id <id>] [--trap-id <id>] [--slot-bindings-json <json>] [--priority <n>] [--job-id <id>] --out <file>");
  process.exit(2);
}
if (OP === "enqueue" && (!SLOT || !SPEC)) {
  errorLine("coordinator-trap: --op enqueue requires --slot and --spec");
  process.exit(2);
}
if (OP === "job-status" && !JOB_ID) {
  errorLine("coordinator-trap: --op job-status requires --job-id");
  process.exit(2);
}

let input: unknown = null;
if (INPUT_JSON) {
  try {
    input = JSON.parse(INPUT_JSON);
  } catch {
    errorLine("coordinator-trap: --input-json is not valid JSON");
    process.exit(2);
  }
}
let slotBindings: Record<string, string> | undefined;
if (SLOT_BINDINGS_JSON) {
  try {
    const parsed: unknown = JSON.parse(SLOT_BINDINGS_JSON);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
    slotBindings = parsed as Record<string, string>;
  } catch {
    errorLine("coordinator-trap: --slot-bindings-json is not a valid JSON object");
    process.exit(2);
  }
}
let priority: number | undefined;
if (PRIORITY) {
  priority = Number(PRIORITY);
  if (!Number.isInteger(priority) || priority < 1 || priority > 4) {
    errorLine("coordinator-trap: --priority must be an integer 1-4");
    process.exit(2);
  }
}
if (SLOT_CALLER !== "coordinator" && SLOT_CALLER !== "director-launched") {
  errorLine("coordinator-trap: --slot-caller must be coordinator or director-launched");
  process.exit(2);
}

let res: Response;
try {
  if (OP === "enqueue") {
    res = await fetch(`${SERVER}/enqueue`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        spec: SPEC,
        input,
        runId: RUN_ID,
        trapId: TRAP_ID,
        targetSlot: SLOT,
        slotCaller: SLOT_CALLER,
        ...(slotBindings !== undefined ? { slotBindings } : {}),
        ...(priority !== undefined ? { priority } : {}),
      }),
    });
  } else {
    res = await fetch(`${SERVER}/job-status?jobId=${encodeURIComponent(JOB_ID)}`);
  }
} catch (e) {
  errorLine(`cannot reach ${SERVER}: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(2);
}
let body: unknown;
try {
  body = await res.json();
} catch {
  errorLine(`server answered HTTP ${res.status} with a non-JSON body`);
  process.exit(2);
}
if (!res.ok) {
  const msg = (body as any)?.error ?? `server refused with HTTP ${res.status}`;
  errorLine(typeof msg === "string" ? msg : JSON.stringify(msg).slice(0, 300));
  process.exit(1);
}
if (!body || typeof body !== "object" || Array.isArray(body)) {
  errorLine("server answered ok with a non-object body");
  process.exit(2);
}
const o = body as Record<string, unknown>;
if (OP === "enqueue") {
  if (typeof o.jobId !== "string" || typeof o.targetSession !== "string") {
    errorLine("server response is missing the enqueued job id or target session");
    process.exit(2);
  }
} else {
  if (typeof o.jobId !== "string" || typeof o.status !== "string") {
    errorLine("server response is missing the job id or status");
    process.exit(2);
  }
}
fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
const tmp = OUT_FILE + ".tmp";
fs.writeFileSync(tmp, JSON.stringify(body, null, 2) + "\n");
fs.renameSync(tmp, OUT_FILE);
if (OP === "enqueue") {
  console.log(
    JSON.stringify({
      ok: true,
      operation: "enqueue",
      jobId: o.jobId,
      targetSlot: SLOT,
      role: typeof o.role === "string" ? o.role : null,
      targetSession: o.targetSession,
      deduped: o.deduped === true,
    }),
  );
} else {
  console.log(
    JSON.stringify({ ok: true, operation: "job-status", jobId: o.jobId, status: o.status }),
  );
}
