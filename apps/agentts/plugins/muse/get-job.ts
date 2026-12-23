#!/usr/bin/env bun
/**
 * get-job — one-shot get-job for the true-subagent leg (BRA-48).
 *
 * A Muse subagent worker runs this to ask the queue for work, does
 * the job itself in its own workspace, then posts the result with
 * complete-job.ts. Loop: get-job -> work -> complete-job -> get-job
 * ... until the coordinator tells the worker to stop. See
 * plugins/muse/WORKER.md for the standing instructions.
 *
 * BRA-213: pass --owner-session (or AGENTTS_OWNER_SESSION) — the
 * lead session that owns this worker. The server records it and the
 * scheduler reads it for owner-routed dispatch. A worker that
 * presents no owner is a legacy worker: untargeted jobs + steals,
 * never an owner-tagged decide. A closed worker gets
 * {"job": null, "closed": true} — finish any in-flight job,
 * complete it, then stop: do not call get-job again.
 *
 * get-job is a LONG-POLL (BRA-66): the call blocks until a job is
 * assignable to this worker, or the wait expires (default 60s) and
 * it returns {"job": null}. A worker neither spins when idle nor
 * waits out a poll interval when a job arrives — it just calls
 * get-job again. --wait-ms 0 is the old immediate return, for
 * scripts that need it.
 *
 *   bun plugins/muse/get-job.ts --server http://127.0.0.1:18741 --worker-id w1 --owner-session <lead-session-id> [--wait-ms 60000]
 *   # {"job": {"jobId": "...", "spec": "judge", "specPath": "...",
 *   #          "specHash": "...", "input": {...}, ...}}
 *   # or {"job": null} when no job arrived within the wait (ask again).
 *   # or {"job": null, "closed": true} when the lead closed this worker (stop).
 * Env: AGENTTS_WORKER_SERVER, AGENTTS_WORKER_ID, AGENTTS_OWNER_SESSION,
 * AGENTTS_NAMESPACE (the namespace this worker serves; absent = default),
 * AGENTTS_NAMESPACE_TOKEN (its auth token, when it has one; header only).
 */
function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : undefined;
}
export {};
const ARGS = process.argv.slice(2);
const SERVER = (flag(ARGS, "--server") ?? process.env.AGENTTS_WORKER_SERVER ?? "http://127.0.0.1:18741").replace(/\/$/, "");
const WORKER_ID = flag(ARGS, "--worker-id") ?? process.env.AGENTTS_WORKER_ID ?? "";
if (!WORKER_ID) {
  console.error("get-job: --worker-id is required (a stable id keeps your affinity warm; e.g. w1)");
  process.exit(2);
}
const OWNER_SESSION = flag(ARGS, "--owner-session") ?? process.env.AGENTTS_OWNER_SESSION ?? "";
const NAMESPACE = flag(ARGS, "--namespace") ?? process.env.AGENTTS_NAMESPACE ?? "";
const NAMESPACE_TOKEN = process.env.AGENTTS_NAMESPACE_TOKEN ?? "";
const WAIT_MS = flag(ARGS, "--wait-ms") ?? "60000";
const q = new URLSearchParams({ workerId: WORKER_ID, waitMs: WAIT_MS });
if (OWNER_SESSION) q.set("ownerSession", OWNER_SESSION);
if (NAMESPACE) q.set("namespace", NAMESPACE);
const res = await fetch(`${SERVER}/get-job?${q.toString()}`, {
  headers: NAMESPACE_TOKEN ? { "x-agentts-namespace-token": NAMESPACE_TOKEN } : {},
});
const text = await res.text();
if (res.status !== 200) {
  console.error(`get-job: HTTP ${res.status}: ${text.slice(0, 300)}`);
  process.exit(1);
}
console.log(text);
