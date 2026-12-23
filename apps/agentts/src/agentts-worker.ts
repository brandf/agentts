// agentts-worker — the host-side job queue + get-job/complete-job HTTP API (BRA-48).
//
// DEFECT 11 (Nov 26): the entry file was renamed from worker-server.ts
// to agentts-worker.ts so a broad `pgrep -f "server.ts"` from unrelated
// work cannot match a fleet server's command line (the Nov 23 incident:
// a V2 design-loop worker killed a copy worker-server with
// `pgrep -f "server.ts|remote-debugging-port"`). The process title
// (process.title) does NOT hide a Bun process from `pgrep -f` on this
// VM (verified by probe: the cmdline still carries the script path),
// so the defense is the filename itself — the command line is
// `bun .../src/agentts-worker.ts --state-dir <dir> --port <port>`,
// which contains no "server.ts". The server also writes its PID to
// <stateDir>/server.pid at startup (the registry the fleet's own
// kill tooling consults — see writePidFile below).
//
// One Bun process, loopback only. It is the SOLE writer of the job
// store (<stateDir>/worker-jobs/store.json): the adapter, the CLI,
// and workers all go through HTTP, so there is exactly one mutation
// path and no lost-update race between processes. Handlers are
// synchronous (no awaits in the mutation path) and every mutation is
// written through to disk before the response is sent.
//
// Driver endpoints (BRA-116): the tick agent drives the queue over
// HTTP instead of spawning `bun src/cli.ts` per action (BRA-100:
// 11 fresh Bun processes, ~2.3s per unit of work, ~350ms of it the
// cli.ts module graph per spawn). The six endpoints mirror the CLI
// driver commands exactly — same Host calls, same refusal semantics,
// same outputs — so the operator path (CLI) and the tick-agent path
// (HTTP) cannot drift apart:
//
//   POST /queue/run        {entries, repair, failed}   — queue run
//   POST /deliver-result   {runId} -> DeliveryRecord   — deliver-result
//   GET  /queue/list       {entries}                   — queue list
//   GET  /deliveries      {deliveries}                — deliveries
//   POST /escalate         {kind, runId?, reason, detail?} -> {path}
//   POST /deliver-gate     {runId, answer} -> {ok, runId}
//   POST /webhook/<name>   raw JSON payload -> {runId, eventId,
//                          duplicate, status} (next-slices slice 2:
//                          external event trigger; X-AgentTS-Event-Id
//                          + X-AgentTS-Signature headers; 201 started,
//                          200 duplicate, 400 refused named)
//
// Namespaces (next-slices slice 4): every request selects its
// namespace via the X-AgentTS-Namespace header, ?namespace=,
// or a body `namespace` field (present selections must agree;
// garbage/unregistered refuse 400 named NamespaceRefusal;
// absent = default, so legacy callers are untouched). The
// selection scopes everything the server holds: jobs (stamped
// at enqueue, checked against the run's recorded namespace —
// a caller cannot file another project's job under its own
// name), workers, named agents, gate notices, tick events,
// the driver endpoints above (a fresh driver Host in the
// selected namespace per request; /queue/run's child drive
// carries --namespace), webhooks, and the dispatch quotas
// (one QuotaTracker per namespace — pool/CPU/decision/token
// caps apply per project, live counts count only that
// project's running jobs). A cross-namespace job/run/worker/
// name answers exactly like an unknown one (404, no status,
// owner, or namespace named); worker ids, named-agent names,
// and trapIds stay globally unique and a cross-namespace
// reuse refuses generic. Authentication (namespace-auth
// slice): a namespace registered with a token requires
// the X-AgentTS-Namespace-Token header on every request
// selecting it — missing/wrong refuses 401 named, another
// namespace's token is simply wrong, and the token is
// header-only (never query/body, which get logged and
// persisted). Tokenless namespaces keep the slice-4
// behavior exactly (back-compat, named). The presented
// token threads into driver Hosts and the /queue/run
// child (via its env, never argv) so authenticated drives
// work end to end. Stated limits: the cost-model
// estimates and jobspec prose stay global (spec names +
// timings / shared library text, no run data), the tick
// liveness file and driver lock stay per state dir, and
// a tokenless namespace is still accident isolation, not
// authentication: anyone who can reach the loopback
// server can present it.
//
// Host lifecycle (decided BRA-116, see makeDriverHost in host.ts):
// a fresh Host is constructed PER REQUEST, exactly like the CLI does
// — a Host held by the server would go stale the moment another
// process drives the same state dir, and would pin every journal in
// memory forever (BRA-98). Cost ~8ms at bench sizes (constructor
// 0.4–1.6ms + adapter load, measured standalone).
//
// Driver lock: the server drive holds the file lock (runQueue
// acquires it with the server's pid), so a concurrent CLI `queue
// run` refuses loudly as today — and a CLI drive holding the lock
// makes POST /queue/run answer 409. Drives are serialized by that
// same lock, in-process as well as across processes: two concurrent
// POST /queue/run calls cannot both hold it. A server restart
// mid-drive leaves a stranded "running" entry + a lock with a dead
// pid; the next drive repairs it (BRA-72) — see test-bra116.ts.
//
// The server names itself: start() sets AGENTTS_WORKER_SERVER to
// its own URL, so driver Hosts constructed inside this process
// notify events to THIS server (not the default port) and the muse
// adapter health-checks this server instead of auto-starting a
// second one on the default port.
//
// Driver Hosts notify in-process (BRA-116): driverHost() passes the
// server's emitEvent as the Host's onEvent sink (see HostConfig in
// host.ts). A driver Host must not notify over HTTP to itself —
// notifyEvent's synchronous curl POST blocks this server's event
// loop while it waits for a response the blocked loop cannot serve,
// burning its whole 2s timeout per terminal drive and losing the
// event. The CLI's Hosts notify over HTTP as before (a separate
// process, whose loop is free to answer).
//
// Submit stays CLI (decided BRA-116): the submitter is the operator
// / coordinator, not the tick agent, and a /submit endpoint would
// move gate+extract+validation into the server — a bigger API and
// process-lifecycle surface. The remaining ~0.5s submit spawn is the
// production path's floor after this change; see AUDIT-BRA116.md.
//
// Crash/timeout policy (decided BRA-48): a running job whose lease
// expires is RE-QUEUED (attempts incremented), not failed — a worker
// crash looks exactly like a timeout, and the work is retried by
// another worker. After maxAttempts attempts the job FAILS LOUDLY
// (status "failed", error recorded, adapter throws at the call site).
// An explicit worker error counts as an attempt the same way.
// Delivery-once: a job is assigned to exactly one worker at a time
// (status running + workerId); a completion is accepted only from
// the assigned worker while the job is running — a late completion
// after re-queue / completion / cancel is a 409 and is journaled,
// never double-applied.
//
// Affinity: the server keeps per-worker completion history and asks
// the DispatchScheduler (src/scheduler.ts, BRA-49 v1) which queued
// job a polling worker should get. Every decision is appended to
// scheduler.log (JSONL); every job transition to jobs.log (JSONL).
// Both logs live under <stateDir>/worker-jobs/ and are the evidence
// for queue behavior — read them, don't trust a green summary.
//
// Dispatch (BRA-49, BRA-160): the scheduler orders by effective priority,
// then owner preference inside the tier (own queue, then untargeted,
// then a steal from the deepest other-owner queue), then affinity
// inside the partition, then estimated cost (shortest first). Decide
// jobs tagged to an owner are owner-only; job/exec jobs tagged to an
// owner are owner-preferred. Serial specs (default ["merge"]) are a
// lock: a queued job of a serial spec is takeable only while no job
// of that spec runs. Quotas are enforced by the server around
// selection: the scheduler picks, the QuotaTracker (src/quotas.ts)
// vets the pick against pool size / CPU slots / decision rate /
// token budget, and a blocked pick is excluded and selection re-runs
// — a quota never hands a worker a job it may not run, and never
// starves the queue behind one blocked job. Cost actuals (assignedAt
// -> completedAt per spec) are recorded in cost-model.json; estimates
// are attached to jobs at enqueue and refreshed at selection time.
//
//   bun src/agentts-worker.ts --state-dir <dir> [--port N]
//       [--lease-ms N] [--max-attempts N]
//       [--affinity-hold-ms N] [--affinity-ttl-ms N]
//       [--max-pool-size N] [--max-cpu-slots N]
//       [--max-decisions-per-sec N] [--max-tokens-per-hour N]
//       [--dispatch-aging-ms N]
//       [--jobspec-dir <dir>]
// Env overrides: AGENTTS_WORKER_PORT, AGENTTS_WORKER_LEASE_MS,
// AGENTTS_WORKER_MAX_ATTEMPTS, AGENTTS_WORKER_AFFINITY_HOLD_MS,
// AGENTTS_WORKER_AFFINITY_TTL_MS, AGENTTS_MAX_POOL_SIZE,
// AGENTTS_MAX_CPU_SLOTS, AGENTTS_MAX_DECISIONS_PER_SEC,
// AGENTTS_MAX_TOKENS_PER_HOUR, AGENTTS_DISPATCH_AGING_MS,
// AGENTTS_JOBSPEC_DIR, AGENTTS_STATE_DIR (default ./.agentts-state).

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as crypto from "node:crypto";
import { atomicWriteFile, CorruptionLog, type CorruptionRecord } from "./corruption";
import { Host, makeDriverHost, recordedRunNamespace } from "./host";
import {
  DEFAULT_NAMESPACE,
  NamespaceAuthRefusal,
  NamespaceRefusal,
  namespaceOf,
  requireNamespaceAuth,
  requireRegisteredNamespace,
} from "./namespaces";
import { LocalTaskBackend, syncRunToTask } from "./task-backend";
import { DEFAULT_DISPATCH_AGING_MS, DEFAULT_DEAD_OWNER_SILENCE_MS, DispatchScheduler } from "./scheduler";
import { CostModel } from "./cost-model";
import { QuotaTracker } from "./quotas";
import { WaitHub } from "./wait-hub";
import {
  buildNameRegistry,
  buildRegistry,
  describeNamedAgent,
  NameBindingConflictError,
  prepareNameBinding,
  presentedNameUpdates,
  resolveNamedAgent,
  validateNameBinding,
  validateRegistration,
  type NamedAgentRecord,
  type RegistryEntry,
} from "./worker-registry";
import {
  isPlainObject,
  liveSessionsFromRegistry,
  readRoster,
  resolveSlotToSession,
  slotCallerError,
  SLOT_TRAP_DEFAULT_PRIORITY,
  validateSlotBindings,
} from "./slot-resolution";
import {
  DEFAULT_AFFINITY_HOLD_MS,
  DEFAULT_AFFINITY_TTL_MS,
  DEFAULT_GET_JOB_WAIT_MS,
  DEFAULT_LEASE_MAX_MS,
  DEFAULT_LEASE_MIN_MS,
  DEFAULT_LEASE_MS,
  DEFAULT_MAX_ATTEMPTS,
  DEFAULT_TICK_TIMEOUT_MS,
  DEFAULT_WORKER_PORT,
  LEASE_P90_MULTIPLIER,
  MAX_FILE_EFFECT_BYTES,
  MAX_LONG_POLL_MS,
  NAMESPACE_HEADER,
  NAMESPACE_TOKEN_HEADER,
  NUDGE_FRACTION,
  SYSTEM_EVENT_TYPES,
  type FileEffect,
  type GateNotice,
  type Job,
  type JobAssignment,
  type JobStatus,
  type OwnerLiveness,
  type SystemEvent,
  type SystemEventType,
  type WorkerInfo,
} from "./worker-protocol";

const BUN = "/opt/hatch-image/bin/bun";

interface Store {
  jobs: Record<string, Job>;
  workers: Record<string, WorkerInfo>;
  /** Named agents (BRA-50, Design 1): name → record. The record
   * binds a name to one worker id and resolves to the session
   * that currently holds the agent; it persists after close as
   * history, like a closed worker. */
  names: Record<string, NamedAgentRecord>;
  gates: GateNotice[];
  seq: number;
}

/** store.json is corrupt AND its backup is corrupt (or missing), so
 * there is no consistent worker store to load (BRA-76, BRA-62 G7).
 * Thrown by loadStore — never a silent fresh store. The message
 * names both files and what a human should do; deleting store.json
 * to start empty is a human decision, not something the server does
 * on its own (it would drop every queued job and worker). Mirrors
 * the Host's CorruptQueueError (BRA-77 G5). */
export class CorruptWorkerStoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CorruptWorkerStoreError";
  }
}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : undefined;
}

function resolveJobspecDir(explicit?: string): string {
  if (explicit) return path.resolve(explicit);
  if (process.env.AGENTTS_JOBSPEC_DIR) return path.resolve(process.env.AGENTTS_JOBSPEC_DIR);
  const here = path.dirname(new URL(import.meta.url).pathname);
  const candidates = [
    path.resolve(here, "..", "plugins", "muse", "jobspecs"),
    path.resolve(here, "..", "..", "agentts-repo", "apps", "agentts", "plugins", "muse", "jobspecs"),
  ];
  for (const c of candidates) if (fs.existsSync(c)) return c;
  return candidates[0];
}

export interface WorkerServerConfig {
  stateDir: string;
  port: number;
  leaseMs: number;
  maxAttempts: number;
  affinityHoldMs: number;
  affinityTtlMs: number;
  jobspecDir: string;
  /** Max concurrent running jobs (0 = unlimited). */
  maxPoolSize: number;
  /** Max concurrent cpuHeavy jobs (0 = unlimited). */
  maxCpuSlots: number;
  /** Max decision-model jobs per second (0 = unlimited). */
  maxDecisionsPerSec: number;
  /** Max tokens per rolling hour (0 = unlimited). */
  maxTokensPerHour: number;
  /** Ms of waiting per one-step priority improvement at dispatch. */
  dispatchAgingMs: number;
  /** Workers-config file for the driver Host (BRA-111): --workers-config
   * flag or AGENTTS_WORKERS_CONFIG env. The driver reads it fresh on
   * every drive (makeDriverHost) and registers its scripts on the
   * DirectAdapters it builds — so a run submitted with --adapter
   * direct + a workers-config keeps its workers through the queue
   * drive. Absent: no extra workers (the pre-BRA-111 behavior). */
  workersConfigPath?: string;
}

export function serverConfigFromArgs(args: string[]): WorkerServerConfig {
  const stateDir = path.resolve(
    flag(args, "--state-dir") ?? process.env.AGENTTS_STATE_DIR ?? path.join(process.cwd(), ".agentts-state"),
  );
  return {
    stateDir,
    port: Number(flag(args, "--port") ?? process.env.AGENTTS_WORKER_PORT ?? DEFAULT_WORKER_PORT),
    leaseMs: Number(flag(args, "--lease-ms") ?? process.env.AGENTTS_WORKER_LEASE_MS ?? DEFAULT_LEASE_MS),
    maxAttempts: Number(flag(args, "--max-attempts") ?? process.env.AGENTTS_WORKER_MAX_ATTEMPTS ?? DEFAULT_MAX_ATTEMPTS),
    affinityHoldMs: Number(
      flag(args, "--affinity-hold-ms") ?? process.env.AGENTTS_WORKER_AFFINITY_HOLD_MS ?? DEFAULT_AFFINITY_HOLD_MS,
    ),
    affinityTtlMs: Number(
      flag(args, "--affinity-ttl-ms") ?? process.env.AGENTTS_WORKER_AFFINITY_TTL_MS ?? DEFAULT_AFFINITY_TTL_MS,
    ),
    jobspecDir: resolveJobspecDir(flag(args, "--jobspec-dir")),
    maxPoolSize: Number(flag(args, "--max-pool-size") ?? process.env.AGENTTS_MAX_POOL_SIZE ?? 0),
    maxCpuSlots: Number(flag(args, "--max-cpu-slots") ?? process.env.AGENTTS_MAX_CPU_SLOTS ?? 2),
    maxDecisionsPerSec: Number(flag(args, "--max-decisions-per-sec") ?? process.env.AGENTTS_MAX_DECISIONS_PER_SEC ?? 0),
    maxTokensPerHour: Number(flag(args, "--max-tokens-per-hour") ?? process.env.AGENTTS_MAX_TOKENS_PER_HOUR ?? 0),
    dispatchAgingMs: Number(
      flag(args, "--dispatch-aging-ms") ?? process.env.AGENTTS_DISPATCH_AGING_MS ?? DEFAULT_DISPATCH_AGING_MS,
    ),
    workersConfigPath:
      flag(args, "--workers-config") ?? process.env.AGENTTS_WORKERS_CONFIG ?? undefined,
  };
}

