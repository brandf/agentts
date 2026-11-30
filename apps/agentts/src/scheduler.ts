// scheduler — the dispatch seam (BRA-48 v0, BRA-49 v1, BRA-160 owner routing).
//
// The scheduler is a module with a simple implementation behind a
// small interface. v0 was the pool + get-job/complete-job + affinity
// preference. v1 (BRA-49, DispatchScheduler) keeps the interface and
// adds the rest of layer-2 dispatch behind it: priority ordering,
// a cost model (estimated duration per call site, recorded actuals),
// and quotas (enforced by the server around selection — the
// scheduler stays pure; see quotas.ts and worker-server.ts).
// Affinity stays as one input to selection, not the whole story:
// priority dominates it, cost orders inside a priority tier, and
// quotas can hold any job back regardless of all three.
//
// BRA-160 (dynamic scheduler — the OS thread scheduler) extends v1
// with owner-routed dispatch, run queues + work-stealing, and the
// serial-commit lock. Settled design (BRA-160 comments dcd30051,
// 9801fe71, 2611dee1; Director's brief bra160-213-brief.md):
//
// - Shared queue with an owner tag, not per-owner queues. Jobs carry
//   `targetSession` (BRA-211, recorded at /enqueue); the scheduler
//   ENFORCES it here. Decide traps are owner-only: only the owning
//   lead's workers answer a decide for its run. Job/exec traps are
//   owner-preferred: the owner claims them first; if the owner is
//   idle, other loopers may claim them — a slow owner never stalls
//   the pipeline.
// - Priority still dominates owner preference: an Urgent job for a
//   cold worker beats a Medium job for the warm owner. The owner
//   partition happens INSIDE the best effective-priority tier, never
//   above it. Inside the tier: the worker's own queue first, then
//   untargeted jobs (the common pool), then a steal from the deepest
//   other-owner queue. Stealing is the last resort, exactly the OS
//   semantic (a thread steals only when its local queue is empty).
// - Run queues are a SELECTION VIEW over the single shared queue
//   (partition by targetSession), not a second store.
// - Serial commit is a lock: jobs whose spec is in `serialSpecs`
//   (default ["merge"]) are takeable only while no job of that spec
//   is running. Recorded honestly: no pool job carries spec "merge"
//   today (merge steps run as exec traps and the merge workflow
//   serializes itself — one writer, serial merge); the mutex is the
//   scheduler's part of the lock, ready for the spec when it exists,
//   and proven by fixture. The priority ordering among serial-spec
//   jobs is the global effective-priority ordering (nothing extra).
// - Dead-owner trigger — SETTLED BY THE DIRECTOR (not open to
//   re-settle): primary = lease expiry on the owner's claimed jobs
//   (engine-observable, fast, no new machinery); secondary = the
//   Director's supervision check (a lead-loop step, not engine — the
//   Director reassigns; the engine exposes the liveness signal via
//   GET /owners and the pure `detectDeadOwners` below). A missed
//   daily report is a LAGGING signal, never the trigger. The engine
//   never reassigns by itself.
// - Reassignment retagging and the dedup flag (comment 2611dee1):
//   the host re-derives the owner tag on every dispatch but server
//   dedup keeps the FIRST tag. Settled mechanism: reassignment
//   explicitly rewrites the deduped jobs' tags in place — the dedup
//   is a trapId lookup over the jobs map, so rewriting the job's
//   `targetSession` IS rewriting the deduped job's tag; a later
//   re-dispatch adopts the job with the NEW tag even when the
//   re-dispatching host still carries the old one. The rewrite lives
//   in the server's reassign operation (worker-server.ts), not here;
//   the proof is §D case R in tests/test-bra160.ts.
// - Time-slice / preemption IS the lease (lease + maxAttempts 3 +
//   tick escalation for stuck-running, in worker-server.ts). 160
//   does NOT rebuild it; the schedulable unit stays a trap/step.
// - I/O wait IS gate suspension: a gated workflow parks (rc 2/3)
//   and the driver moves on — the parked run holds no pool worker,
//   and the shared pool keeps serving other runs. 160 does NOT
//   rebuild the gate system; the behavior is proven by §D case G.
// - Quotas stay in quotas.ts, enforced by the server around
//   selection (unchanged). Per-lead weighting is a selection
//   concern (the owner partition + work-stealing above), not a
//   quota-tracker change — quotas.ts is untouched by this issue.
// - AffinityScheduler (v0) is UNCHANGED by this issue (its test
//   asserts so). All owner logic lives in DispatchScheduler.
// - Owner-session seam for BRA-213 (long-lived workers): the server
//   knows a worker's owner session from the worker record
//   (WorkerInfo.ownerSession, set when the worker presents it at
//   get-job — last presentation wins; a worker id is a handle, the
//   owner is whoever currently presents it). F implements the
//   presentation side (the runner passes the owner); E defines the
//   mapping here and in worker-server.ts's touchWorker. A worker
//   with no owner session (null) is a legacy worker: it takes
//   untargeted jobs and steals, but never an owner-tagged decide.
//
// The scheduler runs at DEQUEUE time (pull model): a worker asks for
// work, and the scheduler picks the best queued job FOR that worker.
// That is where affinity lives — the specialist's session context IS
// its cache (repo layout, what works, pitfalls, reviewer prefs), so
// giving the same worker the same job spec across work items pays
// off. Warmth decays: after a context reset the worker is cold
// again, so affinity only counts while the worker completed that spec
// recently (affinityTtlMs).
//
// Preference rule (exact, recorded — BRA-48 decision):
//   1. A job RESERVED for this worker: the job's spec is the spec
//      this worker most recently completed (within the TTL) AND the
//      job is still inside the affinity hold window after enqueue.
//      Oldest such job first. (Decision: "affinity-reserved".)
//   2. An AFFINITY MATCH among jobs any worker may take: the job's
//      spec equals this worker's most recently completed spec
//      (within the TTL). Oldest first. ("affinity-match".)
//   3. FALLBACK: the oldest takeable job, whatever its spec. This is
//      the load-balancing fallback: when the queue backs up or the
//      job is urgent, any worker takes any job rather than idling.
//      ("fallback-oldest".)
//   A job inside its hold window whose affinity worker is a DIFFERENT
//   worker is not takeable by this worker at all ("held-for-other").
//   The hold is bounded (affinityHoldMs, default 2s): after it
//   expires the job is takeable by anyone, so an offline specialist
//   delays the fallback by at most the hold window, never blocks it.
//
// The scheduler is pure (no I/O): the server owns the store and the
// log. Decisions are returned as data so the server can journal
// them; the journal is the evidence affinity actually happened.

