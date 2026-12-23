// worker-protocol — shared types + defaults for the BRA-48 worker pool.
//
// One file defines the wire shape so the host-side queue server, the
// Muse adapter, the worker loop script, and the CLI worker commands
// cannot drift apart. Nothing here knows about Muse, subagents, or
// any agentic environment: a job is a spec name + JSON input, a worker
// is an id + affinity history. The protocol is the get-job /
// complete-job loop; the transport is HTTP (Bun.serve) on loopback.
//
// Namespace selection (next-slices slice 4): every endpoint
// accepts the caller's namespace via the X-AgentTS-Namespace
// header, a ?namespace= query param, or a body `namespace`
// field — present selections must agree, garbage or
// unregistered names refuse 400 named NamespaceRefusal, and
// an absent selection is the default namespace (legacy
// callers unchanged). Jobs/workers/names/gates/events,
// driver endpoints, and dispatch quotas are scoped to the
// selected namespace; a cross-namespace job or run answers
// exactly like an unknown one (404, no status/owner/
// namespace named).
//
// Endpoints (all JSON; server is the sole writer of the store):
//   GET  /health                          { ok: true, ... }
//   POST /enqueue   { spec, input, runId, trapId, workspace?, leaseMs?, maxAttempts?,
//                       priority?, cpuHeavy?, isDecision?, tokensEst?, target?, targetSession?,
//                       targetSlot?, slotCaller?, slotBindings? }
//                                              -> { jobId, status: "queued" }
//         A slot-targeted trap (role-targeted traps): `targetSlot`
//         names a handler slot, resolved by the enqueue path in
//         two hops (slot → role via run-input `slotBindings` or
//         the fleet's standard slot→role map, then role → session
//         via the roster `<stateDir>/lead-roster.json`, live-checked
//         against the worker registry) — an unbound slot, a missing
//         roster entry, or a dead session refuses 400 at launch.
//         `slotCaller` must be "coordinator" or
//         "director-launched" (Option A, Director Nov 22); anything
//         else refuses 400 naming the rule. A resolved trap is
//         tagged target=<slot>, targetSession=<session>, defaults
//         to priority 2 (high) when the caller supplies none, and
//         the response carries targetSlot + role + targetSession.
//   POST /reassign-run { runId, newOwner, requestedBy? }
//                                              -> { runId, oldOwner, newOwner, retaggedQueued,
//                                                   retaggedRunning, decideRetagged,
//                                                   pendingDecideJobId } | { error }
//         The Director's supervisor operation (BRA-160): retag a run's
//         jobs to a new owner on the shared queue (queued + running
//         jobs; terminal jobs keep their historical tag) and update
//         the run's owner on the queue entry + the registry entry.
//         A run with no record is a 404; a missing/empty newOwner is
//         a 400. The retag rewrites deduped jobs' tags in place (the
//         dedup is a trapId lookup over the jobs map), so a later
//         re-dispatch adopts the job with the NEW tag.
//   GET  /owners                               -> { owners: OwnerLiveness[] }
//         Per-owner liveness signals (BRA-160): the engine's side of
//         the dead-owner trigger. See OwnerLiveness below.
//   GET  /get-job?workerId=W&lastSpec=S&waitMs=N&ownerSession=O
//                                              -> { job: null } | { job: JobAssignment }
//         waitMs (default 60000, max 120000): the call BLOCKS until a
//         job is assignable to this worker, or the wait expires
//         (BRA-66: get-job was designed to be blocking/long-poll).
//         waitMs=0 is the old immediate return, for tests/scripts
//         that need it.
//         ownerSession (BRA-160, optional): the session that owns
//         this worker — the lead session the worker belongs to. The
//         server records it on the worker record (last presentation
//         wins) and the scheduler reads it for owner-routed
//         dispatch. A worker that presents no owner is a legacy
//         worker: untargeted jobs + steals, never an owner-tagged
//         decide.
//         A closed worker (BRA-213) gets {"job": null, "closed":
//         true} instead of a job — it never claims another job.
//   POST /register-worker { workerId, ownerSession }
//                                              -> { worker: RegistryEntry } | { error }
//         Register a worker under an owner (BRA-213): the lead's
//         spawn record, so the registry knows the worker before its
//         first get-job. A missing/empty ownerSession is a 400 — a
//         worker with no owner is refused at registration. A closed
//         worker cannot re-register (409: closed is terminal).
//   GET  /workers[?owner=O]                    -> { workers: RegistryEntry[] }
//         The worker registry (BRA-213): owner + spawned-at +
//         last-seen + status (alive/idle/closed/dead) per worker,
//         sorted by worker id. `owner` filters to one lead's
//         workers; no filter is the PM's view of all workers.
//   POST /close-worker { workerId }            -> { workerId, closed: true,
//                                                   wasRunning: bool,
//                                                   runningJobId: string | null } | { error }
//         Close a worker (BRA-213): the lead's clean shutdown. The
//         record is marked closed (it persists with status closed);
//         parked get-job waiters are woken so the worker learns
//         promptly. An in-flight job is NOT cancelled: the worker
//         finishes it under its existing lease, completes it, then
//         exits. Unknown worker is a 404.
//   GET  /tick?timeoutMs=N                   -> { events: SystemEvent[], timedOut: bool, at }
//         The tick agent's blocking long-poll (BRA-65): holds until a
//         system event arrives or the timeout fires (default 60000,
//         max 120000). At most ONE tick call may be pending at a
//         time; a second concurrent call is a 409 (two tick agents
//         is a real problem, and the 409 says so loudly).
//   POST /tick-beat                          -> { ok: true, lastTickAt }
//         The tick agent's liveness heartbeat (also updated by every
//         tick call): the watchdog reads <stateDir>/tick/state.json.
//   POST /event { type, ... }                -> { ok: true, pending: N }
//         Ingest a system event (the host POSTs run/gate/workflow
//         events here; the server emits job/lease events itself).
//         Unknown event types are a 400 — a typo'd event must not
//         silently vanish.
//   GET  /health                          { ok: true, ... }

