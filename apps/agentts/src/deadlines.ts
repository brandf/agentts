// deadlines — deadline-forecast alerts (next-slices Dec 22, slice 3).
//
// A run may carry a DEADLINE. The host forecasts its finish
// (ETA) from profiler rates — the recorded history of the
// same workflow — and alerts BEFORE the miss, while the
// agent can still act (reprioritize, answer the gate, cut
// scope), not after the deadline has passed:
//
//   agentts run wf.ts --deadline-in 30m --warn-before 5m
//   agentts deadline <runId> --at 2026-12-23T09:00:00Z
//   agentts forecast [<runId>] [--json]
//   agentts forecast check        (fire due alerts; exit 2
//                                  while any run is at risk)
//
// ETA model (profiler rates, never invented):
//   - expected duration = median total wall time of the
//     workflow's completed runs (journal wallTs span, the
//     profiler's totalWallMs), ETA candidate = start +
//     expected duration;
//   - trap rate = this run's resolved traps / elapsed, with
//     expected total traps = median trap count of completed
//     runs; ETA candidate = now + remaining traps / rate.
//   ETA is the LATER candidate (conservative: an alert that
//   fires late is the failure this slice exists to remove).
//   No completed history = ETA unknown, named as unknown —
//   a forecast is never fabricated from no data. A deadline
//   inside the warn window with an unknown ETA still alerts
//   at-risk: "cannot prove it will make it" is itself the
//   warning.
//
// Levels: on-track | at-risk (ETA inside the warn window,
// or unknown ETA with the deadline inside it) |
// forecast-miss (ETA past the deadline, deadline still
// ahead — the pre-miss alert) | overdue (deadline passed,
// run still live) | unknown (no ETA, deadline far) |
// settled (terminal; reports whether it beat the deadline).
//
// Alerts fire once per level escalation per deadline:
// journal deadline-alert + notifyEvent("deadline-forecast")
// (an automation rule can chain on it — the agent is
// notified through the same event bus as gate-held) +
// deadlineAlert on the queue entry (query/forecast/watchdog
// surface it) + named stderr. Checks run in runQueue before
// driving (like schedules/assets), on `forecast check`, and
// the watchdog lists standing alerts. There is no daemon:
// a run that crosses into forecast-miss mid-drive alerts at
// the next check/drive — stated plainly, the same
// no-polling contract as schedules. Cross-shift by
// construction: deadline + alert state ride the queue
// entry, history rides the journals.
//
// This module owns the deadline shape, validation, and the
// pure forecast math; Host owns history gathering + alerting.
export class DeadlineRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DeadlineRefusal";
  }
}

function refuse(msg: string): never {
  throw new DeadlineRefusal(`deadline refused: ${msg} — nothing written`);
}

/** A run's deadline, on its queue entry. */
export interface RunDeadline {
  /** Deadline instant (ISO). */
  at: string;
  /** Warn window: at-risk when ETA lands within this of
   * the deadline. Default 5m at submit/set time. */
  warnBeforeMs: number;
  setAt: string;
}

export const DEFAULT_WARN_BEFORE_MS = 5 * 60_000;
export const MAX_WARN_BEFORE_MS = 31 * 24 * 60 * 60 * 1000;
/** A deadline more than a year out is a typo (wrong year). */
export const MAX_DEADLINE_MS = 366 * 24 * 60 * 60 * 1000;

export type ForecastLevel =
  | "on-track" | "at-risk" | "forecast-miss" | "overdue" | "unknown" | "settled";

/** The last alert fired for a run's deadline (queue entry). */
export interface DeadlineAlert {
  level: Exclude<ForecastLevel, "on-track" | "unknown" | "settled">;
  /** The deadline this alert was for (a changed deadline
   * re-arms alerting). */
  deadline: string;
  eta: string | null;
  detail: string;
  alertedAt: string;
}

export interface Forecast {
  runId: string;
  status: string;
  deadline: string;
  warnBeforeMs: number;
  /** Forecast finish (ISO), or null when unknown. */
  eta: string | null;
  level: ForecastLevel;
  /** Plain-words basis: the rates/history behind the ETA,
   * or why it is unknown. */
  basis: string;
  /** Completed same-workflow runs the rates came from. */
  historyRuns: number;
  expectedDurationMs: number | null;
  expectedTraps: number | null;
  trapsResolved: number;
  /** eta - deadline (negative = forecast to beat it). */
  slackMs: number | null;
  alert: DeadlineAlert | null;
}

/** Parse a duration: <n>s|m|h|d. */
export function parseDeadlineDuration(flag: string, raw: string): number {
  const m = /^([0-9]+)(s|m|h|d)$/.exec(typeof raw === "string" ? raw.trim() : "");
  if (!m) refuse(`${flag} ${JSON.stringify(raw)} is not a duration like 30s, 15m, 1h, 1d`);
  const mult = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[m![2] as "s" | "m" | "h" | "d"];
  const ms = Number(m![1]) * mult;
  if (!Number.isSafeInteger(ms) || ms <= 0 || ms > MAX_DEADLINE_MS) {
    refuse(`${flag} ${JSON.stringify(raw)} is ${ms}ms — must be positive and at most ${MAX_DEADLINE_MS}ms`);
  }
  return ms;
}

/** Validate + normalize a deadline spec: exactly one of
 * at (ISO instant) / inMs (relative), warn window bounded.
 * A past deadline is allowed (it forecasts overdue at once —
 * naming a miss that already happened beats refusing it). */
