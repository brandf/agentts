// slot-resolution — role-targeted traps: the slot → role → session
// two-hop resolution (the implementation brief for role-targeted
// traps; parent BRA-216; filing "Unfiled: role-targeted traps — a
// trap names a role, the runtime resolves it to a session (High)").
//
// SETTLED HEADER (the builder settles the exact files here — the
// brief leaves each of these to the header):
//
// 1. Slot→role binding location: run-input overrides
//    (`slotBindings` on the /enqueue body / the coordinator run
//    input), with the fleet's standard slot→role map below
//    (STANDARD_SLOT_ROLE_MAP) as the default. When a workflow runs,
//    slots are renamed via overrides so the workflow targets the
//    roles this fleet actually uses, even if the library workflow
//    uses different slot names.
// 2. Standard map: handler slots → the six lead roles + the
//    Director. A slot name is `<role>-handler` for the role it
//    targets; the map is the fleet's standard binding, not a
//    per-workflow choice.
// 3. Roster file: `<stateDir>/lead-roster.json` — the worker
//    server's state dir, read by the enqueue path at /enqueue time.
//    Schema: `[{lead, chat_id}]` — the fleet's existing
//    lead-roster.json schema (the same shape daily-brief's
//    validateRoster validates workflow-side; the two validators
//    describe one schema and must stay in agreement on it).
// 4. Enqueue-path resolution call: POST /enqueue in
//    src/agentts-worker.ts (`enqueue(body)`), when `body.targetSlot`
//    is present. Resolution runs before the job is created — an
//    unbound slot, a missing roster entry, or a dead session
//    refuses at launch (fail fast), never queued into the void.
// 5. Boot-step roster write: `writeRosterEntry` below (upsert by
//    lead, temp + rename). It lives in each role's loop boot step
//    (the lead-loop's pattern — the loop writes its liveness on
//    boot; the roster write is the same shape); the call site in
//    the lead-loop skeleton is loop work that lands with the loops,
//    and this module is the callable it calls. A boot re-writes its
//    entry, so the roster is self-healing on boot.
// 6. Coordinator home: the coordinator is a library workflow file
//    (`workflows/library/coordinator.ts`, entry `driveCoordinator`)
//    driven through the CLI on direct like the other library
//    workflows. The coordinator SESSION is a Director-owned
//    long-lived looping sub-agent (the BRA-213 pattern — a
//    registered worker with ownerSession = the Director session,
//    long-polling get-job for coordinator jobs). The workflow file
//    is the driver's logic; the session is the owner. The Director
//    never owns the workflow and never long-polls (both settled).
// 7. Roster-staleness watch: Fleet Ops' alarm check (the existing
//    cron job, one 30-minute cycle) runs `detectStaleRosterEntries`
//    over the roster against the live sessions. Bound: a stale
//    entry is detected within one cycle (30 minutes). Repair: the
//    affected lead's boot step re-writes its entry (self-healing
//    on boot); meanwhile the enqueue live check refuses delivery
//    to a dead session, so no trap is ever delivered to one.
// 8. Coordinator-death watch: the Director's loop, as a job, reads
//    the coordinator liveness file
//    (`<stateDir>/liveness/coordinator.json`, written by the
//    coordinator on every drive run) and applies
//    `coordinatorNeedsReplacement`. Bound: death detected and a
//    replacement coordinator started within
//    COORDINATOR_LIVENESS_STALE_MS (5 minutes). The replacement
//    resumes from the incident record; the record's `restartedBy`
//    names the watch job, never the Director session — the Director
//    does not restart it by hand.
// 9. Priority mechanics: a slot-targeted trap defaults to priority
//    2 (high) when the caller supplies no priority; a
//    caller-supplied priority (1–4) wins. The scheduler's
//    effective-priority ordering (priority dominates; the aging
//    starvation guard promotes a waiting job one step per 5 minutes)
//    means an incident trap is never queued behind loop work
//    (default priority 3); loop jobs are deferred, not dropped —
//    they stay queued and are assigned once the incident job
//    completes, and the aging guard bounds the deferral so an
//    incident stream cannot starve the loop indefinitely.
// 10. Authority (Option A, ruled by the Director Nov 22, ~09:22
//     PST): only the coordinator (a Director-owned looping
//     sub-agent) and workflows the Director launched can enqueue
//     slot-targeted traps. The /enqueue body for a slot-targeted
//     trap must carry `slotCaller: "coordinator" |
//     "director-launched"`; anything else (absent or other) is
//     refused, naming the rule. Any other workflow that needs
//     another role's work goes through the coordinator (or the
//     Director).
//
// What this is NOT: not a session directory for humans (the roster
// is runtime configuration the enqueue path resolves); not a role
// directory in the workflow file (a workflow file carries slot
// names, never role names or session IDs — `scanTextForRolesOrSessions`
// below is the assertion the test runs over a generic workflow
// file); not a Director-owned workflow; not a second scheduler
// (the enqueue path and the priority field are the scheduler's —
// this module adds slot resolution on top of them).