export const DEFAULT_WORKER_PORT = 18741;
/** Header carrying the caller's namespace selection
 * (next-slices slice 4); ?namespace= and a body `namespace`
 * field are the other two forms. Absent = default. */
export const NAMESPACE_HEADER = "x-agentts-namespace";
/** Header carrying the namespace auth token (namespace-auth
 * slice). Header ONLY: a token in ?query= or a body field
 * would land in logs and persisted job records. Required
 * when the selected namespace was registered with a token;
 * missing/wrong refuses 401 named. Tokenless namespaces
 * ignore it (back-compat). */
export const NAMESPACE_TOKEN_HEADER = "x-agentts-namespace-token";
export const DEFAULT_LEASE_MS = 300_000;
export const DEFAULT_MAX_ATTEMPTS = 3;
/** Cost-derived lease (BRA-61): a lease is the cost-model p90 for
 * the spec times this multiplier, clamped into
 * [DEFAULT_LEASE_MIN_MS, DEFAULT_LEASE_MAX_MS]. The multiplier
 * gives a healthy-but-slow run headroom above the 90th percentile;
 * the floor stops a fast spec getting a lease so short that any
 * hiccup expires it, and the ceiling stops a pathological estimate
 * holding a slot forever (a healthy long job extends its lease by
 * heartbeating). */
export const LEASE_P90_MULTIPLIER = 2;
export const DEFAULT_LEASE_MIN_MS = 60_000;
export const DEFAULT_LEASE_MAX_MS = 1_800_000;
/** Nudge point (BRA-61): a running job is nudged once per attempt
 * when its age passes this fraction of its lease with no completion
 * yet — a warning shot before the lease expires (silent case) and a
 * status check for a job running long past its estimate
 * (heartbeating case). With a cost-derived lease the threshold is
 * roughly the p90, i.e. ~1x the estimate. */
