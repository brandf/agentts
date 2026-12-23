// automations — event-bus automation rules (backlog slice 11).
//
// A rule says: when a run lifecycle event fires (the host's
// notifyEvent choke point — run-submitted, workflow-completed /
// "done", workflow-failed, gate-held, gate-answered,
// cost-budget-parked, timer-fired, run-cancelled), start another
// workflow run. The event IS the trigger: firing happens
// synchronously inside notifyEvent in whichever process emitted
// the event (submit CLI, queue driver, worker server's driver
// Host), so no agent polls queue/result waiting to chain the next
// action, and no tick timeout bounds the chain latency.
//
// Rules persist in <stateDir>/automations.json (atomic write), so
// a rule created in one process fires in a later process that
// drives the source run to done — cross-shift by construction.
// A rule only fires on events emitted AFTER it exists: creating a
// rule for an already-done run does not retro-fire (that would be
// a replay, not an event).
//
// Exactly-once per event: the triggered runId is deterministic
// (rule + event + source run + trap), so a duplicate delivery of
// the same event finds the existing triggered run and starts
// nothing. Chains are depth-capped (MAX_AUTOMATION_DEPTH): a rule
// whose action's completion re-triggers itself (directly or
// through other rules) stops named at the cap instead of looping
// forever. Provenance rides the triggered queue entry
// (QueueEntry.automation), so query/list readers see which rule,
// event, and source run started it.
//
// This module owns the rule shape, validation, and store; Host
// owns firing (it has submit + the queue). Validation refusals
// are AutomationRefusal, loud and named, before anything is
// written — a garbage rule that silently never fires is the exact
// failure automations exist to remove.
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { atomicWriteFile } from "./corruption";
import { DEFAULT_NAMESPACE } from "./namespaces";
import type { SystemEventType } from "./worker-protocol";

/** Lifecycle events a rule may trigger on: the subset the Host
 * emits through notifyEvent. Worker-pool events (job-completed,
 * lease-expired, …) are emitted by the worker server, not the
 * host lifecycle, and are refused named at rule creation rather
 * than accepted as rules that would never fire. */
export const AUTOMATION_EVENTS = [
  "run-submitted",
  "workflow-completed",
  "workflow-failed",
  "gate-held",
  "gate-answered",
  "cost-budget-parked",
  "heartbeat-timeout-parked",
  "timer-fired",
  "run-cancelled",
  "deadline-forecast",
] as const;
export type AutomationEvent = (typeof AUTOMATION_EVENTS)[number];

/** Plain-words aliases accepted at rule creation, stored as the
 * canonical event. "done" is the headline case: the done event
 * starts the rule. */
export const AUTOMATION_EVENT_ALIASES: Record<string, AutomationEvent> = {
  submitted: "run-submitted",
  done: "workflow-completed",
  completed: "workflow-completed",
  failed: "workflow-failed",
  held: "gate-held",
  answered: "gate-answered",
  parked: "cost-budget-parked",
  heartbeat: "heartbeat-timeout-parked",
  cancelled: "run-cancelled",
  deadline: "deadline-forecast",
};

/** Max automation chain depth: a triggered run carries depth
 * sourceDepth+1 (a hand-submitted run is depth 0); an event from
 * a run already at the cap fires nothing, named in the source
 * journal. 8 is far past any hand-authored chain (done -> review
 * -> land -> report is 3) and bounds a self-triggering rule to 8
 * runs, never an unbounded loop. */
export const MAX_AUTOMATION_DEPTH = 8;

/** Max rules per state dir — a guard against a runaway rule
 * creator, far above hand-authored use. */
export const MAX_AUTOMATION_RULES = 256;

export class AutomationRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AutomationRefusal";
  }
}

/** One persisted automation rule. */
export interface AutomationRule {
  /** Unique rule name within its namespace (the handle
   * list/remove/enable use). */
  name: string;
  /** Owning namespace (slice 20): the rule fires only for
   * source runs in this namespace and the triggered run
   * lands in it. Absent = default (pre-slice-20 rules). */
  namespace?: string;
  /** Canonical lifecycle event that triggers the rule. */
  on: AutomationEvent;
  /** Only fire for this source runId (exact). Absent = any run. */
  matchRunId?: string;
  /** Only fire when the source workflow path (resolved) or its
   * basename equals this. Absent = any workflow. */
  matchWorkflow?: string;
  /** The workflow the rule starts (resolved absolute path). */
  workflowPath: string;
  /** Input for the triggered run, with {{runId}} / {{event}} /
   * {{workflow}} / {{status}} placeholders substituted in string
   * values at fire time. Absent = the workflow takes no input
   * (or refuses named at fire time if it requires one). */
  input?: unknown;
  /** Adapter for the triggered run. Absent = inherit the source
   * run's adapter (the chain stays on the model that ran it). */
  adapter?: string;
  /** Keep triggered runs past GC. */
  keep?: boolean;
  enabled: boolean;
  createdAt: string;
  /** Successful firings (a duplicate delivery is not a firing). */
  fireCount: number;
  lastFiredAt?: string;
  /** The most recent triggered runId. */
  lastTriggeredRunId?: string;
  /** The most recent firing failure, named. Cleared on success.
   * A firing failure never fails the source run — the event is
   * already durable — but it is never silent either: it lands
   * here and in the source run's journal. */
  lastError?: string;
}