const shaFile = (p: string): string => crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");

export class WorkerServer {
  readonly config: WorkerServerConfig;
  readonly dir: string;
  private store: Store;
  private scheduler: DispatchScheduler;
  private costModel: CostModel;
  /** Dispatch quotas, one tracker per namespace (slice 4):
   * the configured caps apply per project and the windowed
   * state (decision timestamps, token debits) never mixes
   * projects. Default's tracker persists at the legacy
   * top level of quotas.json; other namespaces nest under
   * `namespaces` (absent in legacy files). */
  private quotasByNamespace = new Map<string, QuotaTracker>();
  private server: ReturnType<typeof Bun.serve> | null = null;
  private sweepTimer: ReturnType<typeof setInterval> | null = null;
  /** The ONE blocking-wait primitive (BRA-65/66): get-job and tick
   * both park here. See wait-hub.ts. */
  private hub = new WaitHub();
  /** System events queued for the next tick call (BRA-65). A
   * notification, not the source of truth — the tick agent re-reads
   * state on wake. Capped (MAX_PENDING_EVENTS): when the tick agent
   * is dead and events keep arriving, the oldest drop (counted);
   * the state they describe is still on disk, so nothing is lost. */
  private events: SystemEvent[] = [];
  private droppedEvents = 0;
  /** At most one tick call may be pending at a time (a second is a
   * 409 — two tick agents is a real problem, and the 409 says so
   * loudly). */
  private tickPending = new Set<string>();

  constructor(config: WorkerServerConfig) {
    this.config = config;
    this.dir = path.join(config.stateDir, "worker-jobs");
    fs.mkdirSync(this.dir, { recursive: true });
    fs.mkdirSync(path.join(this.dir, "notes"), { recursive: true });
    this.scheduler = new DispatchScheduler({
      affinityHoldMs: config.affinityHoldMs,
      affinityTtlMs: config.affinityTtlMs,
      agingMs: config.dispatchAgingMs,
    });
    this.costModel = CostModel.loadFromFile(this.costModelPath());
    const savedQuotas = this.loadQuotas() as
      | { namespaces?: Record<string, unknown> }
      | null;
    this.quotasByNamespace.set(DEFAULT_NAMESPACE, QuotaTracker.fromJSON(savedQuotas));
    if (savedQuotas && typeof savedQuotas === "object" && savedQuotas.namespaces) {
      for (const [ns, data] of Object.entries(savedQuotas.namespaces)) {
        if (ns !== DEFAULT_NAMESPACE) this.quotasByNamespace.set(ns, QuotaTracker.fromJSON(data));
      }
    }
    for (const tracker of this.quotasByNamespace.values()) this.applyQuotaConfig(tracker);
    this.store = this.loadStore();
  }

  private costModelPath(): string {
    return path.join(this.dir, "cost-model.json");
  }
  private quotasPath(): string {
    return path.join(this.dir, "quotas.json");
  }
  private loadQuotas(): unknown {
    const p = this.quotasPath();
    if (!fs.existsSync(p)) return null;
    try {
      return JSON.parse(fs.readFileSync(p, "utf8"));
    } catch {
      return null;
    }
  }
  private applyQuotaConfig(tracker: QuotaTracker): void {
    tracker.maxDecisionsPerSec = this.config.maxDecisionsPerSec;
    tracker.maxTokensPerHour = this.config.maxTokensPerHour;
    tracker.maxCpuSlots = this.config.maxCpuSlots;
    tracker.maxPoolSize = this.config.maxPoolSize;
  }
  /** The quota tracker for one namespace, created with the
   * server's configured caps on first use (slice 4). */
  private quotaFor(ns: string = DEFAULT_NAMESPACE): QuotaTracker {
    let tracker = this.quotasByNamespace.get(ns);
    if (!tracker) {
      tracker = new QuotaTracker();
      this.applyQuotaConfig(tracker);
      this.quotasByNamespace.set(ns, tracker);
    }
    return tracker;
  }
  private saveQuotas(): void {
    try {
      const namespaces: Record<string, unknown> = {};
      for (const [ns, tracker] of this.quotasByNamespace) {
        if (ns !== DEFAULT_NAMESPACE) namespaces[ns] = tracker.toJSON();
      }
      fs.writeFileSync(
        this.quotasPath(),
        JSON.stringify(
          {
            ...this.quotaFor(DEFAULT_NAMESPACE).toJSON(),
            ...(Object.keys(namespaces).length ? { namespaces } : {}),
          },
          null,
          2,
        ),
      );
    } catch {
      /* quota persistence is best-effort */
    }
  }
  /** Live counts for quota checks, from the store (the source of
   * truth for what is running right now). */
  private liveCounts(ns: string = DEFAULT_NAMESPACE): { running: number; cpuRunning: number } {
    let running = 0;
    let cpuRunning = 0;
    for (const j of Object.values(this.store.jobs)) {
      if (j.status !== "running" || namespaceOf(j) !== ns) continue;
      running += 1;
      if (j.cpuHeavy) cpuRunning += 1;
    }
    return { running, cpuRunning };
  }

  // ------------------------------------------------------------ namespaces (slice 4)
  /** Resolve one request's namespace selection: the
   * X-AgentTS-Namespace header, ?namespace=, and/or a body
   * `namespace` field. Present selections must agree (a
   * conflict refuses named — silently picking one could act
   * on the wrong project); garbage/unregistered refuse
   * named NamespaceRefusal via the registry check; absent
   * is default (legacy callers untouched). Throws
   * NamespaceRefusal — the route handler maps it to 400. */
  private namespaceFor(req: Request, url: URL, body?: any): string {
    const presented: unknown[] = [];
    const header = req.headers.get(NAMESPACE_HEADER);
    if (header !== null) presented.push(header);
    for (const q of url.searchParams.getAll("namespace")) presented.push(q);
    if (body !== null && typeof body === "object" && !Array.isArray(body) && "namespace" in body) {
      presented.push(body.namespace);
    }
    if (!presented.length) {
      // Even default fails closed on a corrupt registry.
      // Default never requires a token (implicit, named).
      return requireRegisteredNamespace(this.config.stateDir, DEFAULT_NAMESPACE);
    }
    const resolved = presented.map((v) => requireRegisteredNamespace(this.config.stateDir, v));
    const first = resolved[0];
    if (resolved.some((v) => v !== first)) {
      throw new NamespaceRefusal(
        `namespace refused: conflicting namespace selections ${resolved.map((v) => JSON.stringify(v)).join(" vs ")} — present one namespace (header, ?namespace=, or body field); nothing done`,
      );
    }
    // Namespace-auth: selection is not authentication. A
    // token namespace requires the matching token header
    // on EVERY request selecting it; missing/wrong throws
    // NamespaceAuthRefusal (401). Tokenless namespaces
    // pass untouched. The token is read from the header
    // only — a query/body token is ignored, never accepted
    // (and therefore never logged or persisted by us).
    requireNamespaceAuth(this.config.stateDir, first, this.tokenFor(req));
    return first;
  }
  /** The presented namespace token (namespace-auth slice):
   * header only. Threaded into driver Hosts / the drive
   * child so an authenticated request's drive is itself
   * authenticated; never logged or persisted. */
  private tokenFor(req: Request): string | undefined {
    return req.headers.get(NAMESPACE_TOKEN_HEADER) ?? undefined;
  }
  /** Conditional stamp: non-default only, so default records
   * stay byte-identical to pre-slice-4 records. */
  private nsStamp(ns: string = DEFAULT_NAMESPACE): { namespace?: string } {
    return ns !== DEFAULT_NAMESPACE ? { namespace: ns } : {};
  }
  /** A job visible to this namespace, or null — a
   * cross-namespace jobId answers exactly like an unknown
   * one, so callers return their usual 404 text. */
  private jobInNamespace(jobId: string, ns: string = DEFAULT_NAMESPACE): Job | null {
    const job = this.store.jobs[jobId];
    return job && namespaceOf(job) === ns ? job : null;
  }
  /** Refuse (404, the unknown-run words) when a run's
   * recorded namespace disagrees with the caller's
   * selection: enqueue/gate-notify cannot file another
   * project's job or gate under the caller's name, and the
   * refusal confirms nothing about the run. Unknown runs
   * pass — the caller's selection stamps the record (fleet
   * jobs name runs this state dir may not hold). */
  private runNamespaceRefusal(
    runId: string,
    ns: string = DEFAULT_NAMESPACE,
  ): { status: number; body: unknown } | null {
    if (!runId) return null;
    const recorded = recordedRunNamespace(this.config.stateDir, runId);
    if (recorded !== null && recorded !== ns) {
      return { status: 404, body: { error: `no run ${runId} in ${this.config.stateDir}` } };
    }
    return null;
  }

  // ------------------------------------------------------------ tick + events (BRA-65)
  /** Max system events held for the next tick call. Past this the
   * oldest drop (counted in droppedEvents); the state they describe
   * is on disk, so a drop delays a wake, never loses work. */
  static readonly MAX_PENDING_EVENTS = 500;

  /** Clamp a client-requested long-poll wait into [0, MAX]. A
   * missing/invalid value takes the default. */
  static clampLongPoll(raw: string | null, def: number): number {
    const n = raw === null ? NaN : Number(raw);
    if (!Number.isFinite(n)) return def;
    return Math.max(0, Math.min(MAX_LONG_POLL_MS, Math.floor(n)));
  }

  /** Queue a system event for the next tick call and wake every
   * parked waiter (tick waiters drain the queue; get-job waiters
   * re-run selection — an event may have freed a quota slot or a
   * hold may have expired). */
  emitEvent(
    type: SystemEventType,
    detail: {
      runId?: string;
      jobId?: string;
      trapId?: string;
      detail?: unknown;
      namespace?: string;
    } = {},
  ): void {
    const ev: SystemEvent = { type, at: new Date().toISOString(), ...detail };
    this.events.push(ev);
    if (this.events.length > WorkerServer.MAX_PENDING_EVENTS) {
      const drop = this.events.length - WorkerServer.MAX_PENDING_EVENTS;
      this.events.splice(0, drop);
      this.droppedEvents += drop;
    }
    this.hub.notify();
  }

  /** Take the pending events for one tick response (null when none
   * are pending — the tick waiter keeps waiting). Consumes them:
   * each event is delivered to exactly one tick call. */
  private drainEvents(ns: string = DEFAULT_NAMESPACE): SystemEvent[] | null {
    // Slice 4: a tick call drains only its namespace's
    // events; other projects' events stay queued for theirs.
    const mine = this.events.filter((e) => namespaceOf(e) === ns);
    if (!mine.length) return null;
    this.events = this.events.filter((e) => namespaceOf(e) !== ns);
    return mine;
  }

  /** Tick liveness, for the watchdog (BRA-65): <stateDir>/tick/
   * state.json, written atomically on every tick call and every
   * tick-beat. The watchdog restarts the tick agent when this goes
   * stale AND there is pending work. */
  tickStatePath(): string {
    return path.join(this.config.stateDir, "tick", "state.json");
  }
  private recordTick(eventCount: number): void {
    const p = this.tickStatePath();
    fs.mkdirSync(path.dirname(p), { recursive: true });
    let prev: { tickCount?: number } = {};
    try {
      prev = JSON.parse(fs.readFileSync(p, "utf8"));
    } catch {
      prev = {};
    }
    const state = {
      lastTickAt: new Date().toISOString(),
      tickCount: (typeof prev.tickCount === "number" ? prev.tickCount : 0) + 1,
      lastEventCount: eventCount,
    };
    const tmp = p + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
    fs.renameSync(tmp, p);
  }

