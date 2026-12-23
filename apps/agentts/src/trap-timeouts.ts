// trap-timeouts — per-trap timeout taxonomy (next-slices
// 2026-12-23 slice 3): agent heartbeat + timeout taxonomy.
//
// A job/exec/decide trap may declare `timeouts` in its spec:
//
//   exec({ cmd, stream: true, timeouts: {
//     scheduleToStartMs: 60_000,  // queued -> dispatch start
//     startToCloseMs: 600_000,    // dispatch start -> settle
//     heartbeatMs: 30_000,        // max gap between signals
//   }})
//
// The three bounds are named, never conflated (the Temporal
// activity-timeout taxonomy, adapted to traps):
//
//  - schedule-to-start: the trap sat queued (suspended,
//    awaiting dispatch — or re-queued by a heartbeat-park
//    resume) longer than the bound before a dispatch attempt
//    started. Settles named: a catchable TrapTimeout throw
//    at the call site, kind "schedule-to-start"; the work
//    never starts.
//  - start-to-close: a dispatch attempt ran longer than the
//    bound without settling. Settles named: a catchable
//    TrapTimeout throw, kind "start-to-close"; the late
//    answer is discarded, never delivered as if on time.
//    Adapters that spawn processes kill the child at the
//    bound; the host also measures every attempt and
//    converts an over-bound answer, so no adapter can
//    silently overrun it.
//  - heartbeat: the max gap between heartbeat signals while
//    a dispatch runs. Signals are the trap's progress
//    events (stream: true lines / agentts-progress protocol
//    lines / TrapContext.progress) — dispatch start and
//    settle bound the first/last gap, so a trap that emits
//    nothing heartbeats only by settling inside the bound.
//    A miss does NOT fail the run and does NOT silently
//    kill it: the run PARKS held at the trap, named
//    (queue-entry heartbeatPark + journal trap-timeout
//    kind "heartbeat" action "parked" + parked-inbox kind
//    "heartbeat-timeout"), the attempt's answer discarded.
//    `agentts inbox resume <runId>` re-queues it; the next
//    drive re-dispatches the trap as a fresh attempt (a new
//    schedule-to-start queueing, a new heartbeat window).
//    The park is durable queue+journal state, so a driver
//    SIGKILL while parked loses nothing: a fresh process
//    still lists it parked named and resume still works.
//
// This is NOT heartbeat-interval.ts (worker-lease renewal
// for the pool) and NOT deadlines.ts (run-level ETA-vs-
// deadline forecast alerts): those watch leases and whole
// runs; this watches one trap attempt.
//
// Validation is hostile-grade: a non-object, an unknown
// option, an empty object, or a bound that is not a finite
// positive number (0 / negative / NaN / Infinity / string)
// refuses named (TrapTimeoutRefusal) with nothing
// dispatched — never coerced, never silently ignored.
// Bounds cap at 366d, the schedule horizon sleep/cron use:
// past that is a typo, and a bound no drive could observe
// is not a bound. `timeouts` on a trap type with no
// dispatched work to bound (gate/sleep/cron/run/artifact/
// saga/fanout/lifecycle) refuses named the same way.

/** Per-trap timeout bounds, all optional, all ms. At least
 * one must be present when `timeouts` is declared. */
export interface TrapTimeouts {
  /** Queued -> dispatch-start bound. */
  scheduleToStartMs?: number;
  /** Dispatch-start -> settle bound. */
  startToCloseMs?: number;
  /** Max gap between heartbeat (progress) signals. */
  heartbeatMs?: number;
}

/** The named taxonomy: exactly these three kinds, in
 * journal events, TrapTimeout throws, query, timeline. */
export type TrapTimeoutKind = "schedule-to-start" | "start-to-close" | "heartbeat";

export const TRAP_TIMEOUT_KEYS = ["scheduleToStartMs", "startToCloseMs", "heartbeatMs"] as const;

/** Trap types whose dispatch is agent/tool work a timeout
 * can bound. Host-owned markers and human/timer waits are
 * not dispatched work. */
export const TRAP_TIMEOUT_TYPES = ["job", "exec", "decide"] as const;

/** Bound cap: 366 days, the sleep/cron schedule horizon. */
export const MAX_TRAP_TIMEOUT_MS = 366 * 24 * 60 * 60 * 1000;

/** Plain words for one kind (timeline / summary / inbox). */
export function trapTimeoutPlain(kind: TrapTimeoutKind): string {
  switch (kind) {
    case "schedule-to-start":
      return "schedule-to-start timeout (the step sat queued too long before it started)";
    case "start-to-close":
      return "start-to-close timeout (the step ran too long without finishing)";
    case "heartbeat":
      return "heartbeat timeout (the step went quiet too long without a progress signal)";
  }
}

/** The bound a kind names, from a validated timeouts object. */
export function trapTimeoutBound(t: TrapTimeouts, kind: TrapTimeoutKind): number | undefined {
  return kind === "schedule-to-start"
    ? t.scheduleToStartMs
    : kind === "start-to-close"
      ? t.startToCloseMs
      : t.heartbeatMs;
}

export type TrapTimeoutsValidation =
  | { ok: true; timeouts: TrapTimeouts | null }
  | { ok: false; message: string };

