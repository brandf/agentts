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
//
// Names (BRA-50, Design 1 — the `prepareNameBinding` /
// `resolveNamedAgent` / `describeNamedAgent` section below):
// a name binds to one worker id and resolves to whatever session
// currently holds the agent; a live holder keeps the name, a dead
// holder's incarnation re-binds it, and a closed name is terminal.
// A name is released only by an explicit close (POST /close-name);
// the record persists as history, like a closed worker.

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
  /** Namespace the worker serves; absent = default
   * (next-slices slice 4). */
  namespace?: string;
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
  /** Present only when non-default (legacy entries stay
   * byte-identical). */
  namespace?: string;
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
        ...(w.namespace && w.namespace !== "default" ? { namespace: w.namespace } : {}),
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

// ------------------------------------------------------------ named agents
//
// BRA-50, Design 1 (registry-resolved names): a name is a persistent
// identity bound to one worker id, resolving to whatever session
// currently holds the agent. The record lives in the server store
// alongside the worker records (store.names) and is derived the
// same way — never self-reported beyond the registration that
// created the binding. The session pointer moves on last
// presentation (the registry's existing rule for `ownerSession`):
// when the bound worker presents a new owner session, the name
// resolves to the new session with no filing, no edit, no re-proof.
//
// Binding rules (the §6 hard questions, as code):
//   Q1 — a name binds to ONE worker id. A second registration of
//     the same name to a different worker id is refused loudly
//     (409, the same shape as closed-worker re-registration) while
//     the current holder is live. A name is never silently stolen.
//   Q3 — a new incarnation (shift ends, restart with a new worker
//     id) registers under the same name once the old holder is
//     dead or closed; last presentation wins moves the pointer.
//     The old worker id's record persists as history.
//   Close — a name is released only by an explicit close
//     (POST /close-name). A closed name never resolves and is
//     never re-bound (409, closed is terminal — register a new
//     name). The record persists as history, like a closed worker.
//
// Everything below is pure: the functions take the name records,
// the worker records, and `now`, and return records or throw.
// The server endpoint maps the throws to HTTP statuses (400 for a
// malformed binding, 409 for a conflict); it never invents a
// binding the pure check refused.

/** One named-agent record (BRA-50): the name, the worker id it is
 * bound to, the session that currently holds the agent, and the
 * audit trail. `ownerSession` is the session the name resolves to
 * right now; it moves when the bound worker presents a new owner
 * (last presentation wins). */
export interface NamedAgentRecord {
  name: string;
  /** Namespace the name is bound in; absent = default
   * (next-slices slice 4). Names stay globally unique. */
  namespace?: string;
  workerId: string;
  /** The session the name resolves to — the bound worker's current
   * owner session, or the last session it presented. */
  ownerSession: string;
  registeredAt: number;
  lastSeenAt: number;
  /** True once the name was explicitly closed (terminal). */
  closed: boolean;
  closedAt: number | null;
}

/** Registry status of one name. */
export type NameStatus = "live" | "dead" | "closed";

/** Thrown by prepareNameBinding when the binding conflicts with
 * an existing record (a live holder keeps the name, or the name
 * is closed). The server maps this to HTTP 409; every other
 * binding throw is a 400. */
export class NameBindingConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NameBindingConflictError";
  }
}

/** Validate a name binding (name + workerId + owner). Pure —
 * throws loudly on any refusal, so a bad binding can never be
 * recorded: an unowned binding must never resolve to a session,
 * and registration is where the binding is asserted. Returns the
 * validated triple. */
export function validateNameBinding(
  name: unknown,
  workerId: unknown,
  ownerSession: unknown,
): { name: string; workerId: string; ownerSession: string } {
  if (typeof name !== "string" || name === "") {
    throw new Error("register-name requires a name string");
  }
  if (typeof workerId !== "string" || workerId === "") {
    throw new Error("register-name requires a workerId string");
  }
  if (typeof ownerSession !== "string" || ownerSession === "") {
    throw new Error(
      "register-name requires an ownerSession string — a name bound to a worker with no owner resolves nowhere, so an unowned binding is refused at registration",
    );
  }
  return { name, workerId, ownerSession };
}

/** Compute the record a name registration would write (BRA-50).
 * Pure — validates the binding and the conflict rules, then
 * returns the record the server stores; throws on any refusal.
 * A new name creates its record; the same worker id re-registering
 * the same name re-asserts it (refreshes lastSeenAt, moves the
 * session pointer); a different worker id takes the name only
 * once the current holder is dead or closed (Q3) — while the
 * holder is live the binding is refused (Q1, 409). A closed name
 * is never re-bound (409). */