import { DEFAULT_AFFINITY_HOLD_MS, DEFAULT_AFFINITY_TTL_MS } from "./worker-protocol";

export interface QueuedJobView {
  jobId: string;
  spec: string;
  enqueuedAt: number;
  /** Run/task priority, Linear scale: 1 urgent, 2 high, 3 medium,
   * 4 low. Absent = medium (3). Priority dominates affinity: a
   * higher-priority job for a cold worker beats a lower-priority
   * warm job. */
  priority?: number;
  /** Estimated wall duration (ms) from the cost model, or null when
   * the call site has no recorded actuals. Shortest-job-first
   * orders inside one priority tier; unknown costs sort as the
   * average of the known estimates in the queue, never as zero. */
  estDurationMs?: number | null;
  /** CPU-heavy job: counts against the CPU-slot quota at dispatch. */
  cpuHeavy?: boolean;
  /** Decision-model work: counts against the decision-rate quota. */
  isDecision?: boolean;
  /** Tokens this job is expected to consume (debited at dispatch). */
  tokensEst?: number;
  /** Owner tag (BRA-211, enforced by BRA-160): the session the job
   * is tagged for — the run's `owner` when the job trap targeted
   * "owner". Null/absent = untargeted (any worker may take it).
   * A decide job with a tag is owner-only; a job/exec job with a
   * tag is owner-preferred. */
  targetSession?: string | null;
}