/**
 * Validate a trap arg's `timeouts` field. `null` timeouts =
 * none declared (the common case). Anything declared but
 * malformed refuses with a named message; the caller
 * dispatches nothing. Pure — the agentts.ts wrappers run
 * the same rules synchronously (duplicated there because
 * the workflow-side module cannot import host code; keep
 * the messages in sync).
 */
export function validateTrapTimeouts(
  type: string,
  arg: unknown,
  trapId: string,
  runId: string,
): TrapTimeoutsValidation {
  const raw = (arg as Record<string, unknown> | null)?.timeouts;
  if (raw === undefined) return { ok: true, timeouts: null };
  const refuse = (detail: string): TrapTimeoutsValidation => ({
    ok: false,
    message:
      `${type} trap ${trapId} for run ${runId} ${detail} — ` +
      `timeouts must be { scheduleToStartMs?, startToCloseMs?, heartbeatMs? } with finite positive ms bounds ` +
      `(at most ${MAX_TRAP_TIMEOUT_MS}ms / 366d); nothing dispatched`,
  });
  if (!(TRAP_TIMEOUT_TYPES as readonly string[]).includes(type)) {
    return refuse(
      `carries timeouts, but only ${TRAP_TIMEOUT_TYPES.join("/")} traps are dispatched work a timeout can bound`,
    );
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return refuse(`carries timeouts ${JSON.stringify(raw) ?? String(raw)}, which is not an object`);
  }
  const keys = Object.keys(raw as Record<string, unknown>);
  for (const k of keys) {
    if (!(TRAP_TIMEOUT_KEYS as readonly string[]).includes(k)) {
      return refuse(`carries unknown timeout option "${k}" (known: ${TRAP_TIMEOUT_KEYS.join(", ")})`);
    }
  }
  if (keys.length === 0) {
    return refuse(`carries an empty timeouts {} — declare at least one bound or omit timeouts`);
  }
  const out: TrapTimeouts = {};
  for (const k of TRAP_TIMEOUT_KEYS) {
    const v = (raw as Record<string, unknown>)[k];
    if (v === undefined) continue;
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0 || v > MAX_TRAP_TIMEOUT_MS) {
      return refuse(
        `carries timeouts.${k} ${JSON.stringify(v) ?? String(v)}, which is not a finite positive ms bound`,
      );
    }
    out[k] = v;
  }
  return { ok: true, timeouts: out };
}

/** The catchable throw a settled timeout delivers at the
 * call site. `kind` is the taxonomy name workflow code can
 * branch on; `message` is the plain-words line. */
export interface TrapTimeoutThrow {
  name: "TrapTimeout";
  kind: TrapTimeoutKind;
  boundMs: number;
  observedMs: number;
  trapId: string;
  message: string;
}

export function trapTimeoutThrow(
  kind: TrapTimeoutKind,
  boundMs: number,
  observedMs: number,
  type: string,
  trapId: string,
  runId: string,
): TrapTimeoutThrow {
  const observed = Math.round(observedMs);
  const detail =
    kind === "schedule-to-start"
      ? `sat queued ${observed}ms before dispatch, over its ${boundMs}ms schedule-to-start bound — the work never started`
      : kind === "start-to-close"
        ? `ran ${observed}ms without settling, over its ${boundMs}ms start-to-close bound — the late answer was discarded`
        : `went ${observed}ms without a heartbeat signal, over its ${boundMs}ms heartbeat bound`;
  return {
    name: "TrapTimeout",
    kind,
    boundMs,
    observedMs: observed,
    trapId,
    message: `${type} trap ${trapId} for run ${runId} ${detail}`,
  };
}

/** Durable park record for a heartbeat miss (queue entry,
 * mirroring CostPark): the run is held at this trap until
 * an inbox resume re-queues it for a fresh attempt. */
export interface HeartbeatPark {
  trapId: string;
  type: string;
  ordinal: number;
  /** The declared heartbeat bound that was missed. */
  heartbeatMs: number;
  /** The observed signal gap that missed it. */
  gapMs: number;
  /** Last heartbeat signal before the gap, or null when the
   * attempt emitted none (the gap ran from dispatch start). */
  lastSignalAt: string | null;
  parkedAt: string;
  /** Plain-words detail (inbox / summary / status). */
  detail: string;
}

/**
 * The largest heartbeat gap in one attempt: dispatch start
 * -> first signal -> ... -> last signal -> settle. Signals
 * outside [startedAtMs, settledAtMs] are not this
 * attempt's (a prior attempt's progress never heartbeats a
 * later one). Returns the max gap and the signal time the
 * max gap started at (null = dispatch start).
 */
export function heartbeatGap(
  startedAtMs: number,
  signalMs: number[],
  settledAtMs: number,
): { gapMs: number; gapStartMs: number | null } {
  const signals = signalMs
    .filter((t) => Number.isFinite(t) && t >= startedAtMs && t <= settledAtMs)
    .sort((a, b) => a - b);
  let prev = startedAtMs;
  let gapMs = 0;
  let gapStartMs: number | null = null;
  for (const t of [...signals, settledAtMs]) {
    const gap = t - prev;
    if (gap > gapMs) {
      gapMs = gap;
      gapStartMs = prev === startedAtMs ? null : prev;
    }
    prev = t;
  }
  return { gapMs, gapStartMs };
}
