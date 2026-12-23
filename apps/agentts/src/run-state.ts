// Run state + state-edit at gate (next-slices slice 5) +
// bound snapshot locals (state-edit snapshot-locals slice).
//
// A workflow publishes its working state with setRunState({...})
// and reads it back with getRunState() (agentts.ts, one
// host-owned "lifecycle" trap, every adapter). While the run is
// HELD — suspended at a human/signal gate, cost-parked, or
// otherwise parked in the inbox — an agent or human edits that
// state before resume (`agentts state edit <runId> '<patch>'`,
// Host.editRunState): the patch is validated, the diff is
// journaled (`state-edited`, before/after per changed key), and
// the resumed workflow observes the edited values — via its
// next getRunState(), and in BOUND SNAPSHOT LOCALS:
// bindRunState({...}) publishes the document and returns a
// locals object (stable identity in the snapshot heap) that
// agentts.ts mirrors in place from the journal document after
// every wrapper trap settles, so `locals.plan` after the gate
// is the edited value with no re-read. The binding is
// journaled (`state-set` with boundLocals: true; the
// `state-edited` event carries it too), so show/query/timeline
// and replay name it. Precise residual: plain copies already
// read into local variables are snapshot values — the snapshot
// format has no name-to-slot map, so no edit reaches those.
// The state document itself is journal-derived (the
// last `state-set` / `state-edited` event carries the full
// document), so it survives process death and driver SIGKILL
// with no extra store to keep in sync.
//
// This module owns the pure shapes: validation, patch
// application, and diffing. Host state (held check, namespace
// scoping, journaling) lives in host.ts.
//
// State is journaled in plaintext, like trap args/results — it
// is a working document, never a secret store. Secret-named
// keys (apiToken, password, client_secret, ...) refuse named
// at every depth, on both the workflow set and the human edit,
// so a credential cannot be parked in the journal by naming it
// honestly; the journal writer additionally masks any secret
// values the run resolved through an environment (slice 18).

/** One run-state value: any JSON value. */
export type RunStateValue =
  | string
  | number
  | boolean
  | null
  | RunStateValue[]
  | { [key: string]: RunStateValue };

/** A run's published state document, by key. */
export type RunState = Record<string, RunStateValue>;

/** An edit patch: a value sets the key, null deletes it. */
export type RunStatePatch = Record<string, RunStateValue>;

/** The journaled diff: only keys that actually changed, each
 * with its before/after (null = absent on that side). */
export type RunStateDiff = Record<
  string,
  { before: RunStateValue; after: RunStateValue }
>;

export const MAX_RUN_STATE_KEYS = 64;
export const MAX_RUN_STATE_BYTES = 32768;
export const MAX_RUN_STATE_DEPTH = 8;
export const MAX_RUN_STATE_STRING = 8192;
export const RUN_STATE_KEY_RE = /^[A-Za-z][A-Za-z0-9_-]*$/;

/** Named refusal for a malformed state document/patch or an
 * edit the run's status does not allow. Nothing is journaled
 * or applied on a refusal. */
export class StateEditRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StateEditRefusal";
  }
}

/** Keys that name a credential: the LAST segment (snake/
 * kebab/camel split) is a secret word, or the last two join
 * to one. So "author", "tokenCount", and "credentialId" pass
 * (a count / an identifier is not a credential) while
 * "apiToken", "client_secret", "password", and "privateKey"
 * refuse. A guard against honest naming, not a proof — the
 * contract is simply: never put a secret in run state. */
const SECRET_KEY_SEGMENTS = new Set([
  "secret",
  "secrets",
  "token",
  "tokens",
  "password",
  "passwd",
  "credential",
  "credentials",
  "auth",
  "apikey",
  "privatekey",
  "accesskey",
]);

export function isSecretStateKey(key: string): boolean {
  const segments = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[-_\s]+/)
    .map((s) => s.toLowerCase())
    .filter(Boolean);
  if (!segments.length) return false;
  if (SECRET_KEY_SEGMENTS.has(segments[segments.length - 1])) return true;
  // "apiKey" splits to [api, key]; the joined tail catches
  // apikey/privatekey/accesskey.
  if (
    segments.length >= 2 &&
    SECRET_KEY_SEGMENTS.has(segments[segments.length - 2] + segments[segments.length - 1])
  ) {
    return true;
  }
  return false;
}

function describe(value: unknown): string {
  const s = JSON.stringify(value) ?? String(value);
  return s.length > 120 ? `${s.slice(0, 117)}...` : s;
}

function validateKey(key: string, what: string, pathLabel: string): void {
  if (key === "__proto__" || key === "constructor" || key === "prototype") {
    throw new StateEditRefusal(
      `${what}: state key ${JSON.stringify(key)}${pathLabel} is refused — prototype keys are never state; nothing journaled or applied`,
    );
  }
  if (isSecretStateKey(key)) {
    throw new StateEditRefusal(
      `${what}: state key ${JSON.stringify(key)}${pathLabel} names a secret — run state is journaled in plaintext and is never a secret store (use an environment secret, slice 18); nothing journaled or applied`,
    );
  }
}

/** Validate one JSON value recursively; returns a clean deep
 * copy (never aliased to the caller's object). Nested object
 * keys get the secret/prototype check but not the top-level
 * key syntax — nested data is the workflow's own shape. */