export interface WorkerView {
  id: string;
  /** Spec of the worker's most recently completed job, or null. */
  lastSpec: string | null;
  /** When the worker last completed lastSpec (epoch ms), or null. */
  lastCompletedAt: number | null;
  /** Last completion time per spec (epoch ms). */
  completedAtBySpec: Record<string, number>;
  /** Session that owns this worker (BRA-160): the lead session the
   * worker belongs to, or null when the worker presents no owner
   * (legacy worker). The server sets it from the worker record;
   * BRA-213's runner presents it at get-job. */
  ownerSession?: string | null;
}

export type SchedulerDecision =
  | "affinity-reserved"
  | "affinity-match"
  | "fallback-oldest"
  | "priority"
  | "shortest-first"
  | "none-available"
  | "none-quota"
  | "owner-own"
  | "owner-steal"
  | "none-owner";

/** Per-call selection inputs the server owns (BRA-160). The
 * scheduler stays pure: the server computes these from its store
 * and passes them in; the scheduler never reads the store. */
export interface SelectionOptions {
  /** Specs with a job currently running (the serial-commit lock
   * reads this). Absent = none running. */
  runningSpecs?: ReadonlySet<string>;
  /** Serial specs (the commit lock): a queued job whose spec is in
   * this set is takeable only while no job of that spec is running.
   * Absent = the scheduler's configured default. */
  serialSpecs?: readonly string[];
}

/** Default serial specs (the commit lock): "merge" is the serial
 * resource — one merge at a time. No pool job carries spec "merge"
 * today (see the file header); the default is the lock's name, not
 * a claim that merge jobs exist. */
export const DEFAULT_SERIAL_SPECS: readonly string[] = ["merge"];

/** One owner's liveness signal, as the server derives it from its
 * store for GET /owners (BRA-160): the engine's side of the
 * dead-owner trigger. `lastSeenAt` is the newest lastSeenAt over
 * the owner's workers (null when the owner has no workers at all);
 * `leaseExpiredRequeues` counts the owner's jobs whose
 * requeueReason is "lease-expired" (the history field — it survives
 * assignment on purpose, so a re-queue that was re-taken within one
 * poll interval is still visible here). */
export interface OwnerLivenessSignal {
  ownerSession: string;
  lastSeenAt: number | null;
  runningJobs: number;
  leaseExpiredRequeues: number;
}

/** A dead-owner candidate, as `detectDeadOwners` returns it. */
export interface DeadOwnerCandidate {
  ownerSession: string;
  /** Why, in one line — the evidence, not just the verdict. */
  reason: string;
  lastSeenAt: number | null;
  leaseExpiredRequeues: number;
}

/** Silence window for the dead-owner trigger (BRA-160, settled by
 * the Director): an owner with lease-expired jobs that has not been
 * seen for a full lease window is dead. One lease window, because a
 * live owner long-polls get-job (its workers touch the server at
 * least every long-poll interval while alive), so a live owner's
 * lastSeenAt is always fresh inside it. */
export const DEFAULT_DEAD_OWNER_SILENCE_MS = 300_000;

/**
 * Dead-owner detection (BRA-160) — pure. The trigger, settled by
 * the Director: PRIMARY = lease expiry on the owner's claimed jobs;
 * SECONDARY = the Director's supervision check (a lead-loop step
 * that calls this function on GET /owners signals and reassigns —
 * the engine never reassigns by itself). A missed daily report is
 * NOT an input: it is a lagging signal, never the trigger.
 *
 * An owner is a candidate when it has at least one lease-expired
 * job AND it has not been seen within `silenceMs` (default
 * DEFAULT_DEAD_OWNER_SILENCE_MS) — or has never been seen at all
 * (no workers). Either fact alone is not enough: a lease can expire
 * on a healthy-but-slow worker (that is why the job re-queues
 * instead of failing), and a quiet owner with no expired leases is
 * just idle. Both together mean the owner's claimed work is
 * expiring while nobody answers for it.
 */
