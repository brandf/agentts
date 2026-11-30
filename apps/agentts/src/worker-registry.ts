// worker-registry — the engine-side worker registry (BRA-213).
//
// The registry is the server's record of which workers exist, who
// owns them, and whether they are alive — derived, never
// self-reported, from the worker store the server already keeps
// (src/worker-server.ts `store.workers`) plus the jobs map. This
// module is pure: it takes the records, the jobs, and `now`, and
// returns registry entries. The server wires it into GET /workers,
// POST /register-worker, and POST /close-worker; the lead-side
// list/close operations read it through
// workflows/library/worker-lifecycle.ts.
//
// The owner-session seam (BRA-160 defines it, BRA-213 fills it):
// a worker presents a stable worker id AND its owner session at
// get-job (E's `WorkerInfo.ownerSession`, set by the server's
// `touchWorker` — last presentation wins; presenting nothing leaves
// the recorded owner alone). The registry reads that recorded
// owner; it never invents one. A worker with no recorded owner is
// a legacy worker (null owner): it takes untargeted jobs and
// steals, never an owner-tagged decide — see scheduler.ts.
//
// Statuses (alive/idle/closed/dead), derived in this order:
//   closed — the lead closed the worker explicitly (POST
//     /close-worker). A closed worker never claims another job:
//     get-job answers { job: null, closed: true } and tryAssignJob
//     assigns it nothing. The record PERSISTS with status closed.
//     Contract 6's "removes the worker from the registry" is read
//     as removal from the ACTIVE pool, not deletion: the record
//     stays as history (that is why "closed" is a status at all),
//     and the PM's list still shows it.
//   dead — derived, never self-reported: no heartbeat / get-job /
//     completion sight for a full WORKER_DEAD_AFTER_MS. A dead
//     worker cannot report itself, so silence is the signal.
//   alive — seen recently AND currently running a job.
//   idle — seen recently and running nothing.
// A worker that was never seen cannot appear here at all: the
// registry only lists records the server has.
//
// Registration (POST /register-worker): a lead registers a worker
// (workerId + owner) when spawning it, so the registry knows the
// worker before its first get-job. A worker with NO owner is
// refused at registration, loudly (400) — an unowned worker must
// never claim an owner-tagged job, and registration is the moment
// the owner is asserted. This is NOT a ban on legacy workers:
// a worker that never registers and presents no owner at get-job
// still works as a legacy worker (E's rule); it simply has no
// registry owner until it presents one. `validateRegistration`
// below is the pure check both the endpoint and the workflow use.
// A closed worker cannot re-register (409): closed is terminal —
// spawn a new worker id instead.
//
// Close (POST /close-worker): marks the record closed (closedAt =
// now) and wakes parked get-job waiters so a parked worker learns
// promptly. Close does NOT touch job leases: a closed worker
// finishes its in-flight job under its existing lease, completes
// it, then exits — the lease is released by the completion, not by
// the close. A worker closed while idle holds no lease. No new
// system event type is emitted: closing needs no tick action (the
// tick agent does nothing with a closed worker); the hub notify is
// the wake, and the registry entry is the audit record.
//
// `spawnedAt` is the first sight of the worker id (set by
// touchWorker on creation). Records written before BRA-213 carry
// no spawnedAt — the registry reports null for them (unknown,
// never invented).

/** A worker is dead after this long without a sight (no get-job,
// heartbeat, or completion). Aligned with the dead-owner silence
// (DEFAULT_DEAD_OWNER_SILENCE_MS, scheduler.ts): a worker silent
// for a full lease window is dead by the same measure its owner's
// claimed jobs expire on. */
export const WORKER_DEAD_AFTER_MS = 300_000;

/** Default idle timeout for a long-lived worker (BRA-213): 30
 * minutes with no claimed job, then the loop exits 0. Long enough
 * to survive a quiet queue, short enough that a dead shift does
 * not linger. The lead overrides it per worker
 * (--idle-exit-ms); an explicit 0 means never exit on idle. The
 * runner (plugins/muse/worker-loop.ts) imports this — one source
 * of truth, so the test can assert the value without executing the
 * loop. */
export const DEFAULT_WORKER_IDLE_TIMEOUT_MS = 30 * 60 * 1000;

