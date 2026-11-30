#!/usr/bin/env bun
/**
 * worker-lifecycle — the lifecycle step's shell-side worker (BRA-213).
 *
 * Called by workflows/library/worker-lifecycle.ts as:
 *   bun scripts/worker-lifecycle.ts --server <url>
 *       --op register|list|close
 *       [--worker-id <id>] [--owner-session <session>]
 *       [--owner-filter <session>] [--include-closed]
 *       --out <response-file>
 *
 * Calls the worker-server endpoint for the operation, writes the
 * FULL response JSON to the out file (atomic: temp file + rename —
 * a failure never leaves a partial response), and prints ONE line
 * to stdout: the JSON summary { ok, operation, ...counts/ids }.
 * The response itself never crosses a trap boundary (a worker
 * listing could push it over the ~60KB exec-trap stdout cap).
 *
 * Exit codes: 0 = the server answered ok; 1 = the server refused
 * (unknown worker, bad input — the message is printed as one
 * ERROR line); 2 = unreachable or malformed (the message is
 * printed as one ERROR line). Nothing is registered, listed, or
 * closed on any refusal.
 *
 * This script is NOT in the tsconfig include and NOT covered by
 * `agentts check` — only the §D live runs exercise it (see
 * tests/test-bra213.ts). Keep it small and boring.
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
const WORKER_ID = flag(ARGS, "--worker-id") ?? "";
const OWNER_SESSION = flag(ARGS, "--owner-session") ?? "";
const OWNER_FILTER = flag(ARGS, "--owner-filter") ?? "";
const OUT_FILE = flag(ARGS, "--out") ?? "";

function errorLine(msg: string): void {
  console.log("ERROR " + msg.replace(/\n/g, " ").slice(0, 200));
}

if (!SERVER || !OUT_FILE || (OP !== "register" && OP !== "list" && OP !== "close")) {
  errorLine("usage: worker-lifecycle.ts --server <url> --op register|list|close [--worker-id <id>] [--owner-session <s>] [--owner-filter <s>] --out <file>");
  process.exit(2);
}
if ((OP === "register" || OP === "close") && !WORKER_ID) {
  errorLine(`worker-lifecycle: --op ${OP} requires --worker-id`);
  process.exit(2);
}
if (OP === "register" && !OWNER_SESSION) {
  errorLine("worker-lifecycle: --op register requires --owner-session (a worker with no owner is refused at registration)");
  process.exit(2);
}

let res: Response;
try {
  if (OP === "register") {
    res = await fetch(`${SERVER}/register-worker`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workerId: WORKER_ID, ownerSession: OWNER_SESSION }),
    });
  } else if (OP === "close") {
    res = await fetch(`${SERVER}/close-worker`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workerId: WORKER_ID }),
    });
  } else {
    const q = OWNER_FILTER ? `?owner=${encodeURIComponent(OWNER_FILTER)}` : "";
    res = await fetch(`${SERVER}/workers${q}`);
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
  errorLine(typeof msg === "string" ? msg : JSON.stringify(msg).slice(0, 200));
  process.exit(1);
}
if (!body || typeof body !== "object" || Array.isArray(body)) {
  errorLine("server answered ok with a non-object body");
  process.exit(2);
}
const o = body as Record<string, unknown>;
// Shape-check per operation before writing anything out: a
// summary built from a misparsed response would claim a lifecycle
// change that never happened.
if (OP === "register") {
  const w = o.worker as Record<string, unknown> | undefined;
  if (!w || typeof w.workerId !== "string" || typeof w.status !== "string") {
    errorLine("server response is missing the registered worker");
    process.exit(2);
  }
} else if (OP === "close") {
  if (typeof o.workerId !== "string" || typeof o.closed !== "boolean") {
    errorLine("server response is missing close fields");
    process.exit(2);
  }
} else {
  if (!Array.isArray(o.workers)) {
    errorLine("server response is missing the workers listing");
    process.exit(2);
  }
}
fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
const tmp = OUT_FILE + ".tmp";
fs.writeFileSync(tmp, JSON.stringify(body, null, 2) + "\n");
fs.renameSync(tmp, OUT_FILE);
if (OP === "register") {
  const w = o.worker as Record<string, unknown>;
  console.log(JSON.stringify({ ok: true, operation: "register", workerId: w.workerId, ownerSession: w.ownerSession, status: w.status }));
} else if (OP === "close") {
  console.log(
    JSON.stringify({
      ok: true,
      operation: "close",
      workerId: o.workerId,
      alreadyClosed: o.alreadyClosed === true,
      wasRunning: o.wasRunning === true,
      runningJobId: typeof o.runningJobId === "string" ? o.runningJobId : null,
    }),
  );
} else {
  const workers = o.workers as Array<Record<string, unknown>>;
  const byStatus: Record<string, number> = {};
  for (const w of workers) {
    const s = typeof w.status === "string" ? w.status : "unknown";
    byStatus[s] = (byStatus[s] ?? 0) + 1;
  }
  console.log(JSON.stringify({ ok: true, operation: "list", count: workers.length, byStatus, ownerFilter: OWNER_FILTER || null }));
}
