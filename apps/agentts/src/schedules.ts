// schedules — durable timers + schedules (backlog slice 14).
//
// A schedule says: start this workflow when the clock reaches
// a deadline — once (--at <ISO> / --in <duration>, a durable
// timer) or on every epoch-aligned slot (--every <duration>,
// a recurring schedule). The deadline persists in
// <stateDir>/schedules.json, so it survives the process that
// created it and any kill after: a deadline that passes while
// no process is running is not lost and does not need a
// polling daemon — the next check (explicit
// `agentts schedule check`, or the check runQueue performs
// before driving) sees it cross-shift, starts the run exactly
// once, and the triggered run drives in the same queue-run
// pass. Exactly-once is keyed on the slot: the triggered
// runId is deterministic (schedule + sequence + scheduled
// instant), so a check that crashes after submitting but
// before advancing the stored nextFireAt re-derives the same
// runId, finds the existing run, and starts nothing twice.
//
// Recurring slots are epoch-aligned (like asset partitions):
// --every 1h fires on the hour, whoever created it whenever.
// Slots that pass unchecked are MISSED, never silently
// dropped: the next check fires them oldest-first, one run
// per slot, missed=true in provenance, capped per check with
// the remainder named for the next check. A one-shot timer
// that fires is complete (enabled=false, completedAt set) —
// it can never fire again, and re-enabling a completed
// one-shot is refused named rather than resurrecting it.
//
// This module owns the schedule shape, validation, duration
// parsing, slot math, and the store; Host owns checking /
// firing (it has submit + the queue). Validation refusals
// are ScheduleRefusal, loud and named, before anything is
// written — a schedule with a garbage deadline or pointing
// at a missing workflow would silently never fire, the exact
// failure this slice exists to remove.
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { atomicWriteFile } from "./corruption";
import { DEFAULT_NAMESPACE } from "./namespaces";

/** Max schedules per state dir — a guard against a runaway
 * schedule creator, far above hand-authored use. */
export const MAX_SCHEDULES = 256;

/** Max due slots one check fires per schedule. A backlog past
 * the cap fires the oldest cap slots and names the remainder
 * for the next check — never an unbounded submit storm after
 * a long downtime. */
export const MAX_DUE_SLOTS_PER_CHECK = 256;

/** Recurring interval bounds: at least a second (sub-second
 * slots are a submit storm, not a schedule), at most 31 days
 * (a slower cadence is a one-shot timer, re-armed by hand). */
export const MIN_EVERY_MS = 1000;
export const MAX_EVERY_MS = 31 * 24 * 60 * 60 * 1000;

/** One-shot horizon: a timer more than a year out is a typo
 * (a wrong year in --at), refused named at creation. */
export const MAX_TIMER_MS = 366 * 24 * 60 * 60 * 1000;

export class ScheduleRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ScheduleRefusal";
  }
}

/** One persisted schedule definition + its firing state. */
export interface Schedule {
  /** Unique schedule name within its namespace (the handle
   * list/check use). */
  name: string;
  /** Owning namespace (slice 20): only that namespace's
   * checks fire it and the triggered run lands in it.
   * Absent = default (pre-slice-20 schedules). */
  namespace?: string;
  /** "once" = durable one-shot timer; "every" = recurring. */
  kind: "once" | "every";
  /** The workflow a firing starts (resolved). */
  workflowPath: string;
  /** Input for triggered runs, with {{schedule}} / {{kind}} /
   * {{scheduledFor}} / {{firedAt}} / {{seq}} / {{missed}}
   * placeholders substituted in string values at fire time. */
  input?: unknown;
  /** Adapter for triggered runs. Absent = the checking host's
   * adapter. */
  adapter?: string;
  /** Owner recorded on triggered runs. Absent = none. */
  owner?: string;
  /** Keep triggered runs past GC. */
  keep?: boolean;
  /** Recurring interval in ms (--every). Present exactly when
   * kind is "every". */
  everyMs?: number;
  enabled: boolean;
  createdAt: string;
  /** The next instant this schedule fires (ISO). For "once"
   * the deadline; for "every" the next epoch-aligned slot.
   * Advanced ONLY after that slot's run exists, so a failed
   * firing retries on the next check instead of being lost. */
  nextFireAt: string;
  /** Firings accounted for so far — the sequence the next
   * firing's deterministic runId carries (fireCount + 1). */
  fireCount: number;
  lastFiredAt?: string;
  /** The slot the most recent firing was scheduled for. */
  lastScheduledFor?: string;
  lastTriggeredRunId?: string;
  lastCheckedAt?: string;
  /** One-shot only: set when the timer fired. A completed
   * timer never fires again and refuses re-enable named. */
  completedAt?: string;
  /** The most recent check failure, named. Cleared on a clean
   * check. A failure never advances nextFireAt past the
   * failed slot — it retries. */
  lastError?: string;
}