import * as fs from "node:fs";
import * as path from "node:path";

/** The roster file's name inside a state dir. */
export const ROSTER_FILENAME = "lead-roster.json";

/** A slot-targeted trap defaults to high priority (Linear scale:
// 1 urgent, 2 high, 3 medium, 4 low) when the caller supplies no
// priority — incident traps outrank the role's loop work. */
export const SLOT_TRAP_DEFAULT_PRIORITY = 2;

/** The coordinator-death bound: a coordinator whose liveness beat
// is older than this is dead, and the Director's loop starts a
// replacement within this bound. */
export const COORDINATOR_LIVENESS_STALE_MS = 5 * 60 * 1000;

/** The roster-staleness bound: one Fleet Ops alarm-check cycle. */
export const ROSTER_WATCH_CYCLE_MS = 30 * 60 * 1000;

/** The only callers allowed to enqueue a slot-targeted trap
// (Option A, Director Nov 22, ~09:22 PST). */
export const SLOT_CALLERS = ["coordinator", "director-launched"] as const;
export type SlotCaller = (typeof SLOT_CALLERS)[number];

/** The Option A rule text — every authority refusal names it. */
export const SLOT_TRAP_AUTHORITY_RULE =
  "slot-targeted traps may only be enqueued by the coordinator or a Director-launched workflow (Option A, Director Nov 22)";

/** The fleet's standard slot→role map (the default when no
// run-input override names the slot). Slot names are
// `<role>-handler` for the role they target. */
export const STANDARD_SLOT_ROLE_MAP: Record<string, string> = {
  "landing-handler": "landing",
  "implementation-handler": "implementation",
  "quality-handler": "quality",
  "program-management-handler": "program-management",
  "fleet-ops-handler": "fleet-ops",
  "knowledge-handler": "knowledge",
  "director-handler": "director",
};

/** The role names a workflow file must never carry (the §D happy
// case asserts a generic workflow file contains zero of these and
// zero session IDs). */
export const FLEET_ROLES: string[] = [
  "landing",
  "implementation",
  "quality",
  "program-management",
  "fleet-ops",
  "knowledge",
  "director",
];

/** One roster entry: a role and the session that currently owns
// it. Same shape as the fleet's lead-roster.json. */
export interface RosterEntry {
  lead: string;
  chat_id: string;
}

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === "string" && v.length > 0;
}

/** Validate the roster file's parsed JSON. Pure — returns the
// roster in file order plus the errors (empty when valid). The
// schema is `[{lead, chat_id}]`; a duplicate lead or a missing
// field is an error, never silently repaired. */
export function validateRoster(value: unknown): { roster: RosterEntry[]; errors: string[] } {
  if (!Array.isArray(value)) return { roster: [], errors: ["role-targeted-traps: roster is not an array"] };
  const errors: string[] = [];
  const roster: RosterEntry[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < value.length; i++) {
    const e = value[i];
    if (!isPlainObject(e)) {
      errors.push("role-targeted-traps: roster entry " + i + " is not an object");
      continue;
    }
    if (!isNonEmptyString(e.lead)) {
      errors.push("role-targeted-traps: roster entry " + i + " has no lead string");
      continue;
    }
    if (!isNonEmptyString(e.chat_id)) {
      errors.push("role-targeted-traps: roster entry " + i + " has no chat_id string");
      continue;
    }
    if (seen.has(e.lead)) {
      errors.push("role-targeted-traps: roster lists lead " + JSON.stringify(e.lead) + " twice");
      continue;
    }
    seen.add(e.lead);
    roster.push({ lead: e.lead, chat_id: e.chat_id });
  }
  return { roster, errors };
}