/** Provenance recorded on a triggered queue entry. */
export interface AutomationProvenance {
  rule: string;
  event: AutomationEvent;
  sourceRunId: string;
  /** Chain depth of THIS run (1 for a rule fired by a
   * hand-submitted run). */
  depth: number;
}

export function automationsPath(stateDir: string): string {
  return path.join(stateDir, "automations.json");
}

const NAME_RE = /^[A-Za-z][A-Za-z0-9_-]*$/;
const PLACEHOLDERS = ["runId", "event", "workflow", "status"] as const;

function refuse(msg: string): never {
  throw new AutomationRefusal(`automation refused: ${msg} — nothing written`);
}

/** Resolve an event name (canonical or alias) or refuse named,
 * listing what is accepted — an unknown event must never become
 * a rule that silently never fires. */
export function validateAutomationEvent(raw: string | undefined): AutomationEvent {
  if (raw === undefined || raw.trim().length === 0) {
    refuse(`--on needs an event (${AUTOMATION_EVENTS.join(", ")}; aliases: ${Object.keys(AUTOMATION_EVENT_ALIASES).join(", ")})`);
  }
  const key = raw!.trim();
  if ((AUTOMATION_EVENTS as readonly string[]).includes(key)) return key as AutomationEvent;
  const alias = AUTOMATION_EVENT_ALIASES[key];
  if (alias) return alias;
  refuse(
    `unknown event ${JSON.stringify(raw)} — lifecycle events are ${AUTOMATION_EVENTS.join(", ")} ` +
      `(aliases: ${Object.entries(AUTOMATION_EVENT_ALIASES).map(([a, c]) => `${a}=${c}`).join(", ")}); ` +
      `worker-pool events (job-completed, lease-expired, …) do not trigger automations`,
  );
}

/** Validate the placeholders in a rule input: only the named
 * four, so a typo'd {{runid}} refuses at creation instead of
 * reaching the triggered workflow as literal text. */
export function validateAutomationInput(input: unknown): void {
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

/** Substitute event placeholders in a rule input (deep copy;
 * the stored rule input is never mutated). */
export function substituteAutomationInput(
  input: unknown,
  ctx: { runId: string; event: string; workflow: string; status: string },
): unknown {
  if (typeof input === "string") {
    return input
      .replaceAll("{{runId}}", ctx.runId)
      .replaceAll("{{event}}", ctx.event)
      .replaceAll("{{workflow}}", ctx.workflow)
      .replaceAll("{{status}}", ctx.status);
  }
  if (Array.isArray(input)) return input.map((v) => substituteAutomationInput(v, ctx));
  if (input !== null && typeof input === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
      out[k] = substituteAutomationInput(v, ctx);
    }
    return out;
  }
  return input;
}

/** The deterministic triggered runId for one event delivery:
 * rule + source run, readable, plus a hash suffix over the full
 * event identity (rule, event, source run, trap) so distinct
 * events that sanitize to the same readable form never collide,
 * and a duplicate delivery of the SAME event always names the
 * same run (the exactly-once key). */
export function automationRunId(
  rule: string,
  event: AutomationEvent,
  sourceRunId: string,
  trapId?: string,
  namespace: string = DEFAULT_NAMESPACE,
): string {
  // Slice 20: a non-default namespace joins the identity
  // (the same rule name in two projects is two rules);
  // default keeps the pre-slice-20 id byte-identical.
  const hash = crypto
    .createHash("sha256")
    .update(JSON.stringify(namespace === DEFAULT_NAMESPACE
      ? [rule, event, sourceRunId, trapId ?? null]
      : [namespace, rule, event, sourceRunId, trapId ?? null]))
    .digest("hex")
    .slice(0, 12);
  const readable = (namespace === DEFAULT_NAMESPACE
    ? `auto-${rule}-${sourceRunId}`
    : `auto-${namespace}-${rule}-${sourceRunId}`).replace(/[^A-Za-z0-9_-]+/g, "-").slice(0, 96);
  return `${readable}-${hash}`;
}