export function validateRunDeadline(input: {
  at?: string;
  inMs?: number;
  warnBeforeMs?: number;
  nowMs?: number;
}): RunDeadline {
  const now = input.nowMs ?? Date.now();
  if ((input.at === undefined) === (input.inMs === undefined)) {
    refuse(`give exactly one of --deadline <ISO> / --deadline-in <duration>`);
  }
  let atMs: number;
  if (input.at !== undefined) {
    atMs = Date.parse(input.at);
    if (!Number.isFinite(atMs)) {
      refuse(`--deadline ${JSON.stringify(input.at)} is not an ISO instant (e.g. 2026-12-23T09:00:00Z)`);
    }
  } else {
    if (!Number.isInteger(input.inMs) || input.inMs! <= 0 || input.inMs! > MAX_DEADLINE_MS) {
      refuse(`--deadline-in must be a positive duration of at most ${MAX_DEADLINE_MS}ms`);
    }
    atMs = now + input.inMs!;
  }
  if (atMs - now > MAX_DEADLINE_MS) {
    refuse(`deadline ${new Date(atMs).toISOString()} is more than a year out — a wrong year, most likely`);
  }
  const warnBeforeMs = input.warnBeforeMs ?? DEFAULT_WARN_BEFORE_MS;
  if (!Number.isInteger(warnBeforeMs) || warnBeforeMs < 0 || warnBeforeMs > MAX_WARN_BEFORE_MS) {
    refuse(`--warn-before must be between 0ms and ${MAX_WARN_BEFORE_MS}ms (got ${JSON.stringify(input.warnBeforeMs)})`);
  }
  return {
    at: new Date(atMs).toISOString(),
    warnBeforeMs,
    setAt: new Date(now).toISOString(),
  };
}

export function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

const LEVEL_RANK: Record<string, number> = {
  "on-track": 0, unknown: 0, "at-risk": 1, "forecast-miss": 2, overdue: 3, settled: 0,
};
export function forecastLevelRank(level: ForecastLevel): number {
  return LEVEL_RANK[level] ?? 0;
}

/** The pure forecast: ETA + level from profiler-rate inputs.
 * Host gathers history; this decides. */
export function computeForecast(input: {
  runId: string;
  status: string;
  deadline: RunDeadline;
  alert: DeadlineAlert | null;
  nowMs: number;
  /** When the run started (lifecycle wallTs) or was enqueued. */
  startMs: number;
  trapsResolved: number;
  /** Completed same-workflow history (profiler rates). */
  historyDurationsMs: number[];
  historyTrapCounts: number[];
  /** Terminal instant for settled runs, when known. */
  settledMs?: number | null;
}): Forecast {
  const deadlineMs = Date.parse(input.deadline.at);
  const expectedDurationMs = median(input.historyDurationsMs);
  const expectedTraps = median(input.historyTrapCounts);
  const historyRuns = Math.max(input.historyDurationsMs.length, input.historyTrapCounts.length);
  const candidates: { etaMs: number; basis: string }[] = [];
  if (expectedDurationMs !== null) {
    candidates.push({
      etaMs: input.startMs + expectedDurationMs,
      basis: `median duration ${Math.round(expectedDurationMs)}ms over ${input.historyDurationsMs.length} completed run(s) of this workflow`,
    });
  }
  const elapsedMs = Math.max(0, input.nowMs - input.startMs);
  if (expectedTraps !== null && input.trapsResolved > 0 && elapsedMs > 0 &&
    expectedTraps > input.trapsResolved) {
    const rate = input.trapsResolved / elapsedMs;
    candidates.push({
      etaMs: input.nowMs + (expectedTraps - input.trapsResolved) / rate,
      basis: `${input.trapsResolved}/${Math.round(expectedTraps)} expected traps resolved at the run's observed trap rate`,
    });
  }
  const etaMs = candidates.length ? Math.max(...candidates.map((c) => c.etaMs)) : null;
  const basis = candidates.length
    ? candidates.map((c) => c.basis).join("; ")
    : "no completed runs of this workflow yet — ETA unknown, not invented";
  let level: ForecastLevel;
  if (input.status === "done" || input.status === "failed" || input.status === "cancelled") {
    level = "settled";
  } else if (input.nowMs > deadlineMs) {
    level = "overdue";
  } else if (etaMs !== null && etaMs > deadlineMs) {
    level = "forecast-miss";
  } else if (etaMs !== null && etaMs > deadlineMs - input.deadline.warnBeforeMs) {
    level = "at-risk";
  } else if (etaMs === null && input.nowMs > deadlineMs - input.deadline.warnBeforeMs) {
    level = "at-risk";
  } else if (etaMs === null) {
    level = "unknown";
  } else {
    level = "on-track";
  }
  return {
    runId: input.runId,
    status: input.status,
    deadline: input.deadline.at,
    warnBeforeMs: input.deadline.warnBeforeMs,
    eta: etaMs !== null ? new Date(Math.round(etaMs)).toISOString() : null,
    level,
    basis: level === "settled" && input.settledMs
      ? `${basis}; settled ${input.settledMs <= deadlineMs ? "before" : "after"} the deadline`
      : basis,
    historyRuns,
    expectedDurationMs,
    expectedTraps,
    trapsResolved: input.trapsResolved,
    slackMs: etaMs !== null ? Math.round(etaMs - deadlineMs) : null,
    alert: input.alert,
  };
}

/** Plain-words one-liner for CLI/stderr/alert detail. */
export function forecastDetail(f: Forecast): string {
  const eta = f.eta ? `ETA ${f.eta}` : "ETA unknown";
  const slack = f.slackMs !== null
    ? f.slackMs > 0
      ? `forecast ${Math.round(f.slackMs / 1000)}s past the deadline`
      : `forecast ${Math.round(-f.slackMs / 1000)}s before the deadline`
    : "no slack estimate";
  return `deadline ${f.deadline}: ${eta} (${slack}; ${f.basis})`;
}