/** The roster file's path inside a state dir. */
export function rosterPath(stateDir: string): string {
  return path.join(stateDir, ROSTER_FILENAME);
}

/** Read + validate the roster from a state dir. Pure except the
// read. A missing file is an empty roster with the reason named
// (the enqueue path refuses on it — a fleet with no roster cannot
// resolve a slot); a malformed file is an error, never a guess. */
export function readRoster(stateDir: string): { roster: RosterEntry[]; errors: string[] } {
  const p = rosterPath(stateDir);
  let text: string;
  try {
    text = fs.readFileSync(p, "utf8");
  } catch {
    return { roster: [], errors: ["role-targeted-traps: no roster file at " + p] };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { roster: [], errors: ["role-targeted-traps: roster file " + p + " is not valid JSON"] };
  }
  return validateRoster(parsed);
}

/** The boot step's roster write: upsert this role's session into
// the roster (a reboot re-writes its entry, so the roster is
// self-healing on boot). Atomic: temp file + rename, so a crash
// never leaves a half-written roster. A missing roster file is
// created with this one entry. Throws on any failure, naming it. */
export function writeRosterEntry(stateDir: string, lead: string, chatId: string): RosterEntry[] {
  if (!isNonEmptyString(lead)) throw new Error("role-targeted-traps: writeRosterEntry requires a non-empty lead");
  if (!isNonEmptyString(chatId)) throw new Error("role-targeted-traps: writeRosterEntry requires a non-empty chatId");
  fs.mkdirSync(stateDir, { recursive: true });
  const p = rosterPath(stateDir);
  const { roster, errors } = readRoster(stateDir);
  // A missing file is fine (first boot creates it); a malformed
  // file is not — refuse rather than overwrite a corrupt roster.
  if (errors.length > 0 && !errors[0].startsWith("role-targeted-traps: no roster file")) {
    throw new Error("role-targeted-traps: refusing to write a corrupt roster: " + errors.join("; "));
  }
  const next = roster.filter((e) => e.lead !== lead);
  next.push({ lead, chat_id: chatId });
  next.sort((a, b) => (a.lead < b.lead ? -1 : a.lead > b.lead ? 1 : 0));
  const tmp = p + ".tmp-" + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, p);
  return next;
}

/** Validate run-input slot→role overrides. Pure — returns the
// errors (empty when valid). The field is `slotBindings` and every
// error names it. */
export function validateSlotBindings(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!isPlainObject(value)) {
    return ["role-targeted-traps: slotBindings must be an object mapping slot names to role names"];
  }
  const errors: string[] = [];
  for (const [slot, role] of Object.entries(value)) {
    if (!isNonEmptyString(role)) {
      errors.push("role-targeted-traps: slotBindings " + JSON.stringify(slot) + " must map to a non-empty role name string");
    }
  }
  return errors;
}

/** First hop: slot → role. A run-input override wins; the fleet's
// standard map is the default. Returns the role, or an error
// naming the unbound slot (fail fast at launch). */
export function resolveSlotToRole(
  slot: string,
  overrides?: Record<string, string>,
): { role: string } | { error: string } {
  const override = overrides?.[slot];
  if (isNonEmptyString(override)) return { role: override };
  const standard = STANDARD_SLOT_ROLE_MAP[slot];
  if (isNonEmptyString(standard)) return { role: standard };
  return {
    error:
      "role-targeted-traps: unbound slot " + JSON.stringify(slot) +
      " — no slot→role binding covers it (neither a run-input override nor the standard slot→role map); refusing at launch (fail fast)",
  };
}

/** Second hop: role → session, from the roster. Returns the
// session, or an error naming the role and the roster. */
export function resolveRoleToSession(
  roster: RosterEntry[],
  role: string,
): { session: string } | { error: string } {
  const entry = roster.find((e) => e.lead === role);
  if (!entry) {
    return {
      error:
        "role-targeted-traps: role " + JSON.stringify(role) +
        " has no session in the roster; refusing at enqueue",
    };
  }
  return { session: entry.chat_id };
}