export const NUDGE_FRACTION = 0.5;
/** Default long-poll waits (BRA-65/66): a get-job or tick call
 * blocks this long before returning empty/timed-out. */
export const DEFAULT_GET_JOB_WAIT_MS = 60_000;
export const DEFAULT_TICK_TIMEOUT_MS = 60_000;
/** Max a single long-poll may ask the server to hold (a client
 * asking for more is clamped, never an error — a hung waiter is
 * worse than a short one). */
export const MAX_LONG_POLL_MS = 120_000;
/** How long a job stays reserved for its affinity worker before any
 * worker may take it (bounded: the fallback is never delayed past
 * this window). */
export const DEFAULT_AFFINITY_HOLD_MS = 2_000;
/** A worker's affinity for a spec goes cold this long after it last
 * completed that spec (context reset / long absence). */
export const DEFAULT_AFFINITY_TTL_MS = 30 * 60_000;
/** Cap on file-effects bytes returned with one completion. */
export const MAX_FILE_EFFECT_BYTES = 1_000_000;

export type JobStatus =
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "cancelled";

export interface FileEffect {
  /** Path relative to the worker's per-job workspace. */
  path: string;
  /** Full new contents (UTF-8). */
  content: string;
}

export interface Job {
  jobId: string;
  /** Owning namespace (next-slices slice 4), stamped at
   * enqueue from the caller's selection and checked against
   * the run's recorded namespace. Absent = default (every
   * job enqueued before this slice, and default-namespace
   * jobs — the field is only written when non-default, so
   * legacy records stay byte-identical). A caller in another
   * namespace cannot see, cancel, complete, or claim it. */
  namespace?: string;
  spec: string;
  /** Filesystem path of the jobspec prose file, when the server
   * could resolve one (same-VM workers read it directly). */
  specPath: string | null;
  /** sha256 of the jobspec file, when resolved; null when there is
   * no spec file (the worker proceeds from the spec name + input). */
  specHash: string | null;
  input: unknown;
  runId: string;
  trapId: string;
  /** Dispatch target as requested (BRA-211): `"owner"` is the
   * pseudo-name, resolved by the host at dispatch to the run's
   * `owner` field; any other value is refused by the host before
   * enqueue (a named agent is `targetName`, BRA-50 — never a
   * `target` value). Null when the job was enqueued untargeted.
   * The tag is recorded here, not enforced — owner-routed
   * dispatch is the scheduler's job (BRA-160), which reads
   * `targetSession`. */
  target?: string | null;
  /** The resolved dispatch target (BRA-211): the session the job
   * is tagged for — the run's `owner` when `target` is `"owner"`.
   * The owner tag on the shared queue. Null when untargeted. */
  targetSession?: string | null;
  /** The named agent as requested (BRA-50): the registry name the
   * host resolved to `targetSession` at enqueue (Design 1). The
   * name as requested; `targetSession` is the resolved session.
   * Null when the job was enqueued without a name. The name is
   * recorded here so the reassign rewrite can re-resolve it —
   * the tag moves with the name, not with the run's new owner. */
  targetName?: string | null;
  /** Run/task priority, Linear scale: 1 urgent, 2 high, 3 medium,
   * 4 low. Default 3. Dispatch orders by effective priority first. */
  priority: number;
  /** CPU-heavy job: counts against the CPU-slot quota at dispatch. */
  cpuHeavy: boolean;
  /** Decision-model work: counts against the decision-rate quota. */
  isDecision: boolean;
  /** Tokens this job is expected to consume (debited at dispatch
   * against the hourly token budget). */
  tokensEst: number;
  /** Estimated wall duration (ms) from the cost model at enqueue
   * time, or null when the call site has no recorded actuals. */
  estDurationMs: number | null;
  /** Workspace the coordinator assigned to this job (informational;
   * the worker uses its own per-worker workspace under it). */
  workspace: string | null;
  status: JobStatus;
  workerId: string | null;
  attempts: number;
  maxAttempts: number;
  leaseMs: number;
  /** Where the lease came from: an explicit per-enqueue override, the
   * cost-model estimate for this spec (BRA-61), or the server default
   * (no estimate recorded yet). */
  leaseSource: "explicit" | "cost-model" | "default";
  /** Epoch ms the current lease expires (running jobs only). */
  leaseUntil: number | null;
  /** Epoch ms of the last heartbeat for the current attempt (the
   * assignment time when none has arrived yet). A job whose worker
   * stops heartbeating goes silent; the nudge fires on age, the
   * lease expires on silence (BRA-61). */
  lastHeartbeatAt: number | null;
  /** Epoch ms the nudge fired for the current attempt (null when not
   * yet nudged). Reset on each new assignment. */
  nudgedAt: number | null;
  /** Nudges fired for this job across all attempts (jobs.log is the
   * per-attempt history). */
  nudgeCount: number;
  /** The nudge message waiting for the worker's next heartbeat
   * (null once delivered). The heartbeat response carries it — that
   * is the delivery channel to a worker that is still talking. */
  nudgeMessage: string | null;
  /** Why the job was last re-queued ("lease-expired" |
   * "worker-error"), null when it never re-queued. This is HISTORY,
   * not current state: it survives assignment on purpose, so a poll
   * that arrives after the retry can still see why the job was
   * re-queued (BRA-61 — a re-queue lasts milliseconds when a worker
   * is parked in get-job, far shorter than the adapter's poll
   * interval). The adapter reads it alongside the requeues counter
   * to name the re-queue in the run journal. */
  requeueReason: string | null;
  /** How many times the job has been re-queued (monotonic). The
   * adapter's journal observer keys the job-requeued event off
   * this counter, not off the transient "queued" state — a re-queue
   * that is re-taken within one poll interval must still land in
   * the journal (BRA-61). `attempts` is NOT the same number: it
   * also counts the final failure that ends the job. */
  requeues: number;
  /** Per-jobspec idempotency policy (BRA-61): true when a re-queued
   * attempt is safe to re-run (pure computation), false when the job
   * may already have produced side effects and must NOT be silently
   * re-run — a lease expiry then FAILS the job instead, so the
   * coordinator/human decides. Declared in the jobspec file
   * (`<!-- idempotency: non-idempotent -->`); default true. */
  idempotent: boolean;
  enqueuedAt: number;
  assignedAt: number | null;
  completedAt: number | null;
  result?: unknown;
  error?: { name: string; message: string };
  files?: FileEffect[];
  cancelReason?: string;
}

