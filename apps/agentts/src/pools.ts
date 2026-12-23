// pools — concurrency pools + rate limits (next-slices Dec 22, slice 1).
//
// A POOL caps how many agent runs of one kind may be ACTIVE at
// once and, optionally, how many may START per time window:
//
//   agentts pool add reviewers --limit 2 --rate 10 --per 1h \
//     --workflow workflows/review.ts
//   agentts run workflows/review.ts --pool reviewers
//   agentts pool list
//
// --workflow binds the pool to a workflow TYPE: every submit of
// that workflow (resolved path) joins the pool automatically,
// whoever submits it — hand CLI, automation, schedule, asset,
// webhook — so the cap cannot be dodged by forgetting --pool.
// An explicit --pool naming a different pool wins over the
// type binding (the caller named their lane); an explicit
// --pool whose type binding names a DIFFERENT workflow refuses
// named. One pool per workflow type per namespace: two type
// bindings for one workflow would make the automatic lane
// ambiguous, so the second add refuses named.
//
// Admission is decided at DRIVE time (Host.poolAdmission, called
// from runQueue before the queued->running flip), never at
// submit: excess runs QUEUE, named — queue list / query / the
// drive output carry poolWait {reason, detail, position} and
// the journal carries a pool-wait event when the wait reason
// first appears or changes. ACTIVE = running + held: a run
// parked at a gate still occupies its slot (it is an agent run
// in progress holding context), so limit 2 with two gate-held
// runs queues the third until one settles. Admission order
// inside a pool is strict FIFO by enqueue time (queue order
// breaks ties): a later pool run never jumps an earlier queued
// one, whatever its priority — priority orders the drive across
// pools, FIFO orders it inside one.
//
// Rate limit: at most `rateLimit` FIRST starts per rolling
// `rateWindowMs`. A start past the cap is refused named
// (poolWait reason "rate-limited", retryAt named, the pool's
// lastRefusal recorded) and the run stays queued FIFO — the
// refusal is of the start, not of the run: nothing is failed
// or dropped, and the next drive at/after retryAt admits it.
// Starts persist in the store ({runId, at}), so the cap holds
// cross-shift: a driver killed mid-exec and restarted does not
// recount its run's start (the runId is already in starts — a
// resume is not a new start), and a fresh process sees the
// same window. Detached children do NOT inherit a pool (a
// parent held waiting on its child would deadlock a limit-1
// pool); a child joins a pool only through its own workflow
// type binding. Forks/replays/continue-as-new successors join
// through the type binding like any submit.
//
// Fail-closed: a corrupt store refuses named for pool verbs and
// pooled submits/drives — silently treating it as empty would
// uncap every pool. Removing a pool refuses while live runs
// still reference it (they would wait forever on a missing
// pool); disabling pauses new starts (queued runs wait named,
// new submits into it refuse named) until re-enabled.
//
// This module owns the pool shape, validation, and store; Host
// owns admission (it has the queue). Validation refusals are
// PoolRefusal, loud and named, before anything is written.
import * as fs from "node:fs";
import * as path from "node:path";
import { atomicWriteFile } from "./corruption";

/** Max pools per namespace — a guard against a runaway pool
 * creator, far above hand-authored use. */
export const MAX_POOLS = 256;
/** Concurrency limit bounds: at least 1 (0 would queue
 * everything forever — disable the pool to pause it), at most
 * 64 active agent runs of one kind. */
export const MAX_POOL_LIMIT = 64;
/** Rate bounds: 1..10000 starts per window, window 1s..31d. */
export const MAX_POOL_RATE = 10_000;
export const MIN_POOL_WINDOW_MS = 1000;
export const MAX_POOL_WINDOW_MS = 31 * 24 * 60 * 60 * 1000;
/** Persisted start records kept per pool. Rate windows prune
 * older starts on each admission; this caps the no-rate case
 * (starts there only prove "already admitted once"). */
export const MAX_POOL_STARTS_KEPT = 512;

const NAME_RE = /^[A-Za-z][A-Za-z0-9_-]*$/;

export class PoolRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PoolRefusal";
  }
}

function refuse(msg: string): never {
  throw new PoolRefusal(`pool refused: ${msg} — nothing written`);
}

/** One persisted concurrency pool. */
export interface Pool {
  /** Unique pool name within its namespace. */
  name: string;
  /** Owning namespace (slice 20). Absent = default. */
  namespace?: string;
  /** Workflow-type binding (resolved absolute path): submits
   * of this workflow join automatically. Absent = explicit
   * --pool only. */
  workflowPath?: string;
  /** Max simultaneously active (running + held) runs. */
  limit: number;
  /** Max first starts per rateWindowMs. Present exactly when
   * rateWindowMs is. */
  rateLimit?: number;
  rateWindowMs?: number;
  enabled: boolean;
  createdAt: string;
  /** First-start records, oldest first — the rate window and
   * the already-admitted proof. Pruned on admission. */
  starts: { runId: string; at: string }[];
  /** Lifetime first starts (starts[] is pruned; this is not). */
  startCount: number;
  lastStartedRunId?: string;
  lastStartedAt?: string;
  /** The most recent refused start, named. Cleared on the
   * next admission. */
  lastRefusal?: { runId: string; reason: string; detail: string; at: string };
}

/** Why a queued run is waiting on its pool (on the queue
 * entry while it waits; cleared on admission). */