/** Provenance recorded on a schedule-triggered queue entry. */
export interface ScheduleProvenance {
  schedule: string;
  kind: "once" | "every";
  /** The instant this firing was scheduled for (ISO) — the
   * deadline / slot, not when the check happened to run. */
  scheduledFor: string;
  /** Firing sequence (1-based) on this schedule. */
  seq: number;
  /** True when the slot was already past when a check fired
   * it (downtime / disabled / nobody checked) — the firing
   * is late, named as such, never presented as on time. For
   * "every", a slot is missed when the NEXT slot has also
   * arrived; for "once", when fired after the deadline. */
  missed: boolean;
}

export function schedulesPath(stateDir: string): string {
  return path.join(stateDir, "schedules.json");
}

const NAME_RE = /^[A-Za-z][A-Za-z0-9_-]*$/;
const PLACEHOLDERS = [
  "schedule",
  "kind",
  "scheduledFor",
  "firedAt",
  "seq",
  "missed",
] as const;

function refuse(msg: string): never {
  throw new ScheduleRefusal(`schedule refused: ${msg} — nothing written`);
}

/** Parse a duration: <n>s|m|h|d (e.g. 30s, 15m, 1h, 1d).
 * Anything else refuses named — a garbage duration must
 * never become a deadline nobody can name. Bounds are the
 * caller's (every vs in have different ceilings). */
export function parseScheduleDuration(
  flag: string,
  raw: string,
  minMs: number,
  maxMs: number,
): number {
  const m = /^([0-9]+)(s|m|h|d)$/.exec(raw.trim());
  if (!m) {
    refuse(`${flag} ${JSON.stringify(raw)} is not a duration like 30s, 15m, 1h, 1d`);
  }
  const mult = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[m![2] as "s" | "m" | "h" | "d"];
  const ms = Number(m![1]) * mult;
  if (!Number.isSafeInteger(ms) || ms < minMs || ms > maxMs) {
    refuse(
      `${flag} ${JSON.stringify(raw)} is ${ms}ms — must be between ${minMs}ms and ${maxMs}ms`,
    );
  }
  return ms;
}

/** The first epoch-aligned slot strictly after `ms` for an
 * interval: --every 1h created at 10:20 first fires 11:00,
 * never retro-fires the 10:00 slot that predates it. */
export function nextSlotMs(ms: number, everyMs: number): number {
  return (Math.floor(ms / everyMs) + 1) * everyMs;
}

/** Validate the placeholders in a schedule input: only the
 * named six, so a typo'd {{schedul}} refuses at creation
 * instead of reaching the triggered workflow as literal
 * text. */
export function validateScheduleInput(input: unknown): void {
  const walk = (v: unknown): void => {
    if (typeof v === "string") {
      for (const m of v.matchAll(/\{\{([^}]*)\}\}/g)) {
        if (!(PLACEHOLDERS as readonly string[]).includes(m[1])) {
          refuse(
            `input placeholder {{${m[1]}}} is not one of ${PLACEHOLDERS.map((p) => `{{${p}}}`).join(", ")}`,
          );
        }
      }
      if (v.includes("{{") && !/\{\{[^}]*\}\}/.test(v)) {
        refuse(`input string ${JSON.stringify(v)} has an unclosed {{ placeholder`);
      }
    } else if (Array.isArray(v)) {
      v.forEach(walk);
    } else if (v !== null && typeof v === "object") {
      Object.values(v as Record<string, unknown>).forEach(walk);
    }
  };
  walk(input);
}

/** Substitute schedule placeholders in an input (deep copy;
 * the stored input is never mutated). */