/** What get-job hands a worker: the job plus the lease it must
 * heartbeat inside. */
export interface JobAssignment {
  jobId: string;
  spec: string;
  specPath: string | null;
  specHash: string | null;
  input: unknown;
  runId: string;
  trapId: string;
  workspace: string | null;
  /** The job's namespace; absent = default (see Job). */
  namespace?: string;
  attempt: number;
  leaseMs: number;
  leaseUntil: number;
}

export interface WorkerInfo {
  id: string;
  /** The namespace this worker serves (next-slices slice 4),
   * stamped at first presentation (register-worker / get-job
   * selection). Absent = default. A worker only claims jobs
   * in its namespace and is invisible outside it; worker ids
   * stay globally unique (a cross-namespace reuse refuses
   * generic, naming no namespace). */
  namespace?: string;
  /** Spec of the worker's most recently completed job. */
  lastSpec: string | null;
  lastCompletedAt: number | null;
  /** Per-spec completion counts (the affinity signal). */
  completedBySpec: Record<string, number>;
  /** Last completion time per spec (warmth per spec). */
  completedAtBySpec: Record<string, number>;
  totalCompleted: number;
  lastSeenAt: number;
  /** Session that owns this worker (BRA-160): the lead session the
   * worker belongs to, or null when the worker presents no owner
   * (legacy worker). Set when the worker presents `ownerSession`
   * at get-job — last presentation wins; a worker id is a handle,
   * the owner is whoever currently presents it. The scheduler
   * reads it for owner-routed dispatch (see scheduler.ts). */
  ownerSession: string | null;
  /** First sight of this worker id (BRA-213, set by touchWorker
   * on creation). Null for records written before BRA-213 — the
   * registry reports unknown, never invents a spawn time. */
  spawnedAt: number | null;
  /** True once the lead closed this worker (BRA-213, terminal).
   * A closed worker never claims another job; the record persists
   * with status "closed" (see worker-registry.ts). */
  closed: boolean;
  /** When the lead closed this worker, or null. */
  closedAt: number | null;
}