function validateValue(
  value: unknown,
  what: string,
  pathLabel: string,
  depth: number,
): RunStateValue {
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "string") {
    if (value.length > MAX_RUN_STATE_STRING) {
      throw new StateEditRefusal(
        `${what}: state string at ${pathLabel} is ${value.length} chars (max ${MAX_RUN_STATE_STRING}) — state is a working document, not a payload store; nothing journaled or applied`,
      );
    }
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new StateEditRefusal(
        `${what}: state number at ${pathLabel} must be finite (got ${String(value)}); nothing journaled or applied`,
      );
    }
    return value;
  }
  if (depth > MAX_RUN_STATE_DEPTH) {
    throw new StateEditRefusal(
      `${what}: state at ${pathLabel} nests deeper than ${MAX_RUN_STATE_DEPTH} levels; nothing journaled or applied`,
    );
  }
  if (Array.isArray(value)) {
    return value.map((item, i) =>
      validateValue(item, what, `${pathLabel}[${i}]`, depth + 1),
    );
  }
  if (typeof value === "object") {
    const out: Record<string, RunStateValue> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      validateKey(k, what, ` at ${pathLabel}`);
      out[k] = validateValue(v, what, `${pathLabel}.${k}`, depth + 1);
    }
    return out;
  }
  throw new StateEditRefusal(
    `${what}: state value at ${pathLabel} is ${describe(value)} — state values must be JSON (string, finite number, boolean, null, array, object); nothing journaled or applied`,
  );
}

function checkSize(state: RunState, what: string): void {
  const keys = Object.keys(state).length;
  if (keys > MAX_RUN_STATE_KEYS) {
    throw new StateEditRefusal(
      `${what}: state has ${keys} keys (max ${MAX_RUN_STATE_KEYS}); nothing journaled or applied`,
    );
  }
  const bytes = Buffer.byteLength(JSON.stringify(state), "utf8");
  if (bytes > MAX_RUN_STATE_BYTES) {
    throw new StateEditRefusal(
      `${what}: state serializes to ${bytes} bytes (max ${MAX_RUN_STATE_BYTES}) — state is a working document, not a payload store; nothing journaled or applied`,
    );
  }
}

/** Validate a full state document (setRunState). An empty
 * document is legal (clears the state). Returns a clean copy. */
export function validateRunState(value: unknown, what: string): RunState {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new StateEditRefusal(
      `${what}: state must be a JSON object mapping key to value (got ${describe(value)}); nothing journaled or applied`,
    );
  }
  const out: RunState = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (k.length > 64 || !RUN_STATE_KEY_RE.test(k)) {
      throw new StateEditRefusal(
        `${what}: state key ${JSON.stringify(k)} is invalid — a state key must match ${RUN_STATE_KEY_RE} and be at most 64 chars (e.g. "plan", "attempts", "customer-id"); nothing journaled or applied`,
      );
    }
    validateKey(k, what, "");
    out[k] = validateValue(v, what, k, 1);
  }
  checkSize(out, what);
  return out;
}

/** Validate an edit patch: a non-empty object, null deletes a
 * key, any other JSON value sets it. Returns a clean copy. */
export function validateRunStatePatch(value: unknown, what: string): RunStatePatch {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new StateEditRefusal(
      `${what}: patch must be a JSON object mapping key to value (null deletes a key), got ${describe(value)}; nothing journaled or applied`,
    );
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (!entries.length) {
    throw new StateEditRefusal(
      `${what}: patch {} names no key — set or delete at least one state key; nothing journaled or applied`,
    );
  }
  const out: RunStatePatch = {};
  for (const [k, v] of entries) {
    if (k.length > 64 || !RUN_STATE_KEY_RE.test(k)) {
      throw new StateEditRefusal(
        `${what}: state key ${JSON.stringify(k)} is invalid — a state key must match ${RUN_STATE_KEY_RE} and be at most 64 chars (e.g. "plan", "attempts", "customer-id"); nothing journaled or applied`,
      );
    }
    validateKey(k, what, "");
    out[k] = v === null ? null : validateValue(v, what, k, 1);
  }
  return out;
}

function jsonEqual(a: RunStateValue, b: RunStateValue): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** The diff between two state documents: changed keys only,
 * before/after with null for absent. Key order is sorted so
 * the journaled diff is deterministic. */
export function diffRunState(before: RunState, after: RunState): RunStateDiff {
  const diff: RunStateDiff = {};
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  for (const k of keys) {
    const b = k in before ? before[k] : null;
    const a = k in after ? after[k] : null;
    if (!jsonEqual(b, a)) diff[k] = { before: b, after: a };
  }
  return diff;
}

/** Did this run bind snapshot locals (bindRunState)? Derived
 * from the journal state events: a `state-set` journaled with
 * boundLocals: true. The binding lasts the run's life (the
 * registry lives in the snapshot heap; a later setRunState
 * replaces the document, not the binding), and a fork seeds
 * the state events, so a fork of a bound run is bound. A
 * continue-as-new successor starts unbound until it binds —
 * its carried document has no state-set of its own. Anything
 * malformed in the events reads as unbound, never a throw:
 * this names surfaces, it does not gate the edit (editability
 * is Host.runStateEditability's held check, unchanged). */
export function boundLocalsFromStateEvents(events: unknown[]): boolean {
  return events.some(
    (e) =>
      e !== null &&
      typeof e === "object" &&
      (e as { event?: unknown }).event === "state-set" &&
      (e as { boundLocals?: unknown }).boundLocals === true,
  );
}

/** Apply a validated patch to a state document. The result is
 * size-checked; a patch that changes nothing refuses named —
 * a no-op edit journaled as a diff would lie about what the
 * human decided. */
export function applyRunStatePatch(
  before: RunState,
  patch: RunStatePatch,
  what: string,
): { after: RunState; diff: RunStateDiff } {
  const after: RunState = { ...before };
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete after[k];
    else after[k] = v;
  }
  checkSize(after, what);
  const diff = diffRunState(before, after);
  if (!Object.keys(diff).length) {
    throw new StateEditRefusal(
      `${what}: patch changes nothing — every named key already holds the patched value (or is already absent); nothing journaled or applied`,
    );
  }
  return { after, diff };
}