export function detectDeadOwners(
  signals: OwnerLivenessSignal[],
  nowMs: number,
  opts: { silenceMs?: number } = {},
): DeadOwnerCandidate[] {
  const silenceMs = opts.silenceMs ?? DEFAULT_DEAD_OWNER_SILENCE_MS;
  const out: DeadOwnerCandidate[] = [];
  for (const s of signals) {
    if (s.leaseExpiredRequeues <= 0) continue;
    const silentFor = s.lastSeenAt === null ? null : nowMs - s.lastSeenAt;
    if (silentFor !== null && silentFor <= silenceMs) continue;
    out.push({
      ownerSession: s.ownerSession,
      reason:
        s.lastSeenAt === null
          ? `owner ${s.ownerSession} has ${s.leaseExpiredRequeues} lease-expired job(s) and no workers seen at all`
          : `owner ${s.ownerSession} has ${s.leaseExpiredRequeues} lease-expired job(s) and has not been seen for ${silentFor}ms (silence window ${silenceMs}ms)`,
      lastSeenAt: s.lastSeenAt,
      leaseExpiredRequeues: s.leaseExpiredRequeues,
    });
  }
  return out;
}

export interface Selection {
  job: QueuedJobView | null;
  decision: SchedulerDecision;
  /** Why, in one line — journaled verbatim by the server. */
  reason: string;
}

export interface Scheduler {
  /**
   * Pick the best queued job for `worker` at `nowMs`, or null.
   * `affinityWorkerFor` maps a spec to the worker id that most
   * recently completed it (within the TTL), or null when no worker
   * is warm for that spec. Pure: no I/O, no mutation. `opts`
   * carries the server-owned selection inputs (running specs for
   * the serial-commit lock); absent = no serial job running.
   */
  selectJobForWorker(
    worker: WorkerView,
    queued: QueuedJobView[],
    nowMs: number,
    affinityWorkerFor: (spec: string) => string | null,
    opts?: SelectionOptions,
  ): Selection;
}

export interface AffinitySchedulerConfig {
  affinityHoldMs?: number;
  affinityTtlMs?: number;
}

/** v0 scheduler: affinity preference + load-balancing fallback. */
export class AffinityScheduler implements Scheduler {
  readonly affinityHoldMs: number;
  readonly affinityTtlMs: number;

  constructor(config: AffinitySchedulerConfig = {}) {
    this.affinityHoldMs = config.affinityHoldMs ?? DEFAULT_AFFINITY_HOLD_MS;
    this.affinityTtlMs = config.affinityTtlMs ?? DEFAULT_AFFINITY_TTL_MS;
  }

  private warmFor(worker: WorkerView, spec: string, nowMs: number): boolean {
    const at = worker.completedAtBySpec[spec];
    return typeof at === "number" && nowMs - at <= this.affinityTtlMs;
  }