/** One owner's liveness signal, as GET /owners returns it (BRA-160):
 * the engine's side of the dead-owner trigger. An owner appears here
 * when it has workers, or when jobs carry its tag (an owner with jobs
 * but no workers is itself a signal). `leaseExpiredRequeues` counts
 * the owner's jobs whose requeueReason is "lease-expired". */
export interface OwnerLiveness {
  ownerSession: string;
  /** Worker ids owned by this session (empty when it has none). */
  workerIds: string[];
  /** Newest lastSeenAt over the owner's workers (null when none). */
  lastSeenAt: number | null;
  /** Jobs tagged to this owner currently running. */
  runningJobs: number;
  /** Jobs tagged to this owner re-queued for lease expiry (history). */
  leaseExpiredRequeues: number;
}

export interface GateNotice {
  runId: string;
  /** The held run's namespace; absent = default. */
  namespace?: string;
  trapId: string;
  question: string;
  notifiedAt: number;
}

/** A system event: the tick agent's wake signal (BRA-65). The
 * event is a notification, not the source of truth — the tick
 * agent re-reads state (queue, results, jobs) on wake and acts on
 * that, so a dropped event only delays the wake (bounded by the
 * tick timeout), never loses work. */
export type SystemEventType =
  | "run-submitted"
  | "workflow-completed"
  | "workflow-failed"
  | "gate-held"
  | "gate-answered"
  | "job-completed"
  | "job-failed"
  | "lease-expired"
  | "job-nudged"
  | "run-reassigned"
  | "timer-fired"
  | "cost-budget-parked"
  | "heartbeat-timeout-parked"
  | "run-cancelled"
  | "deadline-forecast";
export const SYSTEM_EVENT_TYPES: SystemEventType[] = [
  "run-submitted",
  "workflow-completed",
  "workflow-failed",
  "gate-held",
  "gate-answered",
  "job-completed",
  "job-failed",
  "lease-expired",
  "job-nudged",
  "run-reassigned",
  "timer-fired",
  "cost-budget-parked",
  "heartbeat-timeout-parked",
  "run-cancelled",
  "deadline-forecast",
];
export interface SystemEvent {
  type: SystemEventType;
  /** The emitting namespace; absent = default. A tick call
   * only drains its own namespace's events. */
  namespace?: string;
  /** ISO wall time the event was emitted. */
  at: string;
  runId?: string;
  jobId?: string;
  trapId?: string;
  detail?: unknown;
}

/** Server URL resolution (shared by the adapter, the loop script,
 * and the CLI): an explicit URL wins, else loopback + port. */
export function workerServerUrl(): string {
  if (process.env.AGENTTS_WORKER_SERVER) return process.env.AGENTTS_WORKER_SERVER.replace(/\/$/, "");
  const port = process.env.AGENTTS_WORKER_PORT ?? String(DEFAULT_WORKER_PORT);
  return `http://127.0.0.1:${port}`;
}

export function workerPort(): number {
  return Number(process.env.AGENTTS_WORKER_PORT ?? DEFAULT_WORKER_PORT);
}