/** Live sessions from the worker registry: a session is live when
// it owns at least one worker whose derived status is alive or
// idle. A closed or dead worker does not keep its session live —
// that is the staleness the enqueue live check catches. */
export function liveSessionsFromRegistry(
  entries: { ownerSession: string | null; status: string }[],
): Set<string> {
  const live = new Set<string>();
  for (const e of entries) {
    if (e.ownerSession && (e.status === "alive" || e.status === "idle")) live.add(e.ownerSession);
  }
  return live;
}

/** Both hops plus the live check: slot → role → session, refusing
// loudly at each failure. Returns the role + session, or the error
// (already worded for the caller). */
export function resolveSlotToSession(
  slot: string,
  overrides: Record<string, string> | undefined,
  roster: RosterEntry[],
  liveSessions: Set<string>,
): { role: string; session: string } | { error: string } {
  const hop1 = resolveSlotToRole(slot, overrides);
  if ("error" in hop1) return hop1;
  const hop2 = resolveRoleToSession(roster, hop1.role);
  if ("error" in hop2) {
    return {
      error:
        "role-targeted-traps: slot " + JSON.stringify(slot) + " binds to role " + JSON.stringify(hop1.role) +
        " but " + hop2.error.slice("role-targeted-traps: ".length),
    };
  }
  if (!liveSessions.has(hop2.session)) {
    return {
      error:
        "role-targeted-traps: session " + JSON.stringify(hop2.session) + " for role " + JSON.stringify(hop1.role) +
        " (slot " + JSON.stringify(slot) + ") is not live (no alive/idle worker owned by it); refusing at enqueue",
    };
  }
  return { role: hop1.role, session: hop2.session };
}

/** Validate the slot-trap caller (Option A). Returns the error, or
// null when the caller is authorized. */
export function slotCallerError(caller: unknown): string | null {
  if (caller === "coordinator" || caller === "director-launched") return null;
  return (
    "role-targeted-traps: " + SLOT_TRAP_AUTHORITY_RULE +
    " — caller " + JSON.stringify(caller ?? null) + " is not authorized"
  );
}

/** The roster-staleness watch (Fleet Ops' alarm check, one
// 30-minute cycle): every roster entry whose session is not live.
// Pure — the watch job reads the roster + the live sessions and
// acts on the result; the repair is the affected lead's boot
// re-write (self-healing), never a hand edit. */
export function detectStaleRosterEntries(
  roster: RosterEntry[],
  liveSessions: Set<string>,
): RosterEntry[] {
  return roster.filter((e) => !liveSessions.has(e.chat_id));
}

/** The coordinator-death watch (the Director's loop, as a job):
// true when the coordinator's liveness beat is older than the
// bound. A liveness record that never beat is not a death (no
// coordinator has started) — it is false, not a replacement. */
export function coordinatorNeedsReplacement(
  liveness: { lastBeatAt: number } | null,
  nowMs: number,
  boundMs: number = COORDINATOR_LIVENESS_STALE_MS,
): boolean {
  if (liveness === null || typeof liveness.lastBeatAt !== "number") return false;
  return nowMs - liveness.lastBeatAt > boundMs;
}

/** Build the coordinator liveness record the watch reads. Pure. */
export function buildCoordinatorLiveness(
  coordinatorId: string,
  startedAt: number,
  beatAt: number,
): { coordinatorId: string; startedAt: number; lastBeatAt: number } {
  return { coordinatorId, startedAt, lastBeatAt: beatAt };
}

/** Scan a workflow file's text for role names and session IDs.
// Role names match as whole words — except as part of a slot name:
// `<role>-handler` IS a slot name, not a role name, so slot names
// are stripped before the role scan (a file naming the slot
// "landing-handler" does not name the role "landing"). Session IDs
// match the UUID shape the roster carries. A generic workflow file
// must scan clean on both (zero role names, zero session IDs) — it
// names slots only. */
export function scanTextForRolesOrSessions(
  text: string,
  roles: string[] = FLEET_ROLES,
): { roles: string[]; sessions: string[] } {
  let stripped = text;
  for (const role of roles) {
    stripped = stripped.replace(
      new RegExp(`\\b${role.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-handler\\b`, "g"),
      "",
    );
  }
  const foundRoles: string[] = [];
  for (const role of roles) {
    if (new RegExp(`\\b${role.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(stripped)) foundRoles.push(role);
  }
  const sessions = [...new Set(stripped.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi) ?? [])];
  return { roles: foundRoles, sessions };
}