export function substituteScheduleInput(
  input: unknown,
  ctx: {
    schedule: string;
    kind: string;
    scheduledFor: string;
    firedAt: string;
    seq: string;
    missed: string;
  },
): unknown {
  if (typeof input === "string") {
    return input
      .replaceAll("{{schedule}}", ctx.schedule)
      .replaceAll("{{kind}}", ctx.kind)
      .replaceAll("{{scheduledFor}}", ctx.scheduledFor)
      .replaceAll("{{firedAt}}", ctx.firedAt)
      .replaceAll("{{seq}}", ctx.seq)
      .replaceAll("{{missed}}", ctx.missed);
  }
  if (Array.isArray(input)) return input.map((v) => substituteScheduleInput(v, ctx));
  if (input !== null && typeof input === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
      out[k] = substituteScheduleInput(v, ctx);
    }
    return out;
  }
  return input;
}

/** The deterministic runId for one firing: schedule +
 * sequence + a hash of the scheduled instant. The same
 * unaccounted slot re-derived after a crash names the same
 * run (exactly-once); the next slot carries the next
 * sequence and is a fresh run. */
export function scheduleRunId(
  name: string,
  seq: number,
  scheduledFor: string,
  namespace: string = DEFAULT_NAMESPACE,
): string {
  // Slice 20: non-default namespaces join the identity;
  // default keeps the pre-slice-20 id byte-identical.
  const hash = crypto
    .createHash("sha256")
    .update(JSON.stringify(namespace === DEFAULT_NAMESPACE
      ? [name, seq, scheduledFor]
      : [namespace, name, seq, scheduledFor]))
    .digest("hex")
    .slice(0, 12);
  return namespace === DEFAULT_NAMESPACE
    ? `schedule-${name}-${seq}-${hash}`
    : `schedule-${namespace}-${name}-${seq}-${hash}`;
}

/** Validate a new schedule's fields (everything except name
 * uniqueness, which needs the store). Exactly one timing
 * form — --at, --in, or --every: none means it would never
 * fire, two means the author disagrees with themselves;
 * both refuse named. The workflow must exist at creation: a
 * schedule pointing at a missing workflow would fail every
 * firing. A past --at refuses named (it would fire on the
 * next check, almost certainly a typo'd date — use --in for
 * "soon"); `nowMs` is injectable for tests. */