/** Validate a new rule's fields (everything except name
 * uniqueness, which needs the store). Returns the normalized
 * rule fields. The action workflow must exist at creation: a
 * rule pointing at a missing file would fail every firing. */
export function validateAutomationRule(input: {
  name: string;
  on: string;
  workflowPath: string;
  matchRunId?: string;
  matchWorkflow?: string;
  input?: unknown;
  adapter?: string;
  keep?: boolean;
}): Omit<AutomationRule, "enabled" | "createdAt" | "fireCount"> {
  if (typeof input.name !== "string" || !NAME_RE.test(input.name) || input.name.length > 64) {
    refuse(`rule name ${JSON.stringify(input.name)} must match ${NAME_RE} and be at most 64 chars`);
  }
  const on = validateAutomationEvent(input.on);
  if (typeof input.workflowPath !== "string" || input.workflowPath.trim().length === 0) {
    refuse(`--run needs the workflow path the rule starts`);
  }
  const workflowPath = path.resolve(input.workflowPath);
  if (!fs.existsSync(workflowPath) || !fs.statSync(workflowPath).isFile()) {
    refuse(`--run workflow ${input.workflowPath} does not exist (resolved ${workflowPath})`);
  }
  for (const [flag, value] of [
    ["--match-run-id", input.matchRunId],
    ["--match-workflow", input.matchWorkflow],
    ["--adapter", input.adapter],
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
    validateAutomationInput(input.input);
  }
  return {
    name: input.name,
    on,
    ...(input.matchRunId !== undefined ? { matchRunId: input.matchRunId } : {}),
    ...(input.matchWorkflow !== undefined ? { matchWorkflow: input.matchWorkflow } : {}),
    workflowPath,
    ...(input.input !== undefined ? { input: input.input } : {}),
    ...(input.adapter !== undefined ? { adapter: input.adapter } : {}),
    ...(input.keep ? { keep: true } : {}),
  };
}

/** Read the rule store. Missing file = no rules. A corrupt or
 * malformed store refuses named (fail closed): silently treating
 * it as empty would drop every rule, and overwriting it on the
 * next add would destroy the record. The caller that fires on
 * events catches this so a corrupt store never breaks the
 * lifecycle event itself. */
export function readAutomations(stateDir: string): AutomationRule[] {
  const p = automationsPath(stateDir);
  if (!fs.existsSync(p)) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(p, "utf8"));
  } catch (e) {
    throw new AutomationRefusal(
      `automation store ${p} is corrupt (${e instanceof Error ? e.message : String(e)}) — fix or remove it by hand; refusing to treat it as empty or overwrite it`,
    );
  }
  const rules = (parsed as { rules?: unknown })?.rules;
  if (!Array.isArray(rules)) {
    throw new AutomationRefusal(
      `automation store ${p} is malformed (expected {"rules":[...]}) — fix or remove it by hand; refusing to treat it as empty or overwrite it`,
    );
  }
  for (const r of rules as AutomationRule[]) {
    if (
      !r || typeof r !== "object" || typeof r.name !== "string" ||
      !(AUTOMATION_EVENTS as readonly string[]).includes(r.on) ||
      typeof r.workflowPath !== "string" || typeof r.enabled !== "boolean"
    ) {
      throw new AutomationRefusal(
        `automation store ${p} holds a malformed rule (${JSON.stringify(r)?.slice(0, 160)}) — fix or remove it by hand; refusing to fire or overwrite it`,
      );
    }
    if (typeof r.fireCount !== "number") r.fireCount = 0;
  }
  return rules as AutomationRule[];
}

export function writeAutomations(stateDir: string, rules: AutomationRule[]): void {
  fs.mkdirSync(stateDir, { recursive: true });
  atomicWriteFile(automationsPath(stateDir), JSON.stringify({ rules }, null, 2) + "\n");
}

/** Does this rule fire for this event delivery? Match filters
 * are exact: matchRunId on the source run, matchWorkflow on the
 * source workflow's resolved path or basename. */
export function automationMatches(
  rule: AutomationRule,
  event: SystemEventType,
  source: { runId?: string; workflowPath?: string | null },
): boolean {
  if (!rule.enabled || rule.on !== event) return false;
  if (rule.matchRunId !== undefined && rule.matchRunId !== source.runId) return false;
  if (rule.matchWorkflow !== undefined) {
    const wp = source.workflowPath ? path.resolve(source.workflowPath) : null;
    if (wp === null) return false;
    if (rule.matchWorkflow !== wp && rule.matchWorkflow !== path.basename(wp)) return false;
  }
  return true;
}