  selectJobForWorker(
    worker: WorkerView,
    queued: QueuedJobView[],
    nowMs: number,
    affinityWorkerFor: (spec: string) => string | null,
  ): Selection {
    if (!queued.length) {
      return { job: null, decision: "none-available", reason: "queue empty" };
    }
    const byAge = [...queued].sort((a, b) => a.enqueuedAt - b.enqueuedAt);
    // Takeable = not held for a different affinity worker.
    const takeable = byAge.filter((j) => {
      if (nowMs - j.enqueuedAt > this.affinityHoldMs) return true;
      const affinity = affinityWorkerFor(j.spec);
      return affinity === null || affinity === worker.id;
    });
    if (!takeable.length) {
      return {
        job: null,
        decision: "none-available",
        reason: `all ${queued.length} queued job(s) held for their affinity worker`,
      };
    }
    // 1. Reserved for this worker: this worker IS the affinity
    // worker and the job is inside its hold window.
    const reserved = takeable.filter((j) => {
      if (nowMs - j.enqueuedAt > this.affinityHoldMs) return false;
      return affinityWorkerFor(j.spec) === worker.id;
    });
    if (reserved.length) {
      return {
        job: reserved[0],
        decision: "affinity-reserved",
        reason: `job ${reserved[0].jobId} spec "${reserved[0].spec}" reserved for affinity worker ${worker.id} (hold window)`,
      };
    }
    // 2. Affinity match: this worker is warm for the spec.
    const match = takeable.filter(
      (j) => worker.lastSpec === j.spec && this.warmFor(worker, j.spec, nowMs),
    );
    if (match.length) {
      return {
        job: match[0],
        decision: "affinity-match",
        reason: `job ${match[0].jobId} spec "${match[0].spec}" matches worker ${worker.id} last completed spec (warm)`,
      };
    }
    // 3. Load-balancing fallback: oldest takeable job.
    return {
      job: takeable[0],
      decision: "fallback-oldest",
      reason: `no affinity job for worker ${worker.id}; oldest takeable job ${takeable[0].jobId} spec "${takeable[0].spec}"`,
    };
  }
}

/** Default aging step for dispatch: waiting this long improves a
 * job's effective priority by one step (starvation guard). */
export const DEFAULT_DISPATCH_AGING_MS = 5 * 60_000;

export interface DispatchSchedulerConfig extends AffinitySchedulerConfig {
  /** Ms of waiting per one-step priority improvement (default 5 min). */
  agingMs?: number;
  /** Serial specs (the commit lock — default DEFAULT_SERIAL_SPECS).
   * A queued job whose spec is in this set is takeable only while
   * no job of that spec is running (the server passes the running
   * specs per call). */
  serialSpecs?: readonly string[];
}

/**
 * v1 scheduler (BRA-49) + owner routing, run queues + work-stealing,
 * and the serial-commit lock (BRA-160).
 *
 * Selection, lexicographic:
 *   1. Takeable only — three exclusions, all visible in the reason
 *      when nothing is takeable:
 *      (a) the v0 hold rule: a job inside its hold window whose
 *          affinity worker is a DIFFERENT worker is not takeable;
 *      (b) the serial-commit lock: a job whose spec is serial is
 *          not takeable while a job of that spec is running;
 *      (c) decide owner-only: a decide job tagged to an owner
 *          other than this worker's owner is not takeable by this
 *          worker (an untargeted decide is takeable by anyone —
 *          legacy). When jobs exist but none is takeable and at
 *          least one exclusion is owner-based, the decision is
 *          "none-owner" (not "none-available") so the journal
 *          distinguishes an owner refusal from an empty queue.
 *   2. Effective priority: base priority (1 urgent … 4 low,
 *      default 3), improved one step per `agingMs` waited, capped
 *      at two steps, never below 1. Only the best-priority tier is
 *      considered — priority dominates owner preference and
 *      affinity and cost. (An Urgent job for a cold worker beats a
 *      Medium job for the warm owner.)
 *   3. Owner partition INSIDE the tier (run queues as a selection
 *      view over the single shared queue): the worker's own queue
 *      (jobs tagged to its owner session) first; then untargeted
 *      jobs (the common pool); then a steal from the deepest
 *      other-owner queue. The own and steal picks are decisions
 *      "owner-own" / "owner-steal" with the inner factor in the
 *      reason; the untargeted pick returns the exact v1 decision
 *      (priority / shortest-first / fallback-oldest /
 *      affinity-reserved / affinity-match), so a queue with no
 *      owner tags behaves byte-identically to v1.
 *   4. Affinity inside the partition: a job reserved for this
 *      worker (hold window) first, then a warm match for this
 *      worker. Affinity never promotes a job out of its priority
 *      tier, and never promotes a job out of its owner partition.
 *   5. Cost inside the partition: lowest estimated duration first
 *      (shortest-job-first). Unknown estimates sort as the average
 *      of the known estimates in the tier.
 *   6. Oldest first (FIFO tiebreak).
 *
 * The decision names the factor that actually selected the job:
 * "owner-own" / "owner-steal" (owner routing inside the best
 * tier), "priority" (the winner's tier beat every other takeable
 * job's tier), "shortest-first" (cost broke a tie inside the tier),
 * "fallback-oldest" (nothing distinguished it but age),
 * "affinity-reserved" / "affinity-match" (affinity inside the best
 * tier, untargeted jobs only — the owner paths name the affinity
 * factor in the reason instead). "none-quota" is never returned by
 * the scheduler itself — the server logs it when every candidate
 * is quota-blocked. "none-owner" means jobs exist but this worker
 * may not take any of them (owner-restricted decides).
 */
