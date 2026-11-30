#!/usr/bin/env bun
/**
 * scheduler-reassign — the reassign step's shell-side worker (BRA-160).
 *
 * Called by workflows/library/scheduler.ts as:
 *   bun scripts/scheduler-reassign.ts --server <url> --run <runId>
 *       --new-owner <session> --out <response-file>
 *
 * POSTs /reassign-run to the worker server, writes the FULL response
 * JSON to the out file (atomic: temp file + rename — a failure never
 * leaves a partial response), and prints ONE line to stdout: the
 * JSON summary { ok, runId, oldOwner, newOwner, retaggedQueued,
 * retaggedRunning, decideRetagged, pendingDecideJobId }. The
 * response itself never crosses a trap boundary (it carries job ids,
 * and a big run could push it over the ~60KB exec-trap stdout cap).
 *
 * Exit codes: 0 = the server answered ok; 1 = the server refused
 * (run not found, bad input — the message is printed as one ERROR
 * line); 2 = unreachable or malformed (the message is printed as
 * one ERROR line). Nothing is retagged on any refusal: the server
 * updates the run record first and retags only after the record
 * update succeeds.
 *
 * This script is NOT in the tsconfig include and NOT covered by
 * `agentts check` — only the §D live runs exercise it (see
 * tests/test-bra160.ts). Keep it small and boring.
 */
import * as fs from "node:fs";
import * as path from "node:path";

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : undefined;
}

const ARGS = process.argv.slice(2);
const SERVER = (flag(ARGS, "--server") ?? "").replace(/\/$/, "");
const RUN_ID = flag(ARGS, "--run") ?? "";
const NEW_OWNER = flag(ARGS, "--new-owner") ?? "";
const OUT_FILE = flag(ARGS, "--out") ?? "";

function errorLine(msg: string): void {
  console.log("ERROR " + msg.replace(/\n/g, " ").slice(0, 200));
}

if (!SERVER || !RUN_ID || !NEW_OWNER || !OUT_FILE) {
  errorLine("usage: scheduler-reassign.ts --server <url> --run <runId> --new-owner <session> --out <file>");
  process.exit(2);
}

let res: Response;
try {
  res = await fetch(`${SERVER}/reassign-run`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ runId: RUN_ID, newOwner: NEW_OWNER }),
  });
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
if (
  typeof o.runId !== "string" ||
  typeof o.newOwner !== "string" ||
  typeof o.retaggedQueued !== "number" ||
  typeof o.retaggedRunning !== "number" ||
  typeof o.decideRetagged !== "boolean"
) {
  errorLine("server response is missing reassign fields");
  process.exit(2);
}
fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
const tmp = OUT_FILE + ".tmp";
fs.writeFileSync(tmp, JSON.stringify(body, null, 2) + "\n");
fs.renameSync(tmp, OUT_FILE);
console.log(
  JSON.stringify({
    ok: true,
    runId: o.runId,
    oldOwner: typeof o.oldOwner === "string" ? o.oldOwner : null,
    newOwner: o.newOwner,
    retaggedQueued: o.retaggedQueued,
    retaggedRunning: o.retaggedRunning,
    decideRetagged: o.decideRetagged,
    pendingDecideJobId: typeof o.pendingDecideJobId === "string" ? o.pendingDecideJobId : null,
  }),
);