export function validateSchedule(
  input: {
    name: string;
    workflowPath: string;
    input?: unknown;
    adapter?: string;
    owner?: string;
    keep?: boolean;
    at?: string;
    in?: string;
    every?: string;
  },
  nowMs: number = Date.now(),
): Omit<Schedule, "enabled" | "createdAt" | "fireCount"> {
  if (typeof input.name !== "string" || !NAME_RE.test(input.name) || input.name.length > 64) {
    refuse(`schedule name ${JSON.stringify(input.name)} must match ${NAME_RE} and be at most 64 chars`);
  }
  if (typeof input.workflowPath !== "string" || input.workflowPath.trim().length === 0) {
    refuse(`--run needs the workflow path a firing starts`);
  }
  const workflowPath = path.resolve(input.workflowPath);
  if (!fs.existsSync(workflowPath) || !fs.statSync(workflowPath).isFile()) {
    refuse(`--run workflow ${input.workflowPath} does not exist (resolved ${workflowPath})`);
  }
  for (const [flag, value] of [
    ["--adapter", input.adapter],
    ["--owner", input.owner],
  ] as const) {
    if (value !== undefined && (typeof value !== "string" || value.trim().length === 0 || /[\u0000-\u001f\u007f]/.test(value))) {
      refuse(`${flag} must be a non-empty string without control characters (got ${JSON.stringify(value)})`);
    }
  }
  if (input.input !== undefined) {
    try {
      JSON.stringify(input.input);
    } catch {
      refuse(`--input is not JSON-clean`);
    }
    validateScheduleInput(input.input);
  }
  const forms = [
    input.at !== undefined ? "--at" : null,
    input.in !== undefined ? "--in" : null,
    input.every !== undefined ? "--every" : null,
  ].filter((f): f is string => f !== null);
  if (forms.length === 0) {
    refuse(`add needs exactly one timing: --at <ISO> or --in <duration> (one-shot timer) or --every <duration> (recurring)`);
  }
  if (forms.length > 1) {
    refuse(`${forms.join(" and ")} conflict: give exactly one timing (--at, --in, or --every)`);
  }
  const base = {
    name: input.name,
    workflowPath,
    ...(input.input !== undefined ? { input: input.input } : {}),
    ...(input.adapter !== undefined ? { adapter: input.adapter } : {}),
    ...(input.owner !== undefined ? { owner: input.owner } : {}),
    ...(input.keep ? { keep: true } : {}),
  };
  if (input.every !== undefined) {
    const everyMs = parseScheduleDuration("--every", input.every, MIN_EVERY_MS, MAX_EVERY_MS);
    return {
      ...base,
      kind: "every" as const,
      everyMs,
      nextFireAt: new Date(nextSlotMs(nowMs, everyMs)).toISOString(),
    };
  }
  if (input.in !== undefined) {
    const inMs = parseScheduleDuration("--in", input.in, MIN_EVERY_MS, MAX_TIMER_MS);
    return {
      ...base,
      kind: "once" as const,
      nextFireAt: new Date(nowMs + inMs).toISOString(),
    };
  }
  const atMs = Date.parse(input.at!);
  if (!Number.isFinite(atMs)) {
    refuse(`--at ${JSON.stringify(input.at)} is not an ISO instant`);
  }
  if (atMs <= nowMs) {
    refuse(
      `--at ${new Date(atMs).toISOString()} is not in the future (now ${new Date(nowMs).toISOString()}) — a past deadline would fire on the next check; use --in for "soon"`,
    );
  }
  if (atMs - nowMs > MAX_TIMER_MS) {
    refuse(
      `--at ${new Date(atMs).toISOString()} is more than ${MAX_TIMER_MS}ms (366d) out — refusing a likely typo'd year`,
    );
  }
  return {
    ...base,
    kind: "once" as const,
    nextFireAt: new Date(atMs).toISOString(),
  };
}

/** Read the schedule store. Missing file = no schedules. A
 * corrupt or malformed store refuses named (fail closed):
 * silently treating it as empty would drop every timer, and
 * overwriting it on the next add would destroy the record.
 * The drive-time check catches this so a corrupt store never
 * breaks queue driving itself. */
export function readSchedules(stateDir: string): Schedule[] {
  const p = schedulesPath(stateDir);
  if (!fs.existsSync(p)) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(p, "utf8"));
  } catch (e) {
    throw new ScheduleRefusal(
      `schedule store ${p} is corrupt (${e instanceof Error ? e.message : String(e)}) — fix or remove it by hand; refusing to treat it as empty or overwrite it`,
    );
  }
  const schedules = (parsed as { schedules?: unknown })?.schedules;
  if (!Array.isArray(schedules)) {
    throw new ScheduleRefusal(
      `schedule store ${p} is malformed (expected {"schedules":[...]}) — fix or remove it by hand; refusing to treat it as empty or overwrite it`,
    );
  }
  for (const s of schedules as Schedule[]) {
    if (
      !s || typeof s !== "object" || typeof s.name !== "string" ||
      (s.kind !== "once" && s.kind !== "every") ||
      typeof s.workflowPath !== "string" || typeof s.enabled !== "boolean" ||
      typeof s.nextFireAt !== "string" || !Number.isFinite(Date.parse(s.nextFireAt)) ||
      (s.kind === "every" &&
        (typeof s.everyMs !== "number" || s.everyMs < MIN_EVERY_MS || s.everyMs > MAX_EVERY_MS))
    ) {
      throw new ScheduleRefusal(
        `schedule store ${p} holds a malformed schedule (${JSON.stringify(s)?.slice(0, 160)}) — fix or remove it by hand; refusing to check or overwrite it`,
      );
    }
    if (typeof s.fireCount !== "number") s.fireCount = 0;
  }
  return schedules as Schedule[];
}

export function writeSchedules(stateDir: string, schedules: Schedule[]): void {
  fs.mkdirSync(stateDir, { recursive: true });
  atomicWriteFile(schedulesPath(stateDir), JSON.stringify({ schedules }, null, 2) + "\n");
}