export class DispatchScheduler implements Scheduler {
  readonly affinityHoldMs: number;
  readonly affinityTtlMs: number;
  readonly agingMs: number;
  readonly serialSpecs: readonly string[];

  constructor(config: DispatchSchedulerConfig = {}) {
    this.affinityHoldMs = config.affinityHoldMs ?? DEFAULT_AFFINITY_HOLD_MS;
    this.affinityTtlMs = config.affinityTtlMs ?? DEFAULT_AFFINITY_TTL_MS;
    this.agingMs = config.agingMs ?? DEFAULT_DISPATCH_AGING_MS;
    this.serialSpecs = config.serialSpecs ?? DEFAULT_SERIAL_SPECS;
  }

  private warmFor(worker: WorkerView, spec: string, nowMs: number): boolean {
    const at = worker.completedAtBySpec[spec];
    return typeof at === "number" && nowMs - at <= this.affinityTtlMs;
  }

  /** Effective priority of a job at nowMs (aging included). */
  effectivePriority(job: QueuedJobView, nowMs: number): number {
    const base = typeof job.priority === "number" && job.priority >= 1 && job.priority <= 4 ? job.priority : 3;
    const waited = nowMs - job.enqueuedAt;
    if (waited <= 0 || this.agingMs <= 0) return base;
    const steps = Math.min(2, Math.floor(waited / this.agingMs));
    return Math.max(1, base - steps);
  }

  /** Cost used for ordering: the estimate, or the average of the
   * known estimates in `tier` when unknown, or Infinity when no
   * estimate is known anywhere in the tier. */
  private costOf(job: QueuedJobView, tier: QueuedJobView[]): number {
    if (typeof job.estDurationMs === "number" && Number.isFinite(job.estDurationMs)) return job.estDurationMs;
    const known = tier
      .map((j) => j.estDurationMs)
      .filter((e): e is number => typeof e === "number" && Number.isFinite(e));
    if (!known.length) return Number.POSITIVE_INFINITY;
    return known.reduce((a, b) => a + b, 0) / known.length;
  }

  private byCostThenAge(a: QueuedJobView, b: QueuedJobView, tier: QueuedJobView[]): number {
    const ca = this.costOf(a, tier);
    const cb = this.costOf(b, tier);
    if (ca !== cb) return ca - cb;
    return a.enqueuedAt - b.enqueuedAt;
  }