  // ------------------------------------------------------------ persistence
  private storePath(): string {
    return path.join(this.dir, "store.json");
  }
  private jobsLogPath(): string {
    return path.join(this.dir, "jobs.log");
  }
  private schedulerLogPath(): string {
    return path.join(this.dir, "scheduler.log");
  }
  /** Previous good store (BRA-76 G7): saveStore backs the current
   * store.json up here — atomically, and only when it parses — so a
   * torn or externally corrupted store.json can be recovered. The
   * backup is at most one save behind the store. */
  storeBackupPath(): string {
    return path.join(this.dir, "store.json.bak");
  }
  /** Durable corruption log (BRA-76 G7): stateDir/corruption.log
   * (append-only JSONL, deduped) — the same log the Host writes
   * queue/journal corruption to (see corruption.ts). Lazily built:
   * the path needs config.stateDir. Best-effort: a failure to write
   * the log never fails the load. */
  private corruptionLogInstance: CorruptionLog | null = null;
  private corruptionLog(): CorruptionLog {
    if (!this.corruptionLogInstance) {
      this.corruptionLogInstance = new CorruptionLog(path.join(this.config.stateDir, "corruption.log"));
    }
    return this.corruptionLogInstance;
  }
  private recordCorruption(rec: CorruptionRecord): void {
    this.corruptionLog().append(rec);
  }
  /** Parse a store file: the parsed value must be an object with
   * jobs + workers maps, or the file is corrupt. Returns null on
   * any failure (missing file, unparseable JSON, wrong shape) with
   * the reason. Gates/seq are backfilled on stores written by an
   * older server; the per-job backfills live in backfillStore. */
  private parseStoreFile(p: string): { store: Store | null; reason: string | null } {
    if (!fs.existsSync(p)) return { store: null, reason: "missing" };
    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(p, "utf8"));
    } catch (e) {
      return { store: null, reason: `unparseable JSON (${e instanceof Error ? e.message : String(e)})` };
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { store: null, reason: "parsed value is not a store object" };
    }
    const s = parsed as Store;
    if (
      !s.jobs ||
      typeof s.jobs !== "object" ||
      Array.isArray(s.jobs) ||
      !s.workers ||
      typeof s.workers !== "object" ||
      Array.isArray(s.workers)
    ) {
      return { store: null, reason: "parsed value is missing jobs/workers maps" };
    }
    if (!Array.isArray(s.gates)) s.gates = [];
    if (typeof s.seq !== "number") s.seq = 0;
    if (!s.names || typeof s.names !== "object" || Array.isArray(s.names)) s.names = {};
    return { store: s, reason: null };
  }
  /** Backfill dispatch/lease fields on jobs written by an older
   * server (BRA-49, BRA-61). The store is the record; missing
   * fields must not crash selection. */
  private backfillStore(s: Store): void {
    for (const j of Object.values(s.jobs)) {
      if (typeof j.priority !== "number") j.priority = 3;
      if (typeof j.cpuHeavy !== "boolean") j.cpuHeavy = false;
      if (typeof j.isDecision !== "boolean") j.isDecision = false;
      if (typeof j.tokensEst !== "number") j.tokensEst = 0;
      if (typeof j.estDurationMs !== "number" && j.estDurationMs !== null) j.estDurationMs = null;
      if (typeof j.leaseSource !== "string") j.leaseSource = "default";
      if (typeof j.lastHeartbeatAt !== "number" && j.lastHeartbeatAt !== null) j.lastHeartbeatAt = null;
      if (typeof j.nudgedAt !== "number" && j.nudgedAt !== null) j.nudgedAt = null;
      if (typeof j.nudgeCount !== "number") j.nudgeCount = 0;
      if (typeof j.nudgeMessage !== "string" && j.nudgeMessage !== null) j.nudgeMessage = null;
      if (typeof j.requeueReason !== "string" && j.requeueReason !== null) j.requeueReason = null;
      // requeues backfills from attempts: the closest count an
      // older record carries (a job re-queued once has attempts 1;
      // a job that failed at maxAttempts may overcount by one —
      // history, not a live decision).
      if (typeof j.requeues !== "number") j.requeues = typeof j.attempts === "number" ? j.attempts : 0;
      if (typeof j.idempotent !== "boolean") j.idempotent = true;
    }
    for (const w of Object.values(s.workers)) {
      // BRA-160: worker records written before owner sessions
      // existed carry no ownerSession — a missing field is a legacy
      // worker (null), never a crash.
      if (typeof w.ownerSession !== "string" && w.ownerSession !== null) w.ownerSession = null;
      // BRA-213: records written before the registry carry no
      // spawnedAt (unknown, never invented) and no closed flag
      // (not closed). A missing field is never a crash.
      if (typeof w.spawnedAt !== "number" && w.spawnedAt !== null) w.spawnedAt = null;
      if (typeof w.closed !== "boolean") w.closed = false;
      if (typeof w.closedAt !== "number" && w.closedAt !== null) w.closedAt = null;
    }
    for (const n of Object.values(s.names ?? {})) {
      // BRA-50: name records written by an older server carry no
      // names map at all (backfilled to {} in parseStoreFile), and
      // a record with a missing field must not crash a lookup.
      if (typeof n.workerId !== "string") n.workerId = "";
      if (typeof n.ownerSession !== "string") n.ownerSession = "";
      if (typeof n.registeredAt !== "number") n.registeredAt = 0;
      if (typeof n.lastSeenAt !== "number") n.lastSeenAt = 0;
      if (typeof n.closed !== "boolean") n.closed = false;
      if (typeof n.closedAt !== "number" && n.closedAt !== null) n.closedAt = null;
    }
  }
  private loadStore(): Store {
    const p = this.storePath();
    const { store, reason } = this.parseStoreFile(p);
    if (store) {
      this.backfillStore(store);
      return store;
    }
    // No store file yet: first boot — an empty store is correct.
    if (reason === "missing") return { jobs: {}, workers: {}, names: {}, gates: [], seq: 0 };
    // Corrupt store.json (BRA-76 G7): recover from the backup when
    // it parses, and say so loudly — the recovery is reported
    // (console + corruption.log), never silent. A backup is at most
    // one save behind, and a slightly stale store is exactly what
    // the 1s lease sweep + trapId enqueue dedupe re-derive from —
    // so recovering here is safe where silently returning {} was
    // not (that dropped every queued job and worker). Same
    // recover-from-backup / fail-loudly-only-if-backup-also-bad
    // decision as BRA-77's queue recovery (G5).
    const backup = this.parseStoreFile(this.storeBackupPath());
    if (backup.store) {
      // Restore the recovered store atomically. saveStore would
      // back the corrupt store.json up first — it only backs up a
      // store that parses, so the good backup is never clobbered —
      // but this.store is not assigned yet, so write the restore
      // directly instead of going through saveStore.
      atomicWriteFile(p, JSON.stringify(backup.store, null, 2));
      const at = new Date().toISOString();
      const jobCount = Object.keys(backup.store.jobs).length;
      this.recordCorruption({
        kind: "worker-store-recovered",
        file: "store.json",
        lineNo: 0,
        reason: `store.json is corrupt (${reason}) — recovered ${jobCount} job(s) from store.json.bak`,
        excerpt: reason ?? "corrupt",
        at,
      });
      console.warn(
        `CORRUPT WORKER STORE: store.json is corrupt (${reason}) — recovered ${jobCount} job(s) from store.json.bak; see ${path.join(this.config.stateDir, "corruption.log")}`,
      );
      this.backfillStore(backup.store);
      return backup.store;
    }
    // Both files corrupt (or the backup is missing): fail loudly.
    // Never return {} — that silently dropped the whole worker queue.
    throw new CorruptWorkerStoreError(
      `store.json is corrupt (${reason}) and store.json.bak is ${backup.reason === "missing" ? "missing" : `also corrupt (${backup.reason})`} — refusing to guess. ` +
        `Inspect ${p} and ${this.storeBackupPath()}, restore a known-good copy, or delete store.json to start with an empty worker store (that drops every queued job).`,
    );
  }
  private saveStore(): void {
    // Back the current store up first — but only when it parses.
    // A corrupt store.json must never clobber a good backup: the
    // backup is the recovery source, and loadStore depends on it.
    const current = this.parseStoreFile(this.storePath());
    if (current.store) {
      atomicWriteFile(this.storeBackupPath(), JSON.stringify(current.store, null, 2));
    }
    atomicWriteFile(this.storePath(), JSON.stringify(this.store, null, 2));
  }
  /** Append one JSON line to the jobs log for a server-side event
   * with no job (a slot-trap refusal — the refusal is returned to
   * the caller AND logged, never silent). */
  private logEvent(event: string, extra: Record<string, unknown> = {}): void {
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      event,
      ...extra,
    });
    fs.appendFileSync(this.jobsLogPath(), line + "\n");
  }
  private logJob(event: string, job: Job, extra: Record<string, unknown> = {}): void {
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      event,
      jobId: job.jobId,
      spec: job.spec,
      status: job.status,
      workerId: job.workerId,
      attempts: job.attempts,
      ...extra,
    });
    fs.appendFileSync(this.jobsLogPath(), line + "\n");
  }
  private logScheduler(workerId: string, decision: string, reason: string, jobId: string | null): void {
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      workerId,
      decision,
      reason,
      jobId,
    });
    fs.appendFileSync(this.schedulerLogPath(), line + "\n");
  }

  // ------------------------------------------------------------ jobspecs
  private specFile(spec: string): string | null {
    const p = path.join(this.config.jobspecDir, `${spec}.md`);
    return fs.existsSync(p) ? p : null;
  }
  /** Content-addressed snapshot of one jobspec file (BRA-89): the
   * enqueue-time prose for a spec hash, under
   * <stateDir>/worker-jobs/jobspecs/<sha256>.md. A pool worker
   * re-reads its spec when the hash changes (worker-loop
   * ensureSpec); without the snapshot that re-read serves the
   * LIVE file, so a jobspec edited after enqueue changes what an
   * already-dispatched job's worker does. With it, GET /jobspec
   * with ?hash= serves the snapshot — the prose as enqueued.
   * Content-addressed, so a snapshot is written once and never
   * overwritten: two enqueues of the same hash share one file,
   * and a later edit (different hash) writes a different file. */
  private jobspecSnapshotPath(hash: string): string {
    return path.join(this.dir, "jobspecs", `${hash}.md`);
  }
  /** Snapshot the jobspec text for this hash, when a spec file
   * resolved. Best-effort is NOT an option here: the snapshot is
   * the guarantee, so a write failure fails the enqueue loudly
   * rather than silently leaving the pool on the live file. */
  private snapshotJobspec(specPath: string, specHash: string): void {
    const dest = this.jobspecSnapshotPath(specHash);
    if (fs.existsSync(dest)) return;
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    atomicWriteFile(dest, fs.readFileSync(specPath, "utf8"));
  }
  /** Jobspec metadata, read once per enqueue: path + sha256 (the
   * content-addressed cache key workers use) + the idempotency
   * policy (BRA-61). A spec declares
   * `<!-- idempotency: non-idempotent -->` anywhere in its file
   * when a re-queued attempt is NOT safe to re-run (side effects);
   * anything else — including no declaration and no spec file —
   * defaults to idempotent, which preserves the pre-BRA-61
   * re-queue behavior for every existing spec. */
  private specMeta(spec: string): { specPath: string | null; specHash: string | null; idempotent: boolean } {
    const p = this.specFile(spec);
    if (!p) return { specPath: null, specHash: null, idempotent: true };
    const text = fs.readFileSync(p, "utf8");
    const m = /idempotency:\s*(idempotent|non-idempotent)/i.exec(text);
    return {
      specPath: p,
      specHash: crypto.createHash("sha256").update(text).digest("hex"),
      idempotent: m ? m[1].toLowerCase() === "idempotent" : true,
    };
  }

  // ------------------------------------------------------------ workers
  /**
   * Touch a worker record (BRA-160): create it on first sight, refresh
   * lastSeenAt on every sight. `ownerSession` is the session that owns
   * this worker, presented by the worker at get-job (BRA-213's runner
   * passes it; a worker that presents none stays a legacy worker).
   * Last presentation wins: a worker id is a handle, the owner is
   * whoever currently presents it — so a presented owner replaces
   * the recorded one, and presenting nothing leaves the recorded
   * owner alone (a worker that stops presenting its owner does not
   * silently lose it mid-life).
   */
  private touchWorker(
    workerId: string,
    now: number,
    ownerSession?: string | null,
    ns: string = DEFAULT_NAMESPACE,
  ): WorkerInfo {
    let w = this.store.workers[workerId];
    if (!w) {
      w = {
        id: workerId,
        // Slice 4: stamped at first presentation; absent =
        // default. Callers refuse a presentation whose
        // selection disagrees with an existing record.
        ...this.nsStamp(ns),
        lastSpec: null,
        lastCompletedAt: null,
        completedBySpec: {},
        completedAtBySpec: {},
        totalCompleted: 0,
        lastSeenAt: now,
        ownerSession: ownerSession ?? null,
        // BRA-213: first sight is the spawn time.
        spawnedAt: now,
        closed: false,
        closedAt: null,
      };
      this.store.workers[workerId] = w;
    }
    w.lastSeenAt = now;
    if (ownerSession) w.ownerSession = ownerSession;
    // BRA-50: the name pointer moves with the worker — any name
    // bound to this worker id gets its lastSeenAt refreshed on
    // every sight, and its session pointer moved when a new owner
    // is presented (last presentation wins). Presenting nothing
    // leaves the recorded session alone.
    const ownNames = Object.fromEntries(
      Object.entries(this.store.names).filter(([, r]) => namespaceOf(r) === namespaceOf(w)),
    );
    for (const u of presentedNameUpdates(ownNames, workerId, ownerSession ?? null, now)) {
      const record = this.store.names[u.name];
      if (!record) continue;
      record.ownerSession = u.ownerSession;
      record.lastSeenAt = u.lastSeenAt;
    }
    return w;
  }
  /** The warm affinity worker for a spec: most recent completer
   * within the TTL, or null. Ties (same ms) break by higher count,
   * then by worker id for determinism. */
  private affinityWorkerFor(spec: string, now: number, ns: string = DEFAULT_NAMESPACE): string | null {
    let best: WorkerInfo | null = null;
    for (const w of Object.values(this.store.workers)) {
      if (namespaceOf(w) !== ns) continue;
      const at = w.completedAtBySpec[spec];
      if (typeof at !== "number" || now - at > this.config.affinityTtlMs) continue;
      if (
        !best ||
        at > (best.completedAtBySpec[spec] ?? 0) ||
        (at === (best.completedAtBySpec[spec] ?? 0) &&
          (w.completedBySpec[spec] ?? 0) > (best.completedBySpec[spec] ?? 0)) ||
        (at === (best.completedAtBySpec[spec] ?? 0) &&
          (w.completedBySpec[spec] ?? 0) === (best.completedBySpec[spec] ?? 0) &&
          w.id < best.id)
      ) {
        best = w;
      }
    }
    return best ? best.id : null;
  }

  // ------------------------------------------------------------ lease sweep
  /** Nudge one running job that has passed its nudge point with no
   * completion yet (BRA-61): once per attempt, when its age passes
   * NUDGE_FRACTION of its lease. The nudge is a warning shot, not a
   * punishment — it fires for a silent worker (no heartbeat since
   * assignment, lease about to expire) and for a heartbeating worker
   * running long past its estimate (still alive, still not done).
   * Delivery is threefold: the record (nudgeMessage, read back on
   * the worker's next heartbeat), jobs.log, and a "job-nudged" tick
   * event — the tick agent / coordinator is the layer that can
   * actually message a subagent session, so the event is what lets
   * a human or agent reach the worker. Returns true when it fired. */
  private nudgeJob(job: Job, now: number): boolean {
    if (job.status !== "running" || job.nudgedAt !== null) return false;
    if (typeof job.assignedAt !== "number") return false;
    if (now - job.assignedAt < job.leaseMs * NUDGE_FRACTION) return false;
    const silentMs = now - (job.lastHeartbeatAt ?? job.assignedAt);
    const message =
      `job ${job.jobId} spec "${job.spec}" has run ${now - job.assignedAt}ms with no completion ` +
      `(lease ${job.leaseMs}ms, silent ${silentMs}ms) — reply with your status (heartbeat with a note) ` +
      `or complete it; if you stay silent the lease expires and the job is re-queued to another worker` +
      (job.idempotent ? "" : ` — this spec is non-idempotent, so on expiry it FAILS instead of re-queuing`);
    job.nudgedAt = now;
    job.nudgeCount += 1;
    job.nudgeMessage = message;
    this.logJob("job-nudged", job, { silentMs, leaseMs: job.leaseMs, message });
    this.emitEvent("job-nudged", {
      ...this.nsStamp(namespaceOf(job)),
      jobId: job.jobId,
      runId: job.runId,
      trapId: job.trapId,
      detail: { silentMs, leaseMs: job.leaseMs, workerId: job.workerId, message },
    });
    return true;
  }

  /** Re-queue expired running jobs (or fail them at max attempts).
   * Called on every request and once a second. An expiry is a tick
   * event (BRA-65: a stuck worker wakes the tick agent) and wakes
   * every parked waiter (a re-queued job is assignable again).
   * Idempotency (BRA-61): a non-idempotent job is NEVER silently
   * re-run — on lease expiry it FAILS with a JobNotRetried error
   * naming the policy, so the coordinator/human decides instead of
   * the pool repeating a side effect. */
  sweepLeases(now = Date.now()): void {
    let changed = false;
    for (const job of Object.values(this.store.jobs)) {
      if (job.status !== "running") continue;
      if (this.nudgeJob(job, now)) changed = true;
      if (job.leaseUntil === null || job.leaseUntil > now) continue;
      job.attempts += 1;
      job.requeues += 1;
      const expiredWorker = job.workerId;
      job.workerId = null;
      job.leaseUntil = null;
      if (!job.idempotent) {
        job.status = "failed";
        job.completedAt = now;
        job.error = {
          name: "JobNotRetried",
          message: `job ${job.jobId} spec "${job.spec}" failed: lease expired with no completion (last worker ${expiredWorker ?? "unknown"}) and the spec is non-idempotent — it was NOT re-queued, because a retry may repeat a side effect; escalate to the coordinator/human`,
        };
        this.logJob("job-failed", job, { reason: "lease-expired-non-idempotent", lastWorker: expiredWorker });
        this.emitEvent("job-failed", {
          ...this.nsStamp(namespaceOf(job)),
          jobId: job.jobId,
          runId: job.runId,
          trapId: job.trapId,
          detail: { error: job.error, reason: "lease-expired-non-idempotent", lastWorker: expiredWorker ?? null },
        });
      } else if (job.attempts >= job.maxAttempts) {
        job.status = "failed";
        job.completedAt = now;
        job.error = {
          name: "JobFailed",
          message: `job ${job.jobId} spec "${job.spec}" failed: lease expired ${job.attempts} time(s) with no completion (last worker ${expiredWorker ?? "unknown"})`,
        };
        this.logJob("job-failed", job, { reason: "lease-expired", lastWorker: expiredWorker });
      } else {
        job.status = "queued";
        job.assignedAt = null;
        job.requeueReason = "lease-expired";
        this.logJob("job-timeout-requeue", job, { reason: "lease-expired", lastWorker: expiredWorker });
      }
      changed = true;
      this.emitEvent("lease-expired", {
        ...this.nsStamp(namespaceOf(job)),
        jobId: job.jobId,
        runId: job.runId,
        trapId: job.trapId,
        detail: { attempts: job.attempts, status: job.status, lastWorker: expiredWorker ?? null },
      });
    }
    if (changed) {
      this.saveStore();
      this.hub.notify();
    }
  }

  // ------------------------------------------------------------ handlers
  private enqueue(body: any, ns: string = DEFAULT_NAMESPACE): { status: number; body: unknown } {
    const spec = body?.spec;
    if (typeof spec !== "string" || !spec) {
      return { status: 400, body: { error: "enqueue requires a string spec" } };
    }
    // Slice 4: the job lands in the caller's namespace, and
    // only there — a run recorded in another namespace
    // refuses with the unknown-run words before anything is
    // created or adopted.
    const runRefusal = this.runNamespaceRefusal(
      typeof body?.runId === "string" ? body.runId : "",
      ns,
    );
    if (runRefusal) return runRefusal;
    // G3 (BRA-75): trapId-keyed enqueue idempotency. A trapId names
    // one trap execution (runId/trap-N, Q9). If a job already exists
    // for this trapId, the host crashed mid-dispatch and is
    // re-dispatching — return the existing job instead of creating
    // a second one, or the work runs twice and the first result is
    // orphaned. Any status dedupes: a live job is adopted and
    // waited for; a terminal job's result/error is returned as-is.
    // The spec must match — a trapId with a different spec is a
    // trapId collision (a host bug), so fall through to a fresh job
    // rather than adopting the wrong work, and make it visible.
    if (typeof body?.trapId === "string" && body.trapId) {
      const existing = Object.values(this.store.jobs).find((j) => j.trapId === body.trapId);
      if (existing && namespaceOf(existing) !== ns) {
        // TrapIds stay globally unique: a cross-namespace
        // reuse refuses generic — no jobId, status, or
        // namespace of the existing job is named, and no
        // second job is created under the same trapId.
        return {
          status: 409,
          body: { error: "enqueue refused: trapId already in use — nothing enqueued" },
        };
      }
      if (existing && existing.spec === spec) {
        this.logJob("job-enqueue-deduped", existing);
        return { status: 200, body: { jobId: existing.jobId, status: existing.status, deduped: true } };
      }
      if (existing) {
        this.logJob("job-enqueue-trapId-collision", existing, { requestedSpec: spec });
      }
    }
    // Role-targeted traps (slot → role → session, two hops): a
    // trap that names a handler slot (`targetSlot`) is resolved by
    // the enqueue path BEFORE the job is created — an unbound slot,
    // a missing roster entry, or a dead session refuses at launch
    // (fail fast), never queued into the void. The refusal is
    // returned to the caller and logged (logEvent below + the
    // coordinator records it in the incident record). A slot
    // resolution overrides an explicit `targetSession` — the slot's
    // session is authoritative, and the two must never disagree
    // silently. Non-slot enqueues are untouched by this block.
    let slotResolution: { slot: string; role: string; session: string } | null = null;
    if (body?.targetSlot !== undefined) {
      const slot = body.targetSlot;
      if (typeof slot !== "string" || !slot) {
        const error = "role-targeted-traps: targetSlot must be a non-empty slot name string";
        this.logEvent("slot-trap-refused", { targetSlot: slot ?? null, error });
        return { status: 400, body: { error } };
      }
      // Authority (Option A, ruled Director Nov 22): only the
      // coordinator and Director-launched workflows enqueue
      // slot-targeted traps.
      const authorityError = slotCallerError(body?.slotCaller);
      if (authorityError !== null) {
        this.logEvent("slot-trap-refused", { targetSlot: slot, slotCaller: body?.slotCaller ?? null, error: authorityError });
        return { status: 400, body: { error: authorityError } };
      }
      const bindingErrors = validateSlotBindings(body?.slotBindings);
      if (bindingErrors.length > 0) {
        const error = bindingErrors[0];
        this.logEvent("slot-trap-refused", { targetSlot: slot, error });
        return { status: 400, body: { error } };
      }
      const { roster, errors: rosterErrors } = readRoster(this.config.stateDir);
      if (rosterErrors.length > 0) {
        const error = rosterErrors[0];
        this.logEvent("slot-trap-refused", { targetSlot: slot, error });
        return { status: 400, body: { error } };
      }
      const registry = buildRegistry(
        Object.values(this.store.workers).filter((w) => namespaceOf(w) === ns),
        Object.values(this.store.jobs).filter((j) => namespaceOf(j) === ns),
        Date.now(),
      );
      const live = liveSessionsFromRegistry(registry);
      const resolved = resolveSlotToSession(
        slot,
        isPlainObject(body?.slotBindings) ? (body.slotBindings as Record<string, string>) : undefined,
        roster,
        live,
      );
      if ("error" in resolved) {
        this.logEvent("slot-trap-refused", { targetSlot: slot, error: resolved.error });
        return { status: 400, body: { error: resolved.error } };
      }
      slotResolution = { slot, role: resolved.role, session: resolved.session };
    }
    const now = Date.now();
    this.store.seq += 1;
    const jobId = `job-${this.store.seq}-${now.toString(36)}`;
    const { specPath, specHash, idempotent } = this.specMeta(spec);
    // BRA-89: snapshot the enqueue-time jobspec prose (see
    // snapshotJobspec) — a pool worker's re-read must serve the
    // prose as enqueued, not the live file. The host's trap-code
    // pin refuses LATER dispatches when the prose changes; the
    // snapshot covers the job ALREADY dispatched.
    if (specPath && specHash) this.snapshotJobspec(specPath, specHash);
    // A slot-targeted trap defaults to high priority (2) when the
    // caller supplies none — incident traps outrank the role's loop
    // work (default 3); a caller-supplied priority (1–4) wins.
    const priority =
      typeof body?.priority === "number" && body.priority >= 1 && body.priority <= 4
        ? Math.floor(body.priority)
        : slotResolution !== null
          ? SLOT_TRAP_DEFAULT_PRIORITY
          : 3;
    const est = this.costModel.estimate(`job:${spec}`);
    // Cost-derived lease (BRA-61): an explicit per-enqueue lease
    // wins; otherwise the lease is the cost-model p90 for this spec
    // times LEASE_P90_MULTIPLIER, clamped into [MIN, MAX] — a long
    // job is not killed at 5 minutes and a short one does not hold
    // a slot for 5. With no recorded actuals the server default
    // applies (leaseSource "default", not a guess).
    let leaseMs: number;
    let leaseSource: "explicit" | "cost-model" | "default";
    if (typeof body?.leaseMs === "number" && body.leaseMs > 0) {
      leaseMs = Math.floor(body.leaseMs);
      leaseSource = "explicit";
    } else if (est) {
      leaseMs = Math.max(
        DEFAULT_LEASE_MIN_MS,
        Math.min(DEFAULT_LEASE_MAX_MS, Math.round(est.p90Ms * LEASE_P90_MULTIPLIER)),
      );
      leaseSource = "cost-model";
    } else {
      leaseMs = this.config.leaseMs;
      leaseSource = "default";
    }
    const job: Job = {
      jobId,
      ...this.nsStamp(ns),
      spec,
      specPath,
      specHash,
      input: body?.input ?? null,
      runId: typeof body?.runId === "string" ? body.runId : "",
      trapId: typeof body?.trapId === "string" ? body.trapId : "",
      // BRA-211: the dispatch target as requested and the resolved
      // session (the owner tag), as stamped by the host at dispatch.
      // BRA-160 enforces it in the scheduler (decide owner-only,
      // job/exec owner-preferred — see scheduler.ts) and the
      // reassignment operation retags it. A re-dispatch adopts the
      // existing job unchanged (trapId dedup above): the host
      // re-derives the resolved session from the run on every
      // dispatch, so the tag on the adopted job is the one resolved
      // at first dispatch — UNLESS the run was reassigned, in which
      // case the retag rewrote the job's tag in place and the
      // adopted job carries the NEW owner (BRA-160, comment
      // 2611dee1: reassignment explicitly rewrites deduped jobs'
      // tags; the proof is §D case R in tests/test-bra160.ts).
      // Role-targeted trap: `target` records the slot as requested
      // and `targetSession` the session the two hops resolved it
      // to (the slot's session is authoritative over an explicit
      // targetSession). A non-slot enqueue keeps the caller's tag.
      target: slotResolution !== null ? slotResolution.slot : typeof body?.target === "string" ? body.target : null,
      targetSession:
        slotResolution !== null
          ? slotResolution.session
          : typeof body?.targetSession === "string"
            ? body.targetSession
            : null,
      // BRA-50: the named agent as requested — the host resolved
      // it to targetSession at dispatch; the name is recorded
      // here so the reassign rewrite can re-resolve it (the tag
      // moves with the name, not with the run's new owner).
      targetName: typeof body?.targetName === "string" ? body.targetName : null,
      priority,
      cpuHeavy: body?.cpuHeavy === true,
      isDecision: body?.isDecision === true,
      tokensEst:
        typeof body?.tokensEst === "number" && Number.isFinite(body.tokensEst) && body.tokensEst > 0
          ? Math.floor(body.tokensEst)
          : 0,
      estDurationMs: est ? Math.round(est.meanMs) : null,
      workspace: typeof body?.workspace === "string" ? body.workspace : null,
      status: "queued",
      workerId: null,
      attempts: 0,
      maxAttempts:
        typeof body?.maxAttempts === "number" && body.maxAttempts >= 1 ? Math.floor(body.maxAttempts) : this.config.maxAttempts,
      leaseMs,
      leaseSource,
      leaseUntil: null,
      lastHeartbeatAt: null,
      nudgedAt: null,
      nudgeCount: 0,
      nudgeMessage: null,
      requeueReason: null,
      requeues: 0,
      idempotent,
      enqueuedAt: now,
      assignedAt: null,
      completedAt: null,
    };
    this.store.jobs[jobId] = job;
    this.saveStore();
    this.logJob(
      "job-enqueued",
      job,
      slotResolution !== null ? { targetSlot: slotResolution.slot, slotRole: slotResolution.role } : {},
    );
    // A new job may satisfy a worker parked in a long-poll get-job.
    this.hub.notify();
    return {
      status: 200,
      body:
        slotResolution !== null
          ? {
              jobId,
              status: "queued" as JobStatus,
              targetSlot: slotResolution.slot,
              role: slotResolution.role,
              targetSession: slotResolution.session,
            }
          : { jobId, status: "queued" as JobStatus, ...this.nsStamp(ns) },
    };
  }

  /**
   * Per-owner liveness signals (BRA-160) — GET /owners. The engine's
   * side of the dead-owner trigger: the Director's supervision check
   * reads these signals and applies the pure `detectDeadOwners`
   * (scheduler.ts) to decide; the engine never reassigns by itself.
   * An owner appears when it has workers, or when jobs carry its tag
   * (an owner with jobs but no workers is itself a signal — its
   * lastSeenAt is null). `leaseExpiredRequeues` counts the owner's
   * jobs whose requeueReason is "lease-expired".
   */
  private listOwners(ns: string = DEFAULT_NAMESPACE): { status: number; body: unknown } {
    const byOwner = new Map<string, OwnerLiveness>();
    const ensure = (owner: string): OwnerLiveness => {
      let o = byOwner.get(owner);
      if (!o) {
        o = { ownerSession: owner, workerIds: [], lastSeenAt: null, runningJobs: 0, leaseExpiredRequeues: 0 };
        byOwner.set(owner, o);
      }
      return o;
    };
    for (const w of Object.values(this.store.workers)) {
      if (!w.ownerSession || namespaceOf(w) !== ns) continue;
      const o = ensure(w.ownerSession);
      o.workerIds.push(w.id);
      if (o.lastSeenAt === null || w.lastSeenAt > o.lastSeenAt) o.lastSeenAt = w.lastSeenAt;
    }
    for (const j of Object.values(this.store.jobs)) {
      if (!j.targetSession || namespaceOf(j) !== ns) continue;
      const o = ensure(j.targetSession);
      if (j.status === "running") o.runningJobs += 1;
      if (j.requeueReason === "lease-expired") o.leaseExpiredRequeues += 1;
    }
    const owners = [...byOwner.values()].sort((a, b) => (a.ownerSession < b.ownerSession ? -1 : 1));
    return { status: 200, body: { owners } };
  }

  /**
   * Reassign a run to a new owner (BRA-160) — POST /reassign-run.
   * The Director's supervisor operation, for a dead or unresponsive
   * owner. Two parts, in order:
   *
   * 1. The run record: a driver Host updates the owner on the queue
   *    entry AND the registry entry (Host.reassignRunOwner — both
   *    records, because runAttribution reads the queue first). A run
   *    with no record at all is a 404; an empty newOwner is a 400.
   *    `launchedBy` is provenance and never changes.
   * 2. The jobs: every queued + running job of the run is retagged
   *    to the new owner IN PLACE. Terminal jobs keep their
   *    historical tag. This is the dedup fix (comment 2611dee1):
   *    the dedup is a trapId lookup over this map, so rewriting the
   *    job's tag rewrites the deduped job's tag — a later
   *    re-dispatch adopts the job with the NEW owner even when the
   *    re-dispatching host still carries the old one. The proof is
   *    §D case R in tests/test-bra160.ts.
   *
   * The response names the pending decide explicitly:
   * `decideRetagged` is true with the job id when a queued decide
   * of this run now carries the new owner, false with a null id
   * when the run has no pending decide. A "run-reassigned" tick
   * event is emitted (the tick agent notices a stalled run moved),
   * and parked get-job waiters are woken — the new owner's workers
   * are waiting for exactly these jobs.
   */
  private async reassignRun(body: any, ns: string = DEFAULT_NAMESPACE, token?: string): Promise<{ status: number; body: unknown }> {
    const runId = body?.runId;
    const newOwner = body?.newOwner;
    if (typeof runId !== "string" || !runId) {
      return { status: 400, body: { error: "reassign-run requires a runId string" } };
    }
    if (typeof newOwner !== "string" || !newOwner) {
      return { status: 400, body: { error: "reassign-run requires a newOwner string" } };
    }
    const host = await this.driverHost(ns, token);
    let oldOwner: string | null;
    try {
      const r = host.reassignRunOwner(runId, newOwner);
      oldOwner = r.oldOwner;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (/no run /.test(msg)) return { status: 404, body: { error: msg } };
      return { status: 400, body: { error: msg } };
    }
    let retaggedQueued = 0;
    let retaggedRunning = 0;
    // BRA-50: named jobs re-resolve their name at reassign — the
    // tag moves with the name, not with the run's new owner. A
    // named job whose name still resolves is re-stamped to the
    // session the name resolves to NOW (counted in `reresolved`,
    // not in the newOwner counts); a named job whose name no
    // longer resolves falls back to the Director's newOwner tag
    // (the run still has exactly one owner) and the name is
    // listed in `namesUnresolved` so the failure is named, not
    // silent. Unnamed jobs retag to newOwner exactly as before
    // (BRA-160).
    let reresolved = 0;
    const namesUnresolved: string[] = [];
    let pendingDecideJobId: string | null = null;
    for (const job of Object.values(this.store.jobs)) {
      if (job.runId !== runId || namespaceOf(job) !== ns) continue;
      if (job.status !== "queued" && job.status !== "running") continue;
      const named = typeof job.targetName === "string" && job.targetName !== "";
      const nameRecord = named ? this.store.names[job.targetName as string] : undefined;
      const resolved =
        named && nameRecord && namespaceOf(nameRecord) === ns
          ? resolveNamedAgent(this.store.names, job.targetName as string)
          : null;
      if (named && resolved) {
        if (job.targetSession !== resolved.ownerSession) {
          const oldSession = job.targetSession;
          job.targetSession = resolved.ownerSession;
          reresolved += 1;
          this.logJob("job-name-reresolved", job, {
            targetName: job.targetName,
            oldSession,
            newSession: resolved.ownerSession,
          });
        }
      } else {
        if (named && !namesUnresolved.includes(job.targetName as string)) {
          namesUnresolved.push(job.targetName as string);
        }
        if (job.targetSession !== newOwner) {
          job.targetSession = newOwner;
          if (job.status === "queued") retaggedQueued += 1;
          else retaggedRunning += 1;
          this.logJob("job-retagged", job, { oldOwner, newOwner });
        }
      }
      if (job.isDecision && job.status === "queued" && pendingDecideJobId === null) {
        pendingDecideJobId = job.jobId;
      }
    }
    this.saveStore();
    this.emitEvent("run-reassigned", {
      ...this.nsStamp(ns),
      runId,
      detail: { oldOwner, newOwner, retaggedQueued, retaggedRunning, reresolved, namesUnresolved },
    });
    // A retagged job may satisfy a worker parked in a long-poll
    // get-job (the new owner's workers are waiting for exactly this).
    this.hub.notify();
    return {
      status: 200,
      body: {
        runId,
        oldOwner,
        newOwner,
        retaggedQueued,
        retaggedRunning,
        decideRetagged: pendingDecideJobId !== null,
        pendingDecideJobId,
        // BRA-50: named jobs re-resolved to their name's current
        // session (reresolved), and any name that no longer
        // resolves (its jobs fell back to newOwner).
        reresolved,
        namesUnresolved,
      },
    };
  }

  /**
   * One selection+assignment attempt (BRA-66): the check the
   * long-poll get-job re-runs on every notify(). Pure on the null
   * path — selection reads state only, and no scheduler decision is
   * logged there (a parked wait re-checks every second; logging
   * each re-check would spam scheduler.log). On the success path it
   * assigns the job (status running + lease), records the quota
   * dispatch, and persists — atomically, because the check runs
   * synchronously inside the hub's notify() and JS is
   * single-threaded. The caller logs the outcome once, from the
   * returned decision/reason/blocked list.
   */
  /**
   * Register a worker under an owner (BRA-213) — POST
   * /register-worker. The lead's spawn record: the registry knows
   * the worker before its first get-job. A worker with no owner is
   * refused loudly (400, via validateRegistration) — registration
   * is where the owner is asserted. A closed worker cannot
   * re-register (409: closed is terminal, spawn a new worker id).
   * Re-registering a live worker re-asserts its owner (last
   * presentation wins, same rule as touchWorker) and refreshes
   * lastSeenAt; it never resets spawnedAt.
   *
   * BRA-50: an optional `name` binds the worker id to a named
   * agent in the same call — the registration binding. The
   * binding is validated before anything is written (an unowned
   * binding is refused 400, a name held by a live worker or a
   * closed name is refused 409, both via the pure check in
   * worker-registry.ts); the response carries the bound name
   * record as an additive `name` field (null when no name was
   * given).
   */
  private registerWorker(body: any, ns: string = DEFAULT_NAMESPACE): { status: number; body: unknown } {
    let v: { workerId: string; ownerSession: string };
    try {
      v = validateRegistration(body?.workerId, body?.ownerSession);
    } catch (e) {
      return { status: 400, body: { error: e instanceof Error ? e.message : String(e) } };
    }
    const now = Date.now();
    // Slice 4: worker ids and named-agent names stay
    // globally unique — a cross-namespace reuse refuses
    // generic (no namespace, owner, or status named) before
    // anything is written.
    const priorWorker = this.store.workers[v.workerId];
    if (priorWorker && namespaceOf(priorWorker) !== ns) {
      return {
        status: 409,
        body: {
          error: `namespace refused: worker ${v.workerId} already exists — worker ids are globally unique, spawn a new worker id; nothing written`,
        },
      };
    }
    if (typeof body?.name === "string") {
      const priorName = this.store.names[body.name];
      if (priorName && namespaceOf(priorName) !== ns) {
        return {
          status: 409,
          body: {
            error: `namespace refused: named agent ${JSON.stringify(body.name)} already exists — names are globally unique, register a new name; nothing written`,
          },
        };
      }
    }
    // BRA-50: validate the name binding BEFORE anything is
    // written, so a refused binding never leaves a half-written
    // registration behind.
    let nameRecord: NamedAgentRecord | null = null;
    if (body?.name !== undefined && body?.name !== null) {
      try {
        const nv = validateNameBinding(body.name, v.workerId, v.ownerSession);
        nameRecord = prepareNameBinding(this.store.names, this.store.workers, nv.name, nv.workerId, nv.ownerSession, now);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (e instanceof NameBindingConflictError) {
          return { status: 409, body: { error: msg } };
        }
        return { status: 400, body: { error: msg } };
      }
    }
    const existing = this.store.workers[v.workerId];
    if (existing?.closed) {
      return { status: 409, body: { error: `worker ${v.workerId} is closed — closed is terminal, spawn a new worker id` } };
    }
    const w = this.touchWorker(v.workerId, now, v.ownerSession, ns);
    if (nameRecord) {
      if (ns !== DEFAULT_NAMESPACE) nameRecord.namespace = ns;
      this.store.names[nameRecord.name] = nameRecord;
    }
    this.saveStore();
    const [entry] = buildRegistry(
      { [w.id]: w },
      Object.values(this.store.jobs).filter((j) => namespaceOf(j) === ns),
      now,
    );
    return {
      status: 200,
      body: {
        worker: entry,
        name: nameRecord ? describeNamedAgent(nameRecord, w, now) : null,
      },
    };
  }

  /**
   * The name registry (BRA-50) — GET /names. One described entry
   * per name record (name + worker id + last-seen session +
   * silence + status), sorted by name. Closed names stay listed
   * with status "closed" — the record is history, not a live
   * name.
   */
  private listNames(ns: string = DEFAULT_NAMESPACE): { status: number; body: unknown } {
    const names = buildNameRegistry(
      Object.fromEntries(Object.entries(this.store.names).filter(([, r]) => namespaceOf(r) === ns)),
      Object.values(this.store.workers).filter((w) => namespaceOf(w) === ns),
      Date.now(),
    );
    return { status: 200, body: { names } };
  }

  /**
   * One name (BRA-50) — GET /names/:name. The dark-name report:
   * the name, the last-seen session, and the silence duration —
   * the failure is named here, never silently re-routed. A dark
   * name (bound worker closed or silent) still returns 200 with
   * status "dead"; only a name that was never registered — or was
   * closed — is a 404 (a closed name never resolves, so the host
   * refuses it loudly at enqueue on this 404).
   */
  private getName(name: string, ns: string = DEFAULT_NAMESPACE): { status: number; body: unknown } {
    const record = this.store.names[name];
    if (!record || namespaceOf(record) !== ns) {
      return { status: 404, body: { error: `no named agent "${name}"` } };
    }
    if (record.closed) {
      return { status: 404, body: { error: `named agent "${name}" is closed — a closed name never resolves` } };
    }
    const worker = this.store.workers[record.workerId] ?? null;
    return { status: 200, body: { name: describeNamedAgent(record, worker, Date.now()) } };
  }

  /**
   * Close a name (BRA-50) — POST /close-name. The only release:
   * the record is marked closed (closedAt = now) and never
   * resolves or re-binds again — closed is terminal, register a
   * new name. The record persists as history, like a closed
   * worker. Unknown name is a 404; closing an already-closed
   * name is a 200 with alreadyClosed true (idempotent). Close
   * never touches a job's tag: jobs already stamped to the name's
   * session keep it, and the reassign rewrite lists the name as
   * unresolved rather than inventing a new session.
   */
  private closeName(body: any, ns: string = DEFAULT_NAMESPACE): { status: number; body: unknown } {
    const name = body?.name;
    if (typeof name !== "string" || !name) {
      return { status: 400, body: { error: "close-name requires a name string" } };
    }
    const record = this.store.names[name];
    if (!record || namespaceOf(record) !== ns) {
      return { status: 404, body: { error: `no named agent "${name}"` } };
    }
    const now = Date.now();
    const alreadyClosed = record.closed;
    if (!alreadyClosed) {
      record.closed = true;
      record.closedAt = now;
      this.saveStore();
    }
    const worker = this.store.workers[record.workerId] ?? null;
    return { status: 200, body: { name: describeNamedAgent(record, worker, now), alreadyClosed } };
  }

  /**
   * The worker registry (BRA-213) — GET /workers. One entry per
   * worker record (owner + spawned-at + last-seen + status +
   * running job), sorted by worker id. `owner` filters to one
   * lead's workers; no filter is the PM's view of all workers.
   * Closed workers stay listed with status "closed" — the record
   * is history, not a live worker.
   */
  private listWorkers(ownerFilter: string | null, ns: string = DEFAULT_NAMESPACE): { status: number; body: unknown } {
    const entries = buildRegistry(
      Object.values(this.store.workers).filter((w) => namespaceOf(w) === ns),
      Object.values(this.store.jobs).filter((j) => namespaceOf(j) === ns),
      Date.now(),
    );
    const workers = ownerFilter ? entries.filter((e) => e.ownerSession === ownerFilter) : entries;
    return { status: 200, body: { workers } };
  }

  /**
   * Close a worker (BRA-213) — POST /close-worker. The lead's
   * clean shutdown: the record is marked closed (closedAt = now)
   * and parked get-job waiters are woken so the worker learns
   * promptly. An in-flight job is NOT cancelled — the worker
   * finishes it under its existing lease, completes it, then
   * exits; close never touches a job's lease. Unknown worker is
   * a 404; closing an already-closed worker is a 200 with
   * alreadyClosed true (idempotent — a second close is not an
   * error). No system event is emitted: closing needs no tick
   * action, and the registry entry is the audit record.
   */
  private closeWorker(body: any, ns: string = DEFAULT_NAMESPACE): { status: number; body: unknown } {
    const workerId = body?.workerId;
    if (typeof workerId !== "string" || !workerId) {
      return { status: 400, body: { error: "close-worker requires a workerId string" } };
    }
    const w = this.store.workers[workerId];
    if (!w || namespaceOf(w) !== ns) return { status: 404, body: { error: `no worker ${workerId}` } };
    const now = Date.now();
    const alreadyClosed = w.closed;
    const runningJobId =
      Object.values(this.store.jobs).find((j) => j.status === "running" && j.workerId === workerId)?.jobId ?? null;
    if (!alreadyClosed) {
      w.closed = true;
      w.closedAt = now;
      w.lastSeenAt = now;
      this.saveStore();
      // Wake parked get-job waiters: a parked worker re-runs
      // selection, hits the closed guard, and exits promptly
      // instead of sleeping out its long-poll.
      this.hub.notify();
    }
    return {
      status: 200,
      body: { workerId, closed: true, alreadyClosed, wasRunning: runningJobId !== null, runningJobId },
    };
  }

  private tryAssignJob(workerId: string): {
    assignment: JobAssignment | null;
    decision: string;
    reason: string;
    blocked: Array<{ jobId: string; detail: string }>;
  } {
    const now = Date.now();
    if (!this.store.workers[workerId]) {
      return { assignment: null, decision: "none-available", reason: `unknown worker ${workerId}`, blocked: [] };
    }
    // BRA-213: a closed worker never claims another job — not
    // even one already queued for it. The get-job handler answers
    // closed workers before parking, but a worker closed while
    // parked re-runs selection on the hub wake, so the guard lives
    // here too: selection itself refuses the closed worker.
    if (this.store.workers[workerId].closed) {
      return { assignment: null, decision: "none-available", reason: `worker ${workerId} is closed`, blocked: [] };
    }
    // Fresh estimates at selection time: actuals recorded since
    // enqueue may have changed the cost of a queued spec.
    // Slice 4: a worker only ever claims its own
    // namespace's jobs — selection, the serial-spec lock,
    // affinity, and quotas are all scoped to it.
    const ns = namespaceOf(this.store.workers[workerId]);
    const queued = Object.values(this.store.jobs)
      .filter((j) => j.status === "queued" && namespaceOf(j) === ns)
      .map((j) => {
        const est = this.costModel.estimate(`job:${j.spec}`);
        return {
          jobId: j.jobId,
          spec: j.spec,
          enqueuedAt: j.enqueuedAt,
          priority: j.priority,
          estDurationMs: est ? Math.round(est.meanMs) : j.estDurationMs,
          cpuHeavy: j.cpuHeavy,
          isDecision: j.isDecision,
          tokensEst: j.tokensEst,
          // BRA-160: the owner tag the scheduler enforces (decide
          // owner-only, job/exec owner-preferred).
          targetSession: j.targetSession ?? null,
        };
      });
    const worker = this.store.workers[workerId];
    const workerView = {
      id: worker.id,
      lastSpec: worker.lastSpec,
      lastCompletedAt: worker.lastCompletedAt,
      completedAtBySpec: worker.completedAtBySpec,
      // BRA-160: the session that owns this worker (null = legacy).
      ownerSession: worker.ownerSession ?? null,
    };
    const affinityFor = (spec: string): string | null => this.affinityWorkerFor(spec, now, ns);
    // Serial-commit lock (BRA-160): the specs with a job currently
    // running — a queued job of a serial spec is takeable only
    // while no job of that spec runs.
    const runningSpecs = new Set(
      Object.values(this.store.jobs)
        .filter((j) => j.status === "running" && namespaceOf(j) === ns)
        .map((j) => j.spec),
    );
    // Dispatch loop: the scheduler picks, quotas vet the pick. A
    // blocked pick is excluded and selection re-runs, so one blocked
    // job never starves the queue behind it. The loop is bounded by
    // the queue size; each iteration excludes at least one job.
    const excluded = new Set<string>();
    const blocked: Array<{ jobId: string; detail: string }> = [];
    let sel = this.scheduler.selectJobForWorker(
      workerView,
      queued.filter((j) => !excluded.has(j.jobId)),
      now,
      affinityFor,
      { runningSpecs },
    );
    while (sel.job) {
      const job = this.store.jobs[sel.job.jobId];
      const check = this.quotaFor(ns).check(
        { isDecision: job.isDecision, cpuHeavy: job.cpuHeavy, tokensEst: job.tokensEst },
        this.liveCounts(ns),
        now,
      );
      if (check.allowed) break;
      excluded.add(job.jobId);
      blocked.push({ jobId: job.jobId, detail: `${check.reason}: ${check.detail}` });
      sel = this.scheduler.selectJobForWorker(
        workerView,
        queued.filter((j) => !excluded.has(j.jobId)),
        now,
        affinityFor,
        { runningSpecs },
      );
    }
    if (!sel.job) {
      if (excluded.size > 0) {
        return {
          assignment: null,
          decision: "none-quota",
          reason: `all ${excluded.size} candidate(s) quota-blocked`,
          blocked,
        };
      }
      return { assignment: null, decision: sel.decision, reason: sel.reason, blocked };
    }
    const job = this.store.jobs[sel.job.jobId];
    this.quotaFor(ns).recordDispatch(
      { isDecision: job.isDecision, cpuHeavy: job.cpuHeavy, tokensEst: job.tokensEst },
      now,
    );
    this.saveQuotas();
    job.status = "running";
    job.workerId = workerId;
    job.assignedAt = now;
    job.leaseUntil = now + job.leaseMs;
    // A new attempt is a fresh lease: the worker is alive at
    // assignment (lastHeartbeatAt = assignedAt), the nudge state
    // resets (the new worker gets its own warning shot). nudgeCount
    // is cumulative across attempts — jobs.log is the per-attempt
    // history. requeueReason is NOT cleared: it is the history of
    // the last re-queue, and a poll that arrives after the retry
    // still needs it to name the re-queue (BRA-61).
    job.lastHeartbeatAt = now;
    job.nudgedAt = null;
    job.nudgeMessage = null;
    this.saveStore();
    const assignment: JobAssignment = {
      jobId: job.jobId,
      spec: job.spec,
      specPath: job.specPath,
      specHash: job.specHash,
      input: job.input,
      runId: job.runId,
      trapId: job.trapId,
      workspace: job.workspace,
      ...this.nsStamp(ns),
      attempt: job.attempts + 1,
      leaseMs: job.leaseMs,
      leaseUntil: job.leaseUntil,
    };
    return { assignment, decision: sel.decision, reason: sel.reason, blocked };
  }

  /**
   * get-job, blocking (BRA-66): the call parks in the wait hub
   * until a job is assignable to this worker, or waitMs expires.
   * waitMs defaults to 60s (DEFAULT_GET_JOB_WAIT_MS); waitMs=0 is
   * the old immediate return. The selection re-runs on every
   * notify (enqueue, completion, lease expiry, the 1s sweep) — a
   * worker neither spins when idle nor waits out a poll interval
   * when a job arrives. The outcome is logged ONCE here, not in
   * the check: a parked wait re-checks every second, and logging
   * each re-check would spam scheduler.log.
   */
  private async getJob(url: URL, ns: string = DEFAULT_NAMESPACE, signal?: AbortSignal): Promise<{ status: number; body: unknown }> {
    const workerId = url.searchParams.get("workerId") ?? "";
    if (!workerId) return { status: 400, body: { error: "get-job requires ?workerId=" } };
    const waitMs = WorkerServer.clampLongPoll(url.searchParams.get("waitMs"), DEFAULT_GET_JOB_WAIT_MS);
    // BRA-160: the session that owns this worker, presented by the
    // worker (BRA-213's runner passes it). Recorded on the worker
    // record — last presentation wins — and read by the scheduler
    // for owner-routed dispatch. Absent = legacy worker.
    const ownerSession = url.searchParams.get("ownerSession") ?? null;
    const now = Date.now();
    this.sweepLeases(now);
    // Slice 4: an existing worker id presented from another
    // namespace refuses generic — ids are globally unique
    // and the record's namespace/owner/status stay unnamed.
    const prior = this.store.workers[workerId];
    if (prior && namespaceOf(prior) !== ns) {
      return {
        status: 409,
        body: {
          error: `namespace refused: worker ${workerId} already exists — worker ids are globally unique, spawn a new worker id; nothing done`,
        },
      };
    }
    // BRA-213: a closed worker never claims another job. Answer
    // before touchWorker — a closed worker must not refresh its
    // liveness (it stays visibly closed) and must not park in a
    // long-poll it will never be assigned from.
    if (this.store.workers[workerId]?.closed) {
      return { status: 200, body: { job: null, closed: true } };
    }
    this.touchWorker(workerId, now, ownerSession, ns);
    this.saveStore();
    let last: { decision: string; reason: string; blocked: Array<{ jobId: string; detail: string }> } = {
      decision: "none-available",
      reason: "queue empty",
      blocked: [],
    };
    const assignment = await this.hub.waitFor(
      () => {
        // BRA-213: a worker closed while parked must learn
        // promptly — the wait resolves on the closed marker, not
        // just on an assignment. (waitFor only resolves on a
        // non-null check result; returning null here would sleep
        // out the whole long-poll.) The marker is translated to
        // { job: null, closed: true } below.
        if (this.store.workers[workerId]?.closed) return "closed" as const;
        const r = this.tryAssignJob(workerId);
        last = { decision: r.decision, reason: r.reason, blocked: r.blocked };
        return r.assignment;
      },
      waitMs,
      signal,
    );
    // The caller disconnected mid-wait (the waiter was unregistered
    // and nothing was assigned to it): say nothing more — logging
    // a "none-available" for a dead caller is noise, and the
    // response goes nowhere anyway.
    if (signal?.aborted) return { status: 200, body: { job: null } };
    // BRA-213: the worker was closed while parked (or between the
    // top check and the wait). No job, no logging — the close is
    // the answer.
    if (assignment === "closed") {
      return { status: 200, body: { job: null, closed: true } };
    }
    for (const b of last.blocked) {
      this.logScheduler(workerId, "quota-blocked", b.detail, b.jobId);
    }
    if (!assignment) {
      if (last.blocked.length) {
        this.logScheduler(
          workerId,
          "none-quota",
          `all ${last.blocked.length} candidate(s) quota-blocked: ${last.blocked.map((b) => b.detail).join("; ")}`,
          null,
        );
      } else {
        this.logScheduler(workerId, last.decision, last.reason, null);
      }
      return { status: 200, body: { job: null } };
    }
    this.logScheduler(workerId, last.decision, last.reason, assignment.jobId);
    const job = this.store.jobs[assignment.jobId];
    this.logJob("job-assigned", job, { decision: last.decision });
    return { status: 200, body: { job: assignment } };
  }

  /** Record a terminal job's wall duration as a cost-model actual
   * for `job:<spec>` (assignedAt -> completedAt, real ms). The
   * model is the scheduler's estimate source for the next dispatch. */
  private recordJobActual(job: Job, now: number): void {
    if (typeof job.assignedAt === "number" && now >= job.assignedAt) {
      this.costModel.record({ site: `job:${job.spec}`, ms: now - job.assignedAt, runId: job.runId, trapId: job.trapId });
      this.costModel.saveToFile(this.costModelPath());
    }
  }

  private completeJob(body: any, ns: string = DEFAULT_NAMESPACE): { status: number; body: unknown } {
    const jobId = body?.jobId;
    const workerId = body?.workerId;
    if (typeof jobId !== "string" || typeof workerId !== "string") {
      return { status: 400, body: { error: "complete-job requires jobId and workerId" } };
    }
    const now = Date.now();
    const job = this.jobInNamespace(jobId, ns);
    if (!job) return { status: 404, body: { error: `no job ${jobId}` } };
    if (job.status === "cancelled") {
      return { status: 409, body: { error: `job ${jobId} was cancelled`, status: job.status } };
    }
    if (job.status !== "running" || job.workerId !== workerId) {
      this.logJob("job-complete-rejected", job, {
        reason: "not-assigned-to-this-worker",
        byWorker: workerId,
      });
      return {
        status: 409,
        body: {
          error: `job ${jobId} is ${job.status} (assigned to ${job.workerId ?? "nobody"}), not running for ${workerId} — late completion ignored`,
          status: job.status,
        },
      };
    }
    // Lease may have expired between assignment and completion; the
    // sweep runs on every request, so an expired lease would already
    // have re-queued the job and the status check above would have
    // rejected this. A completion inside the lease is on time.
    const files: FileEffect[] | undefined = Array.isArray(body?.files)
      ? (body.files as FileEffect[]).filter((f) => typeof f?.path === "string" && typeof f?.content === "string")
      : undefined;
    if (files) {
      let bytes = 0;
      for (const f of files) bytes += Buffer.byteLength(f.content, "utf8");
      if (bytes > MAX_FILE_EFFECT_BYTES) {
        return {
          status: 400,
          body: { error: `file effects ${bytes} bytes exceed the ${MAX_FILE_EFFECT_BYTES} byte cap — return fewer/smaller files` },
        };
      }
      job.files = files;
    }
    const worker = this.touchWorker(workerId, now);
    if (body && "error" in body && body.error !== undefined && body.error !== null) {
      const err = body.error as any;
      const record = {
        name: typeof err?.name === "string" ? err.name : "JobError",
        message: typeof err?.message === "string" ? err.message : String(err),
      };
      job.attempts += 1;
      if (job.attempts >= job.maxAttempts) {
        job.status = "failed";
        job.completedAt = now;
        job.error = record;
        job.workerId = workerId;
        job.leaseUntil = null;
        this.recordJobActual(job, now);
        this.saveStore();
        this.logJob("job-failed", job, { reason: "worker-error" });
        // A terminal job wakes the tick agent (BRA-65: a job
        // completing/failing is a wake event — the run it belonged
        // to may now be drivable to completion or failure).
        this.emitEvent("job-failed", {
          ...this.nsStamp(ns),
          jobId,
          runId: job.runId,
          trapId: job.trapId,
          detail: { error: record },
        });
        return { status: 200, body: { ok: true, status: "failed" as JobStatus } };
      }
      job.status = "queued";
      job.workerId = null;
      job.assignedAt = null;
      job.leaseUntil = null;
      job.error = record;
      job.requeues += 1;
      job.requeueReason = "worker-error";
      this.saveStore();
      this.logJob("job-error-requeue", job, { reason: "worker-error" });
      // The job is assignable again — wake parked get-job waiters.
      this.hub.notify();
      return { status: 200, body: { ok: true, status: "queued" as JobStatus } };
    }
    job.status = "completed";
    job.completedAt = now;
    job.leaseUntil = null;
    job.result = body?.result ?? null;
    this.recordJobActual(job, now);
    this.saveStore();
    // Affinity history: the completion is what makes this worker the
    // specialist for this spec until the TTL (warmth) expires.
    worker.lastSpec = job.spec;
    worker.lastCompletedAt = now;
    worker.completedBySpec[job.spec] = (worker.completedBySpec[job.spec] ?? 0) + 1;
    worker.completedAtBySpec[job.spec] = now;
    worker.totalCompleted += 1;
    this.saveStore();
    this.logJob("job-completed", job, { files: job.files?.length ?? 0 });
    // A completed job wakes the tick agent (BRA-65) and may free a
    // quota slot for a parked get-job waiter.
    this.emitEvent("job-completed", { ...this.nsStamp(ns), jobId, runId: job.runId, trapId: job.trapId });
    return { status: 200, body: { ok: true, status: "completed" as JobStatus } };
  }

  /** Heartbeat: extend the lease by leaseMs from now. The response
   * also carries a pending nudge (BRA-61) — the delivery channel to
   * a worker that is still talking. A nudge is delivered once: the
   * heartbeat that carries it clears nudgeMessage (nudgedAt /
   * nudgeCount stay as the record). A heartbeat is also proof of
   * life: it updates lastHeartbeatAt, so a heartbeating worker is
   * never "silent" — only long-running, which the nudge already
   * named. */
  private heartbeat(body: any, ns: string = DEFAULT_NAMESPACE): { status: number; body: unknown } {
    const jobId = body?.jobId;
    const workerId = body?.workerId;
    if (typeof jobId !== "string" || typeof workerId !== "string") {
      return { status: 400, body: { error: "heartbeat requires jobId and workerId" } };
    }
    const now = Date.now();
    const job = this.jobInNamespace(jobId, ns);
    if (!job) return { status: 404, body: { error: `no job ${jobId}` } };
    if (job.status === "cancelled") return { status: 200, body: { ok: true, cancelled: true } };
    if (job.status !== "running" || job.workerId !== workerId) {
      return {
        status: 409,
        body: { error: `job ${jobId} is ${job.status}, not running for ${workerId}`, status: job.status },
      };
    }
    job.leaseUntil = now + job.leaseMs;
    job.lastHeartbeatAt = now;
    this.touchWorker(workerId, now);
    // BRA-213: a closed worker finishes its in-flight job under
    // its existing lease (the lease is still extended here — the
    // job must hold until the worker completes it), but learns it
    // is closed so it exits after the completion instead of
    // calling get-job again.
    const closed = this.store.workers[workerId]?.closed === true;
    // Deliver a pending nudge exactly once, with this heartbeat.
    let nudge: { message: string; at: number } | null = null;
    if (job.nudgeMessage !== null && job.nudgedAt !== null) {
      nudge = { message: job.nudgeMessage, at: job.nudgedAt };
      job.nudgeMessage = null;
    }
    this.saveStore();
    return { status: 200, body: { ok: true, cancelled: false, closed, leaseUntil: job.leaseUntil, ...(nudge ? { nudge } : {}) } };
  }

  private cancelJob(body: any, ns: string = DEFAULT_NAMESPACE): { status: number; body: unknown } {
    const jobId = body?.jobId;
    if (typeof jobId !== "string") return { status: 400, body: { error: "cancel-job requires jobId" } };
    const now = Date.now();
    const job = this.jobInNamespace(jobId, ns);
    if (!job) return { status: 404, body: { error: `no job ${jobId}` } };
    if (job.status === "completed" || job.status === "failed" || job.status === "cancelled") {
      return { status: 200, body: { ok: true, status: job.status, note: "already terminal" } };
    }
    job.status = "cancelled";
    job.completedAt = now;
    job.leaseUntil = null;
    job.cancelReason = typeof body?.reason === "string" ? body.reason : "cancelled";
    this.saveStore();
    this.logJob("job-cancelled", job, { reason: job.cancelReason });
    // A cancelled job may free a quota slot for a parked waiter.
    this.hub.notify();
    return { status: 200, body: { ok: true, status: "cancelled" as JobStatus } };
  }

  private jobStatus(url: URL, ns: string = DEFAULT_NAMESPACE): { status: number; body: unknown } {
    const jobId = url.searchParams.get("jobId") ?? "";
    if (!this.jobInNamespace(jobId, ns)) {
      return { status: 404, body: { error: `no job ${jobId}` } };
    }
    this.sweepLeases();
    return { status: 200, body: this.store.jobs[jobId] };
  }

  // ------------------------------------------------------------ driver (BRA-116)
  /** One driver Host per request (see makeDriverHost in host.ts): a
   * fresh Host loads current disk state, exactly like the CLI's
   * `queue run` does. */
  private driverHost(ns: string = DEFAULT_NAMESPACE, token?: string): Promise<Host> {
    // The driver Host notifies in-process (BRA-116): its events
    // land in this server's own queue via emitEvent, instead of a
    // synchronous HTTP POST to itself that would block this
    // server's event loop for its whole 2s timeout per terminal
    // drive — and lose the event.
    // BRA-111: the driver also carries the server's workers-config
    // (see serverConfigFromArgs), so queue drives honor it.
    return makeDriverHost(this.config.stateDir, {
      // Slice 4: the driver Host operates in the request's
      // selected namespace, and its events are stamped with
      // it (the Host stamps its own namespace on notifyEvent;
      // the closure covers events the Host passes through).
      namespace: ns,
      namespaceToken: token,
      onEvent: (type, detail) =>
        this.emitEvent(type, { ...this.nsStamp(ns), ...detail }),
      workersConfigPath: this.config.workersConfigPath,
    });
  }

  /** Drive the queue in a CHILD process (`agentts queue run`),
   * mirroring cmdQueue "run" exactly: runQueue — which repairs
   * stranded entries under the driver lock — then the --task sync
   * for terminal runs. A live driver holding the lock is a 409.
   *
   * BRA-175: the drive used to run in a Host inside this process
   * (driverHost), and that deadlocked on any muse-adapter run:
   * driveToCompletion is fully synchronous, so the server's event
   * loop is blocked for the whole drive — and the muse adapter's
   * sync calls to this server (/health in ensureServer, /enqueue,
   * /job-status polling) are synchronous curl spawns against that
   * blocked loop, so they all time out (ensureServer throws after
   * 2s). A child driver leaves this process's loop free, so the
   * pool path works exactly as the CLI path does. The other
   * driverHost() call sites (deliver-result, queue list,
   * deliveries, escalate, deliver-gate) only read state or write
   * records — they never dispatch a job, so they stay in-process
   * and keep the BRA-116 in-process event delivery.
   *
   * The child's repair report comes back via --repair-report (a
   * JSON file the child writes after runQueue returns); the entries
   * are re-read from queue.json after the child exits, and the
   * --task sync runs here against a fresh driver Host (for journal
   * reads) — the child already syncs too, and syncRunToTask is
   * idempotent (it rewrites the same derived status). The CLI
   * exits 1 both for "a live driver holds the lock" and for "some
   * run failed", so the exit code alone cannot tell them apart: a
   * REFUSED: line on the child's stderr means the lock (409).
   * A missing repair file means the child died before runQueue
   * returned — the drive never completed (500). */
  private async driveQueue(ns: string = DEFAULT_NAMESPACE, token?: string): Promise<{ status: number; body: unknown }> {
    const reportPath = path.join(
      process.env.TMPDIR ?? os.tmpdir(),
      `agentts-driver-repair-${process.pid}-${crypto.randomUUID()}.json`,
    );
    const cliPath = path.join(path.dirname(new URL(import.meta.url).pathname), "cli.ts");
    const args = [cliPath, "queue", "run", "--state-dir", this.config.stateDir, "--repair-report", reportPath];
    // Slice 4: the child drives only the selected namespace.
    if (ns !== DEFAULT_NAMESPACE) args.push("--namespace", ns);
    // BRA-111 (trial runner, Nov 19): the driver child needs a direct
    // adapter to CARRY the workers-config — makeHost refuses a
    // workers-config on any other adapter, and without --adapter the
    // child defaults to mock on a scratch state dir, so the drive
    // died before runQueue ever ran ("--workers-config applies to
    // the direct adapter, not \"mock\""). The driver's own adapter is
    // only the carrier: per-entry adapters are still loaded fresh
    // from each queue entry, so mock/muse entries are unaffected.
    // (BRA-175's child-process drive regressed this path — the old
    // in-process driverHost() carried the config without re-parsing
    // CLI args, so no trial had exercised it since.)
    if (this.config.workersConfigPath) args.push("--workers-config", this.config.workersConfigPath, "--adapter", "direct");
    const proc = Bun.spawn([BUN, ...args], {
      stdout: "pipe",
      stderr: "pipe",
      // Namespace-auth: the presented token reaches the
      // drive child via env (never argv — argv is visible
      // in ps and in crash reports). The child's own trap
      // children never inherit it (childEnv strips it).
      env: {
        ...process.env,
        ...(token ? { AGENTTS_NAMESPACE_TOKEN: token } : {}),
      },
    });
    // Drain both pipes while the child runs: an unread pipe can
    // block the child once it fills (its per-entry lines are small,
    // but never trust that).
    const stdoutP = new Response(proc.stdout).text().catch(() => "");
    const stderrP = new Response(proc.stderr).text().catch(() => "");
    const exitCode = await proc.exited;
    const stderr = await stderrP;
    await stdoutP;
    if (stderr.includes("REFUSED:")) {
      try {
        fs.unlinkSync(reportPath);
      } catch {
        /* never written */
      }
      return { status: 409, body: { error: stderr.trim().slice(0, 500) } };
    }
    let repair: unknown = null;
    try {
      repair = JSON.parse(fs.readFileSync(reportPath, "utf8"));
    } catch {
      repair = null;
    }
    try {
      fs.unlinkSync(reportPath);
    } catch {
      /* never written */
    }
    if (repair === null || typeof repair !== "object" || !Array.isArray((repair as any).actions)) {
      return {
        status: 500,
        body: { error: `queue drive failed (child exit ${exitCode}): ${(stderr.trim() || "no repair report and no stderr").slice(0, 500)}` },
      };
    }
    // Re-read the queue from disk: the child drove it, this process
    // only reads the result. A fresh driver Host loads current disk
    // state (its construction dispatches nothing).
    const host = await this.driverHost(ns, token);
    // Slice 20 + 4: the server drives/reports the selected
    // namespace only — other projects' entries are neither
    // driven by the child queue run nor listed here.
    const q = host.visibleEntries();
    // --task sync, as cmdQueue "run" does it: a terminal run with a
    // taskId syncs to the task backend, or the task never learns the
    // run completed.
    for (const e of q) {
      if (e.taskId && (e.status === "done" || e.status === "failed")) {
        const backend = new LocalTaskBackend(host.stateDir);
        await backend.setTaskRun(e.taskId, e.runId);
        await syncRunToTask(backend, e.taskId, e.runId, host.journal(e.runId));
      }
    }
    return {
      status: 200,
      body: {
        entries: q,
        repair,
        failed: q.some((e) => e.status === "failed"),
      },
    };
  }

  /** A run exists in this state dir when it has a queue entry, a
   * registry entry, or a journal. Shared by deliverResult and
   * ingestEvent (BRA-133) — one check and one 404 text, so the two
   * sites cannot drift. A journal alone counts: a run whose queue
   * entry is gone (delivered, repaired) still has its journal on
   * disk, so only a run this state dir has never seen fails. */
  private runExists(host: Host, runId: string): boolean {
    // Slice 20: a run in another namespace does not exist
    // for this server — same 404 as a never-seen runId.
    try {
      host.assertRunInNamespace(runId);
    } catch {
      return false;
    }
    return (
      host.visibleEntries().some((e) => e.runId === runId) ||
      host.registryHas(runId) ||
      host.journal(runId).length > 0
    );
  }

  /** Deliver one run's result, mirroring `agentts deliver-result`:
   * the outbox record for a terminal run. Unknown runId is a 404;
   * a run that is not terminal yet is a 400 (there is nothing to
   * deliver) — both loud, never a silent empty record. `deliveredBy`
   * is optional (default "tick-agent", as the CLI); the test
   * standin passes its own name so the record names the driver. */
  private async deliverResult(body: any, ns: string = DEFAULT_NAMESPACE, token?: string): Promise<{ status: number; body: unknown }> {
    const runId = body?.runId;
    if (typeof runId !== "string" || !runId) {
      return { status: 400, body: { error: "deliver-result requires a runId" } };
    }
    const host = await this.driverHost(ns, token);
    if (!this.runExists(host, runId)) return { status: 404, body: { error: `no run ${runId} in ${host.stateDir}` } };
    try {
      const record = host.recordDelivery(
        runId,
        typeof body?.deliveredBy === "string" ? body.deliveredBy : "tick-agent",
      );
      return { status: 200, body: record };
    } catch (e) {
      return { status: 400, body: { error: e instanceof Error ? e.message : String(e) } };
    }
  }

  /** Queue list / deliveries, mirroring `agentts queue list` and
   * `agentts deliveries --json`: the current queue entries and the
   * outbox records, as JSON. */
  private async queueList(ns: string = DEFAULT_NAMESPACE, token?: string): Promise<{ status: number; body: unknown }> {
    const host = await this.driverHost(ns, token);
    return { status: 200, body: { entries: host.visibleEntries(), ...this.nsStamp(ns) } };
  }
  private async deliveries(ns: string = DEFAULT_NAMESPACE, token?: string): Promise<{ status: number; body: unknown }> {
    const host = await this.driverHost(ns, token);
    return { status: 200, body: { deliveries: host.listDeliveries(), ...this.nsStamp(ns) } };
  }

  /** Escalate, mirroring `agentts escalate '<json>'`: kind + a
   * non-empty reason are required (400 otherwise); the record lands
   * in <stateDir>/escalations/ and the watchdog surfaces it. */
  private async escalate(body: any, ns: string = DEFAULT_NAMESPACE, token?: string): Promise<{ status: number; body: unknown }> {
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return { status: 400, body: { error: `escalate: expected a JSON object {"kind","runId"?,"reason","detail"?}` } };
    }
    const rec = body as { kind?: unknown; runId?: unknown; reason?: unknown; detail?: unknown };
    if (typeof rec.kind !== "string" || typeof rec.reason !== "string" || !rec.reason) {
      return { status: 400, body: { error: "escalate: requires a kind and a non-empty reason" } };
    }
    const host = await this.driverHost(ns, token);
    try {
      const p = host.writeEscalation({
        kind: rec.kind as "gate-held" | "stuck-running" | "other",
        ...(typeof rec.runId === "string" ? { runId: rec.runId } : {}),
        reason: rec.reason,
        ...(rec.detail !== undefined ? { detail: rec.detail } : {}),
      });
      return { status: 200, body: { path: p } };
    } catch (e) {
      return { status: 400, body: { error: e instanceof Error ? e.message : String(e) } };
    }
  }

  /** Deliver a gate answer, mirroring `agentts deliver-gate`: the
   * answer is queued for the run's next gate trap and a held entry
   * is re-queued, so the next drive resumes it. No suspended run
   * is a 404 (the CLI's "no suspended run" refusal); no gate
   * pending is a 400. The answer is any JSON value — including null
   * — so presence is checked by key, not by truthiness. */
  private async deliverGate(body: any, ns: string = DEFAULT_NAMESPACE, token?: string): Promise<{ status: number; body: unknown }> {
    const runId = body?.runId;
    if (typeof runId !== "string" || !runId || !body || !("answer" in body)) {
      return { status: 400, body: { error: "deliver-gate requires a runId and an answer" } };
    }
    const host = await this.driverHost(ns, token);
    if (!host.registryHas(runId)) {
      return { status: 404, body: { error: `no suspended run ${runId} in ${host.stateDir}` } };
    }
    try {
      host.deliverGate(runId, body.answer);
      return { status: 200, body: { ok: true, runId } };
    } catch (e) {
      return { status: 400, body: { error: e instanceof Error ? e.message : String(e) } };
    }
  }


  /** Deliver an external webhook event (next-slices slice 2),
   * mirroring `agentts webhook deliver`: the raw body is the
   * payload (signature verification needs the exact bytes),
   * X-AgentTS-Event-Id / X-AgentTS-Signature carry the id +
   * HMAC. Same Host.deliverWebhook as the CLI — validation,
   * dedup, and refusal semantics cannot drift. 201 started,
   * 200 duplicate (redelivery is normal), 400 refused named.
   * Delivers into the request's selected namespace
   * (slice 4; header/query only — the payload's own fields
   * are data, never a selection). Webhooks are registered
   * per namespace, so another project's webhook name
   * answers exactly like an unknown one. */
  private async deliverWebhook(
    name: string,
    raw: string,
    headers: Headers,
    ns: string,
    token?: string,
  ): Promise<{ status: number; body: unknown }> {
    if (!name || name.includes("/")) {
      return { status: 400, body: { error: `webhook refused: POST /webhook/<name> needs one webhook name — nothing started` } };
    }
    const host = await this.driverHost(ns, token);
    try {
      const result = host.deliverWebhook(name, raw, {
        eventId: headers.get("x-agentts-event-id") ?? undefined,
        signature: headers.get("x-agentts-signature") ?? undefined,
      });
      return { status: result.duplicate ? 200 : 201, body: result };
    } catch (e) {
      return { status: 400, body: { error: e instanceof Error ? e.message : String(e) } };
    }
  }

  // ------------------------------------------------------------ tick (BRA-65)
  /**
   * The tick agent's blocking long-poll. Holds until a system event
   * arrives or timeoutMs fires (default 60s, max 120s). Events
   * already queued return at once; otherwise the call parks in the
   * wait hub (the SAME primitive get-job uses — one mechanism, not
   * two). At most one tick call may be pending: a second concurrent
   * call is a 409, because two tick agents driving one queue is a
   * real problem (G13) and the 409 says so loudly. Every tick call
   * — and every tick-beat — refreshes the liveness file the
   * watchdog reads; a tick agent that stops calling is presumed
   * dead once the file goes stale.
   */
  private async tick(url: URL, ns: string = DEFAULT_NAMESPACE, signal?: AbortSignal): Promise<{ status: number; body: unknown }> {
    const timeoutMs = WorkerServer.clampLongPoll(url.searchParams.get("timeoutMs"), DEFAULT_TICK_TIMEOUT_MS);
    if (this.tickPending.has(ns)) {
      return {
        status: 409,
        body: {
          error:
            "a tick call is already pending (another tick agent may be running) — wait a few seconds and retry; if this persists, escalate: two tick agents must not drive one queue",
        },
      };
    }
    this.recordTick(0);
    this.tickPending.add(ns);
    try {
      // The request signal aborts when the tick client disconnects:
      // the waiter is unregistered (BRA-81) and the slot is freed
      // by the finally, so a dead tick agent holds it for no longer
      // than the time its client was actually connected.
      const events = await this.hub.waitFor(() => this.drainEvents(ns), timeoutMs, signal);
      const delivered = events ?? [];
      this.recordTick(delivered.length);
      return {
        status: 200,
        body: { events: delivered, timedOut: events === null, at: new Date().toISOString() },
      };
    } finally {
      this.tickPending.delete(ns);
    }
  }

  /** Liveness heartbeat for a tick agent acting between ticks (a
   * long queue drive is not a tick call, so the agent beats while
   * it acts — otherwise the watchdog would presume it dead
   * mid-drive). Refreshes the same liveness file tick() writes. */
  private tickBeat(): { status: number; body: unknown } {
    this.recordTick(0);
    let lastTickAt: string | null = null;
    try {
      lastTickAt = (JSON.parse(fs.readFileSync(this.tickStatePath(), "utf8")) as any).lastTickAt ?? null;
    } catch {
      lastTickAt = null;
    }
    return { status: 200, body: { ok: true, lastTickAt } };
  }

  /** Ingest one system event from a host process (run-submitted,
   * workflow-completed/failed, gate-held/answered, timer-fired).
   * The body is a SystemEvent minus `at` (stamped here). Unknown
   * event types are a 400 — a typo'd event must not silently
   * vanish. An event naming a run this state dir has never seen is
   * a 404 (BRA-133) — a host posting to the wrong server URL — and
   * is rejected before emitting, so it cannot wake the tick loop
   * and trigger drives for runs that are not here. Same check and
   * same 404 text as deliver-result. The poster is fire-and-forget
   * (host.notifyEvent swallows failures), so a 404 cannot break the
   * posting host's run; it is the diagnosable signal. Events with
   * no runId pass through as before. Best-effort by design: the
   * caller swallows failures, and the tick agent's timeout +
   * catch-up sweep bound the damage of a dropped event. */
  private async ingestEvent(body: any, ns: string = DEFAULT_NAMESPACE, token?: string): Promise<{ status: number; body: unknown }> {
    const type = body?.type;
    if (typeof type !== "string" || !(SYSTEM_EVENT_TYPES as string[]).includes(type)) {
      return { status: 400, body: { error: `unknown event type ${JSON.stringify(type)} (expected one of ${SYSTEM_EVENT_TYPES.join(", ")})` } };
    }
    const runId = body?.runId;
    if (typeof runId === "string" && runId) {
      const host = await this.driverHost(ns, token);
      if (!this.runExists(host, runId)) {
        return { status: 404, body: { error: `no run ${runId} in ${host.stateDir}` } };
      }
    }
    this.emitEvent(type as SystemEventType, {
      ...this.nsStamp(ns),
      ...(typeof body?.runId === "string" ? { runId: body.runId } : {}),
      ...(typeof body?.jobId === "string" ? { jobId: body.jobId } : {}),
      ...(typeof body?.trapId === "string" ? { trapId: body.trapId } : {}),
      ...(body?.detail !== undefined ? { detail: body.detail } : {}),
    });
    return {
      status: 200,
      body: { ok: true, pending: this.events.filter((e) => namespaceOf(e) === ns).length },
    };
  }

  private readJson(req: Request): Promise<any> {
    return req
      .json()
      .catch(() => null)
      .then((v) => v);
  }

  /** Start listening. Returns the bound port. */
  start(): number {
    // BRA-116: this process IS the worker server at this URL. Name
    // it, so driver Hosts constructed inside this process (the
    // driver endpoints) post their notifyEvent calls to THIS server
    // — not the default port — and the muse adapter health-checks
    // this server instead of auto-starting a second one on the
    // default port. A test that starts a server on a throwaway port
    // gets the same behavior for its own Hosts.
    process.env.AGENTTS_WORKER_SERVER = `http://127.0.0.1:${this.config.port}`;
    const handler = async (req: Request): Promise<Response> => {
      const url = new URL(req.url);
      const json = (body: unknown, status = 200): Response =>
        new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
      try {
        if (req.method === "GET" && url.pathname === "/health") {
          const ns = this.namespaceFor(req, url);
          const live = this.liveCounts(ns);
          return json({
            ok: true,
            ...this.nsStamp(ns),
            service: "agentts-worker-queue",
            port: this.config.port,
            jobs: Object.values(this.store.jobs).filter((j) => namespaceOf(j) === ns).length,
            workers: Object.values(this.store.workers).filter((w) => namespaceOf(w) === ns).length,
            leaseMs: this.config.leaseMs,
            maxAttempts: this.config.maxAttempts,
            affinityHoldMs: this.config.affinityHoldMs,
            affinityTtlMs: this.config.affinityTtlMs,
            stateDir: this.config.stateDir,
            jobspecDir: this.config.jobspecDir,
            scheduler: "dispatch-v1",
            serialSpecs: [...this.scheduler.serialSpecs],
            deadOwnerSilenceMs: DEFAULT_DEAD_OWNER_SILENCE_MS,
            tickPending: this.tickPending.has(ns),
            pendingEvents: this.events.filter((e) => namespaceOf(e) === ns).length,
            droppedEvents: this.droppedEvents,
            waiters: this.hub.waiterCount(),
            quotas: {
              maxPoolSize: this.config.maxPoolSize,
              maxCpuSlots: this.config.maxCpuSlots,
              maxDecisionsPerSec: this.config.maxDecisionsPerSec,
              maxTokensPerHour: this.config.maxTokensPerHour,
              running: live.running,
              cpuRunning: live.cpuRunning,
              tokensUsedThisHour: this.quotaFor(ns).tokensUsedThisHour(Date.now()),
              decisionsLastSecond: this.quotaFor(ns).decisionsLastSecond(Date.now()),
            },
            costModelSites: this.costModel.sitesKnown().length,
          });
        }
        if (req.method === "GET" && url.pathname === "/cost-model") {
          // Selection validated; estimates stay global
          // (spec names + timings only — stated limit).
          this.namespaceFor(req, url);
          return json({ estimates: this.costModel.allEstimates() });
        }
        if (req.method === "POST" && url.pathname === "/enqueue") {
          const body = await this.readJson(req);
          if (body === null) return json({ error: "enqueue body must be JSON" }, 400);
          const r = this.enqueue(body, this.namespaceFor(req, url, body));
          return json(r.body, r.status);
        }
        if (req.method === "GET" && url.pathname === "/owners") {
          const r = this.listOwners(this.namespaceFor(req, url));
          return json(r.body, r.status);
        }
        if (req.method === "POST" && url.pathname === "/reassign-run") {
          const body = await this.readJson(req);
          if (body === null) return json({ error: "reassign-run body must be JSON" }, 400);
          const r = await this.reassignRun(body, this.namespaceFor(req, url, body), this.tokenFor(req));
          return json(r.body, r.status);
        }
        if (req.method === "POST" && url.pathname === "/register-worker") {
          const body = await this.readJson(req);
          if (body === null) return json({ error: "register-worker body must be JSON" }, 400);
          const r = this.registerWorker(body, this.namespaceFor(req, url, body));
          return json(r.body, r.status);
        }
        if (req.method === "GET" && url.pathname === "/workers") {
          const r = this.listWorkers(url.searchParams.get("owner"), this.namespaceFor(req, url));
          return json(r.body, r.status);
        }
        if (req.method === "POST" && url.pathname === "/close-worker") {
          const body = await this.readJson(req);
          if (body === null) return json({ error: "close-worker body must be JSON" }, 400);
          const r = this.closeWorker(body, this.namespaceFor(req, url, body));
          return json(r.body, r.status);
        }
        if (req.method === "GET" && url.pathname === "/names") {
          const r = this.listNames(this.namespaceFor(req, url));
          return json(r.body, r.status);
        }
        if (req.method === "GET" && url.pathname.startsWith("/names/")) {
          const name = decodeURIComponent(url.pathname.slice("/names/".length));
          const r = this.getName(name, this.namespaceFor(req, url));
          return json(r.body, r.status);
        }
        if (req.method === "POST" && url.pathname === "/close-name") {
          const body = await this.readJson(req);
          if (body === null) return json({ error: "close-name body must be JSON" }, 400);
          const r = this.closeName(body, this.namespaceFor(req, url, body));
          return json(r.body, r.status);
        }
        if (req.method === "GET" && url.pathname === "/get-job") {
          const r = await this.getJob(url, this.namespaceFor(req, url), req.signal);
          return json(r.body, r.status);
        }
        if (req.method === "GET" && url.pathname === "/tick") {
          const r = await this.tick(url, this.namespaceFor(req, url), req.signal);
          return json(r.body, r.status);
        }
        if (req.method === "POST" && url.pathname === "/tick-beat") {
          this.namespaceFor(req, url);
          const r = this.tickBeat();
          return json(r.body, r.status);
        }
        if (req.method === "POST" && url.pathname === "/queue/run") {
          const body = await this.readJson(req);
          const r = await this.driveQueue(this.namespaceFor(req, url, body), this.tokenFor(req));
          return json(r.body, r.status);
        }
        if (req.method === "POST" && url.pathname === "/deliver-result") {
          const body = await this.readJson(req);
          if (body === null) return json({ error: "deliver-result body must be JSON" }, 400);
          const r = await this.deliverResult(body, this.namespaceFor(req, url, body), this.tokenFor(req));
          return json(r.body, r.status);
        }
        if (req.method === "GET" && url.pathname === "/queue/list") {
          const r = await this.queueList(this.namespaceFor(req, url), this.tokenFor(req));
          return json(r.body, r.status);
        }
        if (req.method === "GET" && url.pathname === "/deliveries") {
          const r = await this.deliveries(this.namespaceFor(req, url), this.tokenFor(req));
          return json(r.body, r.status);
        }
        if (req.method === "POST" && url.pathname === "/escalate") {
          const body = await this.readJson(req);
          if (body === null) return json({ error: "escalate body must be JSON" }, 400);
          const r = await this.escalate(body, this.namespaceFor(req, url, body), this.tokenFor(req));
          return json(r.body, r.status);
        }
        if (req.method === "POST" && url.pathname === "/deliver-gate") {
          const body = await this.readJson(req);
          if (body === null) return json({ error: "deliver-gate body must be JSON" }, 400);
          const r = await this.deliverGate(body, this.namespaceFor(req, url, body), this.tokenFor(req));
          return json(r.body, r.status);
        }
        if (req.method === "POST" && url.pathname.startsWith("/webhook/")) {
          const name = decodeURIComponent(url.pathname.slice("/webhook/".length));
          const raw = await req.text();
          const r = await this.deliverWebhook(name, raw, req.headers, this.namespaceFor(req, url), this.tokenFor(req));
          return json(r.body, r.status);
        }
        if (req.method === "POST" && url.pathname === "/event") {
          const body = await this.readJson(req);
          if (body === null) return json({ error: "event body must be JSON" }, 400);
          const r = await this.ingestEvent(body, this.namespaceFor(req, url, body), this.tokenFor(req));
          return json(r.body, r.status);
        }
        if (req.method === "POST" && url.pathname === "/complete-job") {
          const body = await this.readJson(req);
          if (body === null) return json({ error: "complete-job body must be JSON" }, 400);
          const r = this.completeJob(body, this.namespaceFor(req, url, body));
          return json(r.body, r.status);
        }
        if (req.method === "POST" && url.pathname === "/heartbeat") {
          const body = await this.readJson(req);
          if (body === null) return json({ error: "heartbeat body must be JSON" }, 400);
          const r = this.heartbeat(body, this.namespaceFor(req, url, body));
          return json(r.body, r.status);
        }
        if (req.method === "GET" && url.pathname === "/job-status") {
          const r = this.jobStatus(url, this.namespaceFor(req, url));
          return json(r.body, r.status);
        }
        if (req.method === "GET" && url.pathname === "/jobs") {
          const ns = this.namespaceFor(req, url);
          this.sweepLeases();
          return json({
            jobs: Object.values(this.store.jobs).filter((j) => namespaceOf(j) === ns),
            ...this.nsStamp(ns),
          });
        }
        if (req.method === "POST" && url.pathname === "/cancel-job") {
          const body = await this.readJson(req);
          if (body === null) return json({ error: "cancel-job body must be JSON" }, 400);
          const r = this.cancelJob(body, this.namespaceFor(req, url, body));
          return json(r.body, r.status);
        }
        if (req.method === "GET" && url.pathname === "/jobspec") {
          this.namespaceFor(req, url);
          const spec = url.searchParams.get("spec") ?? "";
          // BRA-89: a ?hash= names the enqueue-time prose — serve
          // the content-addressed snapshot when one exists, so a
          // pool worker re-reading its spec gets the prose as
          // enqueued even when the live file has since changed.
          // No snapshot (a job enqueued before BRA-89, or a hash
          // that was never enqueued): fall back to the live file,
          // whose hash the response carries — the worker's cache
          // check then re-fetches on the next job, never trusting
          // mismatched prose as the pinned one.
          const hash = url.searchParams.get("hash") ?? "";
          if (/^[0-9a-f]{64}$/.test(hash)) {
            const snap = this.jobspecSnapshotPath(hash);
            if (fs.existsSync(snap)) {
              return json({ spec, hash, text: fs.readFileSync(snap, "utf8") });
            }
          }
          const p = this.specFile(spec);
          if (!p) return json({ error: `no jobspec file for "${spec}"` }, 404);
          return json({ spec, hash: shaFile(p), text: fs.readFileSync(p, "utf8") });
        }
        if (req.method === "GET" && url.pathname === "/notes") {
          const ns = this.namespaceFor(req, url);
          const spec = url.searchParams.get("spec") ?? "";
          const p = path.join(this.dir, "notes", ...(ns === DEFAULT_NAMESPACE ? [] : [ns]), `${spec}.md`);
          return json({ spec, notes: fs.existsSync(p) ? fs.readFileSync(p, "utf8") : "" });
        }
        if (req.method === "POST" && url.pathname === "/note") {
          const body = await this.readJson(req);
          if (body === null || typeof body?.spec !== "string" || typeof body?.text !== "string") {
            return json({ error: "note requires spec and text" }, 400);
          }
          const ns = this.namespaceFor(req, url, body);
          const notesDir = path.join(this.dir, "notes", ...(ns === DEFAULT_NAMESPACE ? [] : [ns]));
          fs.mkdirSync(notesDir, { recursive: true });
          const p = path.join(notesDir, `${body.spec}.md`);
          const line = `- ${new Date().toISOString()} [${typeof body?.workerId === "string" ? body.workerId : "unknown"}] ${body.text}\n`;
          fs.appendFileSync(p, line);
          return json({ ok: true });
        }
        if (req.method === "POST" && url.pathname === "/gate-notify") {
          const body = await this.readJson(req);
          if (body === null) return json({ error: "gate-notify body must be JSON" }, 400);
          const ns = this.namespaceFor(req, url, body);
          const refusal = this.runNamespaceRefusal(
            typeof body?.runId === "string" ? body.runId : "",
            ns,
          );
          if (refusal) return json(refusal.body, refusal.status);
          this.store.gates.push({
            runId: typeof body?.runId === "string" ? body.runId : "",
            ...this.nsStamp(ns),
            trapId: typeof body?.trapId === "string" ? body.trapId : "",
            question: typeof body?.question === "string" ? body.question : "",
            notifiedAt: Date.now(),
          });
          this.saveStore();
          return json({ ok: true });
        }
        if (req.method === "GET" && url.pathname === "/gates") {
          const ns = this.namespaceFor(req, url);
          return json({ gates: this.store.gates.filter((g) => namespaceOf(g) === ns) });
        }
        return json({ error: `unknown route ${req.method} ${url.pathname}` }, 404);
      } catch (e) {
        // A refused namespace selection is the caller's
        // error, named — never a 500. Authentication
        // refusals are 401 (namespace-auth slice), checked
        // first: NamespaceAuthRefusal is a NamespaceRefusal.
        if (e instanceof NamespaceAuthRefusal) return json({ error: e.message }, 401);
        if (e instanceof NamespaceRefusal) return json({ error: e.message }, 400);
        return json({ error: e instanceof Error ? e.message : String(e) }, 500);
      }
    };
    // idleTimeout must cover the longest long-poll (MAX_LONG_POLL_MS
    // = 120s): Bun.serve() defaults to 10s and RESETS any request
    // that takes longer (the client sees ECONNRESET). 180s gives the
    // 120s max poll 60s of margin. Without this, get-job and tick
    // long-polls die at 10s.
    this.server = Bun.serve({
      port: this.config.port,
      hostname: "127.0.0.1",
      idleTimeout: Math.ceil(MAX_LONG_POLL_MS / 1000) + 60,
      fetch: handler,
    });
    // The sweep re-queues expired leases AND re-notifies every
    // second even when nothing expired: a parked get-job waiter's
    // selection is time-based (affinity-hold expiry, quota windows),
    // so it must re-check on the clock, not only on state changes.
    this.sweepTimer = setInterval(() => {
      this.sweepLeases();
      this.hub.notify();
    }, 1000);
    console.log(
      `agentts worker queue listening on http://127.0.0.1:${this.config.port} (state ${this.dir}, lease ${this.config.leaseMs}ms, maxAttempts ${this.config.maxAttempts}, affinityHold ${this.config.affinityHoldMs}ms)`,
    );
    this.writePidFile();
    return this.config.port;
  }

  stop(): void {
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    if (this.server) this.server.stop();
    this.removePidFile();
  }

  /** The fleet-server PID registry (defect 11): the path of this
   * server's PID file — <stateDir>/server.pid, next to the store,
   * not inside it. One file per server (each server has its own
   * state dir), so there is no shared-file race. */
  private pidFilePath(): string {
    return path.join(this.config.stateDir, "server.pid");
  }

  /** Write this server's PID (+ port + stateDir + startedAt) to the
   * PID file, so the fleet's own kill tooling can find a fleet
   * server's exact PID instead of matching it by pattern. Best
   * effort: a failure to write (a read-only state dir, a missing
   * dir) is logged, never thrown — the server still serves. The
   * file is written only after Bun.serve succeeds, so it exists
   * only for a listening server. */
  private writePidFile(): void {
    try {
      fs.mkdirSync(this.config.stateDir, { recursive: true });
      const record = {
        pid: process.pid,
        port: this.config.port,
        stateDir: this.config.stateDir,
        entry: "agentts-worker.ts",
        startedAt: new Date().toISOString(),
      };
      fs.writeFileSync(this.pidFilePath(), JSON.stringify(record, null, 2) + "\n", "utf8");
    } catch (e) {
      console.log(`agentts worker queue: could not write PID file ${this.pidFilePath()}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** Remove this server's PID file on stop — only when it still
   * names our PID, so a restarted server's file is never removed
   * by the old instance's stop. Best effort, never throws. */
  private removePidFile(): void {
    try {
      const pid = readFleetServerPid(this.config.stateDir);
      if (pid === process.pid) fs.rmSync(this.pidFilePath(), { force: true });
    } catch {
      /* best effort — a stale PID file is harmless (the reader
         validates the PID is alive before trusting it) */
    }
  }
}

/** Read a fleet server's PID from its <stateDir>/server.pid file
 * (defect 11). Returns the PID, or null when the file is missing,
 * unparsable, or does not name a live process. Kill tooling must
 * consult this registry and kill by the exact PID it returns —
 * never by a broad `pgrep -f` pattern (a pattern can match a fleet
 * server, which is the Nov 23 defect). A stale file (the server
 * died without removing it) reads as null, because the PID is not
 * alive — so a stale file never causes a wrong PID to be killed.
 * Pure except for the process-liveness check (process.kill(pid, 0)). */
export function readFleetServerPid(stateDir: string): number | null {
  try {
    const raw = fs.readFileSync(path.join(stateDir, "server.pid"), "utf8");
    const record = JSON.parse(raw) as { pid?: unknown; port?: unknown; entry?: unknown };
    if (typeof record.pid !== "number" || !Number.isInteger(record.pid) || record.pid <= 0) return null;
    if (record.entry !== undefined && record.entry !== "agentts-worker.ts" && record.entry !== "worker-server.ts") return null;
    try {
      process.kill(record.pid, 0);
    } catch {
      return null;
    }
    return record.pid;
  } catch {
    return null;
  }
}

// CLI entry: `bun src/agentts-worker.ts --state-dir <dir> [--port N] ...`
if (import.meta.main) {
  const config = serverConfigFromArgs(process.argv.slice(2));
  const server = new WorkerServer(config);
  server.start();
  console.log(`worker queue state dir: ${server.dir}`);
  console.log(`jobspec dir: ${config.jobspecDir}`);
  if (config.workersConfigPath) console.log(`workers config: ${config.workersConfigPath}`);
}