export function prepareNameBinding(
  names: Record<string, NamedAgentRecord>,
  workers: Record<string, RegistryWorkerRecord> | RegistryWorkerRecord[],
  name: string,
  workerId: string,
  ownerSession: string,
  nowMs: number,
  opts: { deadAfterMs?: number } = {},
): NamedAgentRecord {
  const existing = names[name];
  if (existing?.closed) {
    throw new NameBindingConflictError(
      `named agent "${name}" is closed — a closed name is never re-bound, register a new name`,
    );
  }
  if (existing && existing.workerId !== workerId) {
    const workerList = Array.isArray(workers) ? workers : Object.values(workers);
    const holder = workerList.find((w) => w.id === existing.workerId);
    const deadAfterMs = opts.deadAfterMs ?? WORKER_DEAD_AFTER_MS;
    const holderLive =
      holder !== undefined && !holder.closed && nowMs - holder.lastSeenAt <= deadAfterMs;
    if (holderLive) {
      throw new NameBindingConflictError(
        `named agent "${name}" is bound to worker ${existing.workerId} — a live holder keeps the name (register under a new name, or wait for the holder to go dark)`,
      );
    }
    // Q3: the old holder is dead or gone — the new incarnation
    // takes the name; last presentation wins moves the pointer.
    return { ...existing, workerId, ownerSession, lastSeenAt: nowMs, closed: false, closedAt: null };
  }
  if (existing) {
    return { ...existing, ownerSession, lastSeenAt: nowMs };
  }
  return { name, workerId, ownerSession, registeredAt: nowMs, lastSeenAt: nowMs, closed: false, closedAt: null };
}

/** Resolve a name to its record, or null when it names nothing:
 * never registered, or closed (a closed name never resolves —
 * the host refuses it loudly at enqueue, the same shape as an
 * unknown name). A dark name still resolves — the record is the
 * last-seen session, and the job waits tagged to it until the
 * dead-owner trigger fires (§2). */
export function resolveNamedAgent(
  names: Record<string, NamedAgentRecord>,
  name: string,
): NamedAgentRecord | null {
  const record = names[name];
  if (!record || record.closed) return null;
  return record;
}

/** Derive one name's status. Closed first (terminal); then dead
 * on silence (the bound worker closed, or no sight for a full
 * WORKER_DEAD_AFTER_MS — silence is the signal, the same measure
 * as a dead worker); otherwise live. */
export function deriveNameStatus(
  record: Pick<NamedAgentRecord, "closed" | "lastSeenAt">,
  worker: Pick<RegistryWorkerRecord, "closed" | "lastSeenAt"> | null | undefined,
  nowMs: number,
  opts: { deadAfterMs?: number } = {},
): NameStatus {
  if (record.closed) return "closed";
  const deadAfterMs = opts.deadAfterMs ?? WORKER_DEAD_AFTER_MS;
  if (worker?.closed) return "dead";
  if (nowMs - record.lastSeenAt > deadAfterMs) return "dead";
  return "live";
}

/** Describe a name for the report (BRA-50 §2 dark-name report):
 * the name, the last-seen session, and the silence duration — the
 * failure is named, never silently re-routed. */
export function describeNamedAgent(
  record: NamedAgentRecord,
  worker: Pick<RegistryWorkerRecord, "closed" | "lastSeenAt"> | null | undefined,
  nowMs: number,
  opts: { deadAfterMs?: number } = {},
): {
  name: string;
  namespace?: string;
  workerId: string;
  ownerSession: string;
  registeredAt: number;
  lastSeenAt: number;
  silenceMs: number;
  status: NameStatus;
} {
  return {
    name: record.name,
    ...(record.namespace && record.namespace !== "default" ? { namespace: record.namespace } : {}),
    workerId: record.workerId,
    ownerSession: record.ownerSession,
    registeredAt: record.registeredAt,
    lastSeenAt: record.lastSeenAt,
    silenceMs: Math.max(0, nowMs - record.lastSeenAt),
    status: deriveNameStatus(record, worker, nowMs, opts),
  };
}

/** Build the name registry listing: one described entry per name,
 * sorted by name for a deterministic listing. */
export function buildNameRegistry(
  names: Record<string, NamedAgentRecord>,
  workers: Record<string, RegistryWorkerRecord> | RegistryWorkerRecord[],
  nowMs: number,
  opts: { deadAfterMs?: number } = {},
): Array<ReturnType<typeof describeNamedAgent>> {
  const workerList = Array.isArray(workers) ? workers : Object.values(workers);
  const byId = new Map(workerList.map((w) => [w.id, w]));
  return Object.values(names)
    .map((n) => describeNamedAgent(n, byId.get(n.workerId) ?? null, nowMs, opts))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** Presentation updates for names bound to a worker (BRA-50).
 * Pure computation — returns the name records a presentation
 * moves, so the caller can assign them into the store. Last
 * presentation wins moves the pointer: when the bound worker
 * presents a new owner session, the name resolves to the new
 * session; presenting nothing leaves the recorded session alone
 * (same rule as touchWorker). A closed name never moves. */
export function presentedNameUpdates(
  names: Record<string, NamedAgentRecord>,
  workerId: string,
  ownerSession: string | null | undefined,
  nowMs: number,
): Array<{ name: string; ownerSession: string; lastSeenAt: number }> {
  const updates: Array<{ name: string; ownerSession: string; lastSeenAt: number }> = [];
  for (const record of Object.values(names)) {
    if (record.workerId !== workerId || record.closed) continue;
    updates.push({ name: record.name, ownerSession: ownerSession ?? record.ownerSession, lastSeenAt: nowMs });
  }
  return updates;
}