  /**
   * The v1 sub-selection over one partition subset: reserved, then
   * warm match, then cost, then age. Returns the pick plus the v1
   * decision name and reason for it, so the caller can surface the
   * inner factor (as the decision for untargeted jobs, in the
   * reason for owner-routed jobs). `tierBeatsOthers` is the GLOBAL
   * fact (the best tier beat lower-priority takeable jobs) — the
   * caller computes it over the whole takeable set, not the subset.
   */
  private pickInPartition(
    worker: WorkerView,
    subset: QueuedJobView[],
    tier: QueuedJobView[],
    nowMs: number,
    affinityWorkerFor: (spec: string) => string | null,
    tierBeatsOthers: boolean,
    lowerTierCount: number,
  ): { job: QueuedJobView; decision: SchedulerDecision; reason: string } {
    const inHold = (j: QueuedJobView): boolean => nowMs - j.enqueuedAt <= this.affinityHoldMs;
    const bestPriority = this.effectivePriority(subset[0], nowMs);
    const reserved = subset
      .filter((j) => inHold(j) && affinityWorkerFor(j.spec) === worker.id)
      .sort((a, b) => this.byCostThenAge(a, b, tier));
    if (reserved.length) {
      return {
        job: reserved[0],
        decision: "affinity-reserved",
        reason: `job ${reserved[0].jobId} spec "${reserved[0].spec}" priority ${bestPriority} reserved for affinity worker ${worker.id} (hold window)`,
      };
    }
    const match = subset
      .filter((j) => worker.lastSpec === j.spec && this.warmFor(worker, j.spec, nowMs))
      .sort((a, b) => this.byCostThenAge(a, b, tier));
    if (match.length) {
      return {
        job: match[0],
        decision: "affinity-match",
        reason: `job ${match[0].jobId} spec "${match[0].spec}" priority ${bestPriority} matches worker ${worker.id} last completed spec (warm)`,
      };
    }
    const ordered = [...subset].sort((a, b) => this.byCostThenAge(a, b, tier));
    const winner = ordered[0];
    const costsDiffer =
      ordered.length > 1 && this.costOf(ordered[0], tier) < this.costOf(ordered[ordered.length - 1], tier);
    if (tierBeatsOthers) {
      return {
        job: winner,
        decision: "priority",
        reason: `job ${winner.jobId} spec "${winner.spec}" at best effective priority ${bestPriority} (beats ${lowerTierCount} lower-priority takeable job(s))`,
      };
    }
    if (costsDiffer) {
      return {
        job: winner,
        decision: "shortest-first",
        reason: `job ${winner.jobId} spec "${winner.spec}" priority ${bestPriority} shortest estimated cost (${Math.round(this.costOf(winner, tier))}ms) in tier`,
      };
    }
    return {
      job: winner,
      decision: "fallback-oldest",
      reason: `no affinity or cost distinction for worker ${worker.id} at priority ${bestPriority}; oldest takeable job ${winner.jobId} spec "${winner.spec}"`,
    };
  }