export interface PoolWait {
  pool: string;
  reason: "pool-full" | "rate-limited" | "pool-disabled" | "pool-missing" | "pool-store-corrupt";
  detail: string;
  /** 1-based FIFO position among the pool's live runs. */
  position: number;
  /** Rate-limited only: earliest instant a start can admit. */
  retryAt?: string;
  since: string;
}

export function poolsPath(stateDir: string): string {
  return path.join(stateDir, "pools.json");
}

export function validatePoolName(name: unknown): string {
  if (typeof name !== "string" || !NAME_RE.test(name) || name.length > 64) {
    refuse(`pool name ${JSON.stringify(name)} must match ${NAME_RE} and be at most 64 chars`);
  }
  return name as string;
}

/** Parse a rate window: <n>s|m|h|d (30s, 15m, 1h, 1d). */
export function parsePoolWindow(raw: string): number {
  const m = /^([0-9]+)(s|m|h|d)$/.exec(typeof raw === "string" ? raw.trim() : "");
  if (!m) refuse(`--per ${JSON.stringify(raw)} is not a duration like 30s, 15m, 1h, 1d`);
  const mult = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[m![2] as "s" | "m" | "h" | "d"];
  const ms = Number(m![1]) * mult;
  if (!Number.isSafeInteger(ms) || ms < MIN_POOL_WINDOW_MS || ms > MAX_POOL_WINDOW_MS) {
    refuse(`--per ${JSON.stringify(raw)} is ${ms}ms — must be between ${MIN_POOL_WINDOW_MS}ms and ${MAX_POOL_WINDOW_MS}ms`);
  }
  return ms;
}

export function validatePool(input: {
  name: string;
  workflowPath?: string;
  limit: number;
  rateLimit?: number;
  rateWindowMs?: number;
}): Omit<Pool, "enabled" | "createdAt" | "starts" | "startCount" | "namespace"> {
  const name = validatePoolName(input.name);
  if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > MAX_POOL_LIMIT) {
    refuse(`--limit must be an integer between 1 and ${MAX_POOL_LIMIT} (got ${JSON.stringify(input.limit)})`);
  }
  const hasRate = input.rateLimit !== undefined;
  const hasWindow = input.rateWindowMs !== undefined;
  if (hasRate !== hasWindow) {
    refuse(`--rate and --per go together (a rate without a window, or a window without a rate, caps nothing nameable)`);
  }
  if (hasRate && (!Number.isInteger(input.rateLimit) || input.rateLimit! < 1 || input.rateLimit! > MAX_POOL_RATE)) {
    refuse(`--rate must be an integer between 1 and ${MAX_POOL_RATE} (got ${JSON.stringify(input.rateLimit)})`);
  }
  if (hasWindow && (!Number.isInteger(input.rateWindowMs) || input.rateWindowMs! < MIN_POOL_WINDOW_MS || input.rateWindowMs! > MAX_POOL_WINDOW_MS)) {
    refuse(`--per window must be between ${MIN_POOL_WINDOW_MS}ms and ${MAX_POOL_WINDOW_MS}ms (got ${JSON.stringify(input.rateWindowMs)})`);
  }
  let workflowPath: string | undefined;
  if (input.workflowPath !== undefined) {
    if (typeof input.workflowPath !== "string" || input.workflowPath.trim().length === 0) {
      refuse(`--workflow needs the workflow path this pool caps`);
    }
    workflowPath = path.resolve(input.workflowPath);
    if (!fs.existsSync(workflowPath) || !fs.statSync(workflowPath).isFile()) {
      refuse(`--workflow ${input.workflowPath} does not exist (resolved ${workflowPath})`);
    }
  }
  return {
    name,
    ...(workflowPath ? { workflowPath } : {}),
    limit: input.limit,
    ...(hasRate ? { rateLimit: input.rateLimit, rateWindowMs: input.rateWindowMs } : {}),
  };
}

/** Read the pool store. Missing file = no pools. Corrupt or
 * malformed refuses named (fail closed): treating it as empty
 * would silently uncap every pool. */
export function readPools(stateDir: string): Pool[] {
  const p = poolsPath(stateDir);
  if (!fs.existsSync(p)) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(p, "utf8"));
  } catch (e) {
    throw new PoolRefusal(
      `pool store ${p} is corrupt (${e instanceof Error ? e.message : String(e)}) — fix or remove it by hand; refusing to treat it as empty (that would uncap every pool) or overwrite it`,
    );
  }
  const pools = (parsed as { pools?: unknown })?.pools;
  if (!Array.isArray(pools)) {
    throw new PoolRefusal(
      `pool store ${p} is malformed (expected {"pools":[...]}) — fix or remove it by hand; refusing to treat it as empty or overwrite it`,
    );
  }
  for (const pool of pools as Pool[]) {
    if (
      !pool || typeof pool !== "object" || typeof pool.name !== "string" ||
      !Number.isInteger(pool.limit) || pool.limit < 1 ||
      typeof pool.enabled !== "boolean" || !Array.isArray(pool.starts)
    ) {
      throw new PoolRefusal(
        `pool store ${p} holds a malformed pool (${JSON.stringify(pool)?.slice(0, 160)}) — fix or remove it by hand; refusing to admit or overwrite it`,
      );
    }
    if (typeof pool.startCount !== "number") pool.startCount = pool.starts.length;
  }
  return pools as Pool[];
}

export function writePools(stateDir: string, pools: Pool[]): void {
  fs.mkdirSync(stateDir, { recursive: true });
  atomicWriteFile(poolsPath(stateDir), JSON.stringify({ pools }, null, 2) + "\n");
}