/** Registry status of one worker. */
export type WorkerStatus = "alive" | "idle" | "closed" | "dead";

/** The minimal worker-record shape the registry reads. Matches
 * WorkerInfo (worker-protocol.ts) structurally so the server can
 * pass its records straight in. */
export interface RegistryWorkerRecord {
  id: string;
  ownerSession: string | null;
  /** First sight of this worker id, or null when unknown (records
   * written before BRA-213 carry none). */
  spawnedAt: number | null;
  lastSeenAt: number;
  /** True once the lead closed this worker (terminal). */
  closed: boolean;
  closedAt: number | null;
}

/** The minimal job shape the registry reads (to find a worker's
 * currently-running job). */
export interface RegistryJobRecord {
  jobId: string;
  status: string;
  workerId: string | null;
}

/** One registry entry: what a lead (or the PM, unfiltered) sees. */
export interface RegistryEntry {
  workerId: string;
  /** The lead session that owns this worker, or null for a legacy
   * worker that never presented an owner. */
  ownerSession: string | null;
  spawnedAt: number | null;
  lastSeenAt: number;
  status: WorkerStatus;
  /** The job this worker is currently running, or null. */
  runningJobId: string | null;
}

/** Derive one worker's status. Closed first (terminal, even when
 * the worker was recently seen); then dead on silence; then alive
 * vs idle on whether it holds a running job. */
export function deriveWorkerStatus(
  record: Pick<RegistryWorkerRecord, "closed" | "lastSeenAt">,
  runningJobId: string | null,
  nowMs: number,
  opts: { deadAfterMs?: number } = {},
): WorkerStatus {
  if (record.closed) return "closed";
  const deadAfterMs = opts.deadAfterMs ?? WORKER_DEAD_AFTER_MS;
  if (nowMs - record.lastSeenAt > deadAfterMs) return "dead";
  return runningJobId !== null ? "alive" : "idle";
}

/** Build the registry: one entry per worker record, sorted by
 * worker id for a deterministic listing. `jobs` is the server's
 * jobs map (or its values); a worker runs at most one job, so the
 * first running job found for it (lowest jobId on a tie) is its
 * running job. */
export function buildRegistry(
  workers: Record<string, RegistryWorkerRecord> | RegistryWorkerRecord[],
  jobs: Record<string, RegistryJobRecord> | RegistryJobRecord[],
  nowMs: number,
  opts: { deadAfterMs?: number } = {},
): RegistryEntry[] {
  const records = Array.isArray(workers) ? workers : Object.values(workers);
  const jobList = Array.isArray(jobs) ? jobs : Object.values(jobs);
  const runningByWorker = new Map<string, string>();
  for (const j of [...jobList].sort((a, b) => (a.jobId < b.jobId ? -1 : a.jobId > b.jobId ? 1 : 0))) {
    if (j.status === "running" && j.workerId && !runningByWorker.has(j.workerId)) {
      runningByWorker.set(j.workerId, j.jobId);
    }
  }
  return records
    .map((w) => {
      const runningJobId = runningByWorker.get(w.id) ?? null;
      return {
        workerId: w.id,
        ownerSession: w.ownerSession,
        spawnedAt: w.spawnedAt,
        lastSeenAt: w.lastSeenAt,
        status: deriveWorkerStatus(w, runningJobId, nowMs, opts),
        runningJobId,
      };
    })
    .sort((a, b) => (a.workerId < b.workerId ? -1 : a.workerId > b.workerId ? 1 : 0));
}

/** Validate a registration (workerId + owner). Pure — throws
 * loudly on any refusal, so a bad registration can never be
 * recorded: an unowned worker must never claim an owner-tagged
 * job, and registration is where the owner is asserted. Returns
 * the validated pair. */
export function validateRegistration(
  workerId: unknown,
  ownerSession: unknown,
): { workerId: string; ownerSession: string } {
  if (typeof workerId !== "string" || workerId === "") {
    throw new Error("register-worker requires a workerId string");
  }
  if (typeof ownerSession !== "string" || ownerSession === "") {
    throw new Error(
      "register-worker requires an ownerSession string — a worker with no owner is refused at registration (an unowned worker must never claim an owner-tagged job)",
    );
  }
  return { workerId, ownerSession };
}