  selectJobForWorker(
    worker: WorkerView,
    queued: QueuedJobView[],
    nowMs: number,
    affinityWorkerFor: (spec: string) => string | null,
    opts: SelectionOptions = {},
  ): Selection {
    if (!queued.length) {
      return { job: null, decision: "none-available", reason: "queue empty" };
    }
    const byAge = [...queued].sort((a, b) => a.enqueuedAt - b.enqueuedAt);
    const serial = new Set(opts.serialSpecs ?? this.serialSpecs);
    const running = opts.runningSpecs ?? new Set<string>();
    // Takeable = not held for a different affinity worker, not
    // locked by a running serial job, and not an owner-restricted
    // decide for another owner. Count each exclusion kind so the
    // empty-takeable reason names what actually blocked the worker.
    let heldForOther = 0;
    let serialLocked = 0;
    let ownerExcluded = 0;
    const takeable = byAge.filter((j) => {
      if (nowMs - j.enqueuedAt <= this.affinityHoldMs) {
        const affinity = affinityWorkerFor(j.spec);
        if (affinity !== null && affinity !== worker.id) {
          heldForOther += 1;
          return false;
        }
      }
      if (serial.has(j.spec) && running.has(j.spec)) {
        serialLocked += 1;
        return false;
      }
      if (j.isDecision && j.targetSession && j.targetSession !== worker.ownerSession) {
        ownerExcluded += 1;
        return false;
      }
      return true;
    });
    if (!takeable.length) {
      if (ownerExcluded > 0) {
        const parts = [`${ownerExcluded} decide job(s) require their owner (targetSession, not this worker's)`];
        if (heldForOther > 0) parts.push(`${heldForOther} held for their affinity worker`);
        if (serialLocked > 0) parts.push(`${serialLocked} locked by a running serial job`);
        return {
          job: null,
          decision: "none-owner",
          reason: `no job takeable by worker ${worker.id}: ${parts.join("; ")}`,
        };
      }
      if (serialLocked > 0 && heldForOther === 0) {
        return {
          job: null,
          decision: "none-available",
          reason: `all ${queued.length} queued job(s) locked by a running serial job`,
        };
      }
      return {
        job: null,
        decision: "none-available",
        reason: `all ${queued.length} queued job(s) held for their affinity worker`,
      };
    }
    // Best effective-priority tier only.
    const bestPriority = Math.min(...takeable.map((j) => this.effectivePriority(j, nowMs)));
    const tier = takeable.filter((j) => this.effectivePriority(j, nowMs) === bestPriority);
    const tierBeatsOthers = tier.length < takeable.length;

    // Owner partition inside the tier: own queue, then the common
    // pool (untargeted), then a steal from the deepest other-owner
    // queue. A worker with no owner session has no own queue.
    const own = tier.filter((j) => !!worker.ownerSession && j.targetSession === worker.ownerSession);
    const untargeted = tier.filter((j) => !j.targetSession);
    const other = tier.filter((j) => !!j.targetSession && j.targetSession !== worker.ownerSession);
    if (own.length) {
      const pick = this.pickInPartition(worker, own, tier, nowMs, affinityWorkerFor, tierBeatsOthers, takeable.length - tier.length);
      return {
        job: pick.job,
        decision: "owner-own",
        reason: `owner-own: job ${pick.job.jobId} spec "${pick.job.spec}" priority ${bestPriority} is tagged for this worker's owner (${worker.ownerSession}); ${pick.decision} — ${pick.reason}`,
      };
    }
    if (untargeted.length) {
      // Exact v1 behavior: the decision is the inner one, so a
      // queue with no owner tags selects exactly as v1 did.
      const pick = this.pickInPartition(worker, untargeted, tier, nowMs, affinityWorkerFor, tierBeatsOthers, takeable.length - tier.length);
      return { job: pick.job, decision: pick.decision, reason: pick.reason };
    }
    // Steal: the deepest other-owner queue in this tier (most jobs;
    // ties break by the oldest job's age, then owner id, so the
    // choice is deterministic).
    const depth = new Map<string, { count: number; oldest: number }>();
    for (const j of other) {
      const d = depth.get(j.targetSession as string) ?? { count: 0, oldest: Number.POSITIVE_INFINITY };
      d.count += 1;
      d.oldest = Math.min(d.oldest, j.enqueuedAt);
      depth.set(j.targetSession as string, d);
    }
    const victims = [...depth.entries()].sort((a, b) => {
      if (b[1].count !== a[1].count) return b[1].count - a[1].count;
      if (a[1].oldest !== b[1].oldest) return a[1].oldest - b[1].oldest;
      return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
    });
    const victim = victims[0][0];
    const victimJobs = other.filter((j) => j.targetSession === victim);
    const pick = this.pickInPartition(worker, victimJobs, tier, nowMs, affinityWorkerFor, tierBeatsOthers, takeable.length - tier.length);
    return {
      job: pick.job,
      decision: "owner-steal",
      reason: `owner-steal: stole job ${pick.job.jobId} spec "${pick.job.spec}" priority ${bestPriority} from owner ${victim} (${victimJobs.length} queued in tier); ${pick.decision} — ${pick.reason}`,
    };
  }
}
