// Run lifecycle: versioning patch + continue-as-new + search
// attributes (backlog slice 19).
//
// The pure validation + matching rules for the three Temporal
// mechanisms a long agent run needs to evolve and stay
// queryable, kept out of host.ts so the CLI flag parser, the
// submit path, and the in-workflow trap all enforce ONE rule
// set. Host state (queue entry, journal markers, successor
// enqueue) lives in host.ts; this module owns shapes only.
//
// Search attributes are typed key-values on a run —
// string | finite number | boolean | string[] — set at submit
// (--search-attr), upserted/deleted in-workflow
// (upsertSearchAttributes), inherited by a continue-as-new
// successor, and matched exactly by `agentts search`. They are
// an index, not a payload channel: caps keep them small enough
// to scan in the queue file (32 keys, 8KiB serialized).
//
// Versioning: patched(changeId) / getVersion(changeId, min,
// max) / deprecatePatch(changeId). The decision is recorded
// once per run lineage as a journal version-marker; the rules
// for old vs new lineage are host.ts resolveVersionTrap.

/** One search attribute value. Arrays are keyword lists:
 * a predicate matches when the list contains the value. */
export type SearchAttributeValue = string | number | boolean | string[];

/** A run's search attributes, by key. */
export type SearchAttributes = Record<string, SearchAttributeValue>;

/** What upsertSearchAttributes accepts: a value sets the key,
 * null deletes it. */
export type SearchAttributeUpsert = Record<string, SearchAttributeValue | null>;

export const MAX_SEARCH_ATTRIBUTES = 32;
export const MAX_SEARCH_ATTRIBUTE_STRING = 512;
export const MAX_SEARCH_ATTRIBUTE_LIST = 32;
export const MAX_SEARCH_ATTRIBUTES_BYTES = 8192;
export const SEARCH_ATTRIBUTE_KEY_RE = /^[A-Za-z][A-Za-z0-9_-]*$/;
export const CHANGE_ID_RE = /^[A-Za-z][A-Za-z0-9_-]*$/;
/** Continue-as-new lineage cap: a workflow that continues
 * forever is a loop, not a long run — refuse named past this
 * many generations instead of enqueueing without bound. */
export const MAX_CONTINUE_GENERATIONS = 100;

/** Named refusal for a malformed search attribute (submit,
 * CLI flag, or in-workflow upsert). Nothing is written. */
export class SearchAttributeRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SearchAttributeRefusal";
  }
}

/** Named refusal for a malformed/unsupported version patch
 * decision. The branch is never guessed. */
export class VersionRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VersionRefusal";
  }
}

/** Named refusal for a continue-as-new that cannot start its
 * successor (or a trap dispatched after one). No successor is
 * enqueued on a refusal. */
export class ContinueAsNewRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ContinueAsNewRefusal";
  }
}

function describe(value: unknown): string {
  const s = JSON.stringify(value) ?? String(value);
  return s.length > 120 ? `${s.slice(0, 117)}...` : s;
}

/** Validate one search attribute key. Returns it as given. */
export function validateSearchAttributeKey(key: unknown, what: string): string {
  if (typeof key !== "string" || key.length > 64 || !SEARCH_ATTRIBUTE_KEY_RE.test(key)) {
    throw new SearchAttributeRefusal(
      `${what}: search attribute key ${describe(key)} is invalid — a key must match ${SEARCH_ATTRIBUTE_KEY_RE} and be at most 64 chars (e.g. "team", "attempt", "customer-id"); nothing written`,
    );
  }
  return key;
}

/** Validate one search attribute value. Returns a clean copy
 * (arrays copied, never aliased). */
export function validateSearchAttributeValue(
  key: string,
  value: unknown,
  what: string,
): SearchAttributeValue {
  if (typeof value === "string") {
    if (value.length > MAX_SEARCH_ATTRIBUTE_STRING) {
      throw new SearchAttributeRefusal(
        `${what}: search attribute "${key}" string is ${value.length} chars (max ${MAX_SEARCH_ATTRIBUTE_STRING}) — attributes are an index, not a payload; nothing written`,
      );
    }
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new SearchAttributeRefusal(
        `${what}: search attribute "${key}" number must be finite (got ${String(value)}); nothing written`,
      );
    }
    return value;
  }
  if (typeof value === "boolean") return value;
  if (Array.isArray(value)) {
    if (value.length > MAX_SEARCH_ATTRIBUTE_LIST) {
      throw new SearchAttributeRefusal(
        `${what}: search attribute "${key}" list has ${value.length} entries (max ${MAX_SEARCH_ATTRIBUTE_LIST}); nothing written`,
      );
    }
    for (const item of value) {
      if (typeof item !== "string" || item.length > MAX_SEARCH_ATTRIBUTE_STRING) {
        throw new SearchAttributeRefusal(
          `${what}: search attribute "${key}" list entries must be strings of at most ${MAX_SEARCH_ATTRIBUTE_STRING} chars (got ${describe(item)}); nothing written`,
        );
      }
    }
    return [...value];
  }
  throw new SearchAttributeRefusal(
    `${what}: search attribute "${key}" value ${describe(value)} is not a string, finite number, boolean, or string list — no other type is searchable; nothing written`,
  );
}

/** Validate a whole attribute map (submit / successor
 * inheritance). Returns a clean copy; undefined stays
 * undefined (no attributes is the legacy default). */
export function validateSearchAttributes(
  attrs: unknown,
  what: string,
): SearchAttributes | undefined {
  if (attrs === undefined) return undefined;
  if (attrs === null || typeof attrs !== "object" || Array.isArray(attrs)) {
    throw new SearchAttributeRefusal(
      `${what}: search attributes must be an object mapping key to string|number|boolean|string[] (got ${describe(attrs)}); nothing written`,
    );
  }
  const entries = Object.entries(attrs as Record<string, unknown>);
  if (entries.length > MAX_SEARCH_ATTRIBUTES) {
    throw new SearchAttributeRefusal(
      `${what}: ${entries.length} search attributes (max ${MAX_SEARCH_ATTRIBUTES} per run); nothing written`,
    );
  }
  const out: SearchAttributes = {};
  for (const [key, value] of entries) {
    out[validateSearchAttributeKey(key, what)] =
      validateSearchAttributeValue(key, value, what);
  }
  const bytes = Buffer.byteLength(JSON.stringify(out), "utf8");
  if (bytes > MAX_SEARCH_ATTRIBUTES_BYTES) {
    throw new SearchAttributeRefusal(
      `${what}: search attributes serialize to ${bytes} bytes (max ${MAX_SEARCH_ATTRIBUTES_BYTES}) — attributes are an index, not a payload; nothing written`,
    );
  }
  return out;
}

/** Validate an in-workflow upsert: values set, null deletes.
 * At least one key — an empty upsert is a bug, not a no-op. */
export function validateSearchAttributeUpsert(
  upsert: unknown,
  what: string,
): { set: SearchAttributes; deleteKeys: string[] } {
  if (upsert === null || typeof upsert !== "object" || Array.isArray(upsert)) {
    throw new SearchAttributeRefusal(
      `${what}: upsertSearchAttributes needs an object mapping key to value (null deletes), got ${describe(upsert)}; nothing written`,
    );
  }
  const entries = Object.entries(upsert as Record<string, unknown>);
  if (!entries.length) {
    throw new SearchAttributeRefusal(
      `${what}: upsertSearchAttributes({}) names no key — set or delete at least one attribute; nothing written`,
    );
  }
  if (entries.length > MAX_SEARCH_ATTRIBUTES) {
    throw new SearchAttributeRefusal(
      `${what}: upsert names ${entries.length} keys (max ${MAX_SEARCH_ATTRIBUTES}); nothing written`,
    );
  }
  const set: SearchAttributes = {};
  const deleteKeys: string[] = [];
  for (const [key, value] of entries) {
    const validKey = validateSearchAttributeKey(key, what);
    if (value === null) deleteKeys.push(validKey);
    else set[validKey] = validateSearchAttributeValue(validKey, value, what);
  }
  return { set, deleteKeys };
}

/** Apply an upsert to a current map, enforcing the per-run
 * caps on the RESULT (an upsert that would push the run past
 * 32 keys / 8KiB refuses whole, never partially). */
export function applySearchAttributeUpsert(
  current: SearchAttributes,
  upsert: { set: SearchAttributes; deleteKeys: string[] },
  what: string,
): SearchAttributes {
  const next: SearchAttributes = { ...current };
  for (const key of upsert.deleteKeys) delete next[key];
  for (const [key, value] of Object.entries(upsert.set)) next[key] = value;
  return validateSearchAttributes(next, what) ?? {};
}

/** Parse one CLI attribute flag: `key=value` is a string,
 * `key:=<json>` is a typed JSON value (number, boolean,
 * quoted string, string list). The split is explicit so a
 * string "123" and a number 123 are never confused. */
export function parseSearchAttributeFlag(
  raw: string,
  what: string,
): { key: string; value: SearchAttributeValue } {
  const typedAt = raw.indexOf(":=");
  const plainAt = raw.indexOf("=");
  if (typedAt > 0 && typedAt + 1 === plainAt) {
    const key = validateSearchAttributeKey(raw.slice(0, typedAt), what);
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw.slice(typedAt + 2));
    } catch {
      throw new SearchAttributeRefusal(
        `${what}: ${describe(raw)} — the value after := must be JSON (e.g. attempt:=2, urgent:=true, tags:=["a","b"]); nothing submitted`,
      );
    }
    return { key, value: validateSearchAttributeValue(key, parsed, what) };
  }
  if (plainAt > 0) {
    const key = validateSearchAttributeKey(raw.slice(0, plainAt), what);
    return {
      key,
      value: validateSearchAttributeValue(key, raw.slice(plainAt + 1), what),
    };
  }
  throw new SearchAttributeRefusal(
    `${what}: ${describe(raw)} is not key=value (string) or key:=<json> (typed) — e.g. team=platform or attempt:=2; nothing submitted`,
  );
}

/** One search predicate: exact equality, with a keyword-list
 * attribute matching when it contains the predicate string. */
export interface SearchPredicate {
  key: string;
  value: SearchAttributeValue;
}

export function matchesSearchAttributes(
  attrs: SearchAttributes | undefined,
  predicates: SearchPredicate[],
): boolean {
  for (const pred of predicates) {
    const actual = attrs?.[pred.key];
    if (actual === undefined) return false;
    if (Array.isArray(actual) && typeof pred.value === "string") {
      if (!actual.includes(pred.value)) return false;
    } else if (JSON.stringify(actual) !== JSON.stringify(pred.value)) {
      return false;
    }
  }
  return true;
}

/** Named refusal for a malformed visibility query (unknown
 * status, garbage/conflicting cost or age bounds, bad limit).
 * Nothing is searched — a refused query returns no runs, never
 * a silently widened match set. */
export class VisibilityQueryRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VisibilityQueryRefusal";
  }
}

/** Run statuses a visibility query may filter on. */
export const RUN_STATUSES = [
  "queued",
  "running",
  "held",
  "done",
  "failed",
  "cancelled",
] as const;

/** Visibility query over indexed run fields (next-slices
 * 2026-12-23 slice 4): status / workflow / recorded cost /
 * age, ANDed with the search-attribute predicates. All fields
 * optional; an absent field does not filter.
 *
 * Cost is the run's RECORDED token cost (journal-derived:
 * adapter-reported actuals, else declared tokensEst — the
 * same numbers the cost budget reads). A run with no recorded
 * token cost (no trap reported or declared one) has UNKNOWN
 * cost, never 0: any cost bound excludes it, so `--max-cost 0`
 * finds only runs recorded as costing 0, not runs nobody
 * measured. Unknown-cost traps inside a partly-recorded run
 * are not invented either — the recorded total is a floor.
 *
 * Age is now - the queue entry's recorded enqueuedAt. A run
 * whose enqueuedAt does not parse has unknown age and is
 * excluded by any age bound, never treated as brand new. */
export interface VisibilityQuery {
  status?: string;
  /** Matches the full recorded workflow path, its basename,
   * or a trailing path suffix (`library/foo.ts`). */
  workflow?: string;
  /** Inclusive recorded-token bounds. */
  minCostTokens?: number;
  maxCostTokens?: number;
  /** ageMs > olderThanMs (strictly older). */
  olderThanMs?: number;
  /** ageMs < youngerThanMs (strictly younger). */
  youngerThanMs?: number;
  limit?: number;
  /** Clock override for tests; defaults to Date.now(). */
  nowMs?: number;
}

const VISIBILITY_QUERY_FIELDS = new Set([
  "status",
  "workflow",
  "minCostTokens",
  "maxCostTokens",
  "olderThanMs",
  "youngerThanMs",
  "limit",
  "nowMs",
]);

/** Validate a visibility query whole: unknown fields, garbage
 * values, and conflicting bounds refuse named before anything
 * is searched. Returns a clean copy. */
export function validateVisibilityQuery(
  query: unknown,
  what: string,
): VisibilityQuery {
  if (query === undefined) return {};
  if (query === null || typeof query !== "object" || Array.isArray(query)) {
    throw new VisibilityQueryRefusal(
      `${what}: visibility query must be an object of status/workflow/minCostTokens/maxCostTokens/olderThanMs/youngerThanMs/limit (got ${describe(query)}); nothing searched`,
    );
  }
  for (const key of Object.keys(query as Record<string, unknown>)) {
    if (!VISIBILITY_QUERY_FIELDS.has(key)) {
      throw new VisibilityQueryRefusal(
        `${what}: unknown visibility query field ${JSON.stringify(key)} — use status/workflow/minCostTokens/maxCostTokens/olderThanMs/youngerThanMs/limit; nothing searched`,
      );
    }
  }
  const q = query as VisibilityQuery;
  const out: VisibilityQuery = {};
  if (q.status !== undefined) {
    if (!(RUN_STATUSES as readonly string[]).includes(q.status)) {
      throw new VisibilityQueryRefusal(
        `${what}: status must be one of ${RUN_STATUSES.join("|")} (got ${describe(q.status)}); nothing searched`,
      );
    }
    out.status = q.status;
  }
  if (q.workflow !== undefined) {
    if (typeof q.workflow !== "string" || !q.workflow.trim() || q.workflow.length > 1024) {
      throw new VisibilityQueryRefusal(
        `${what}: workflow must be a non-empty workflow path or basename (got ${describe(q.workflow)}); nothing searched`,
      );
    }
    out.workflow = q.workflow;
  }
  for (const field of ["minCostTokens", "maxCostTokens"] as const) {
    const v = q[field];
    if (v === undefined) continue;
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0) {
      throw new VisibilityQueryRefusal(
        `${what}: ${field} must be a non-negative finite token count (got ${describe(v)}); nothing searched`,
      );
    }
    out[field] = v;
  }
  if (
    out.minCostTokens !== undefined &&
    out.maxCostTokens !== undefined &&
    out.minCostTokens > out.maxCostTokens
  ) {
    throw new VisibilityQueryRefusal(
      `${what}: minCostTokens ${out.minCostTokens} is above maxCostTokens ${out.maxCostTokens} — the cost window is empty; nothing searched`,
    );
  }
  for (const field of ["olderThanMs", "youngerThanMs"] as const) {
    const v = q[field];
    if (v === undefined) continue;
    if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) {
      throw new VisibilityQueryRefusal(
        `${what}: ${field} must be a non-negative integer millisecond age (got ${describe(v)}); nothing searched`,
      );
    }
    out[field] = v;
  }
  if (
    out.olderThanMs !== undefined &&
    out.youngerThanMs !== undefined &&
    out.olderThanMs >= out.youngerThanMs
  ) {
    throw new VisibilityQueryRefusal(
      `${what}: olderThanMs ${out.olderThanMs} is not below youngerThanMs ${out.youngerThanMs} — no age is both, the age window is empty; nothing searched`,
    );
  }
  if (q.limit !== undefined) {
    if (typeof q.limit !== "number" || !Number.isSafeInteger(q.limit) || q.limit <= 0) {
      throw new VisibilityQueryRefusal(
        `${what}: limit must be a positive integer (got ${describe(q.limit)}); nothing searched`,
      );
    }
    out.limit = q.limit;
  }
  if (q.nowMs !== undefined) {
    if (typeof q.nowMs !== "number" || !Number.isFinite(q.nowMs)) {
      throw new VisibilityQueryRefusal(
        `${what}: nowMs must be a finite epoch-ms number (got ${describe(q.nowMs)}); nothing searched`,
      );
    }
    out.nowMs = q.nowMs;
  }
  return out;
}

/** Parse a CLI cost bound: a non-negative decimal token count
 * (`--min-cost 100`, `--max-cost 2.5`). Signs, exponents, and
 * junk refuse named. */
export function parseCostBoundFlag(flag: string, raw: string, what: string): number {
  if (!/^\d+(\.\d+)?$/.test(raw.trim())) {
    throw new VisibilityQueryRefusal(
      `${what}: ${flag} ${describe(raw)} is not a non-negative token count (e.g. ${flag} 100); nothing searched`,
    );
  }
  const v = Number(raw.trim());
  if (!Number.isFinite(v)) {
    throw new VisibilityQueryRefusal(
      `${what}: ${flag} ${describe(raw)} is not a finite token count; nothing searched`,
    );
  }
  return v;
}

/** Parse a CLI age bound: `<n>ms|s|m|h|d` (`--older-than 1h`,
 * `--younger-than 30s`). Zero is allowed (older than 0 = any
 * recorded age); junk and overflow refuse named. */
export function parseAgeBoundFlag(flag: string, raw: string, what: string): number {
  const m = /^(\d+)(ms|s|m|h|d)$/.exec(typeof raw === "string" ? raw.trim() : "");
  if (!m) {
    throw new VisibilityQueryRefusal(
      `${what}: ${flag} ${describe(raw)} is not an age like 500ms, 30s, 15m, 1h, 7d; nothing searched`,
    );
  }
  const mult = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[
    m[2] as "ms" | "s" | "m" | "h" | "d"
  ];
  const ms = Number(m[1]) * mult;
  if (!Number.isSafeInteger(ms)) {
    throw new VisibilityQueryRefusal(
      `${what}: ${flag} ${describe(raw)} overflows a safe millisecond age; nothing searched`,
    );
  }
  return ms;
}

/** The indexed fields one run presents to a visibility query.
 * costTokens / ageMs are null when unknown (never 0). */
export interface RunVisibilityFields {
  status: string;
  workflowPath: string;
  costTokens: number | null;
  ageMs: number | null;
}

/** Does one run match every bound in the query? Unknown cost
 * or age never matches a bound on that field. */
export function matchesVisibilityQuery(
  fields: RunVisibilityFields,
  query: VisibilityQuery,
): boolean {
  if (query.status !== undefined && fields.status !== query.status) return false;
  if (query.workflow !== undefined) {
    const want = query.workflow;
    const base = fields.workflowPath.split("/").pop() ?? fields.workflowPath;
    if (
      fields.workflowPath !== want &&
      base !== want &&
      !fields.workflowPath.endsWith(`/${want}`)
    ) {
      return false;
    }
  }
  if (query.minCostTokens !== undefined || query.maxCostTokens !== undefined) {
    if (fields.costTokens === null) return false;
    if (query.minCostTokens !== undefined && fields.costTokens < query.minCostTokens) return false;
    if (query.maxCostTokens !== undefined && fields.costTokens > query.maxCostTokens) return false;
  }
  if (query.olderThanMs !== undefined || query.youngerThanMs !== undefined) {
    if (fields.ageMs === null) return false;
    if (query.olderThanMs !== undefined && !(fields.ageMs > query.olderThanMs)) return false;
    if (query.youngerThanMs !== undefined && !(fields.ageMs < query.youngerThanMs)) return false;
  }
  return true;
}

/** Validate a patch change id. Returns it as given. */
export function validateChangeId(changeId: unknown, what: string): string {
  if (typeof changeId !== "string" || changeId.length > 128 || !CHANGE_ID_RE.test(changeId)) {
    throw new VersionRefusal(
      `${what}: change id ${describe(changeId)} is invalid — a change id must match ${CHANGE_ID_RE} and be at most 128 chars (e.g. "v2-scoring"); no branch taken`,
    );
  }
  return changeId;
}

/** Validate getVersion bounds: integers, -1 (the pre-patch
 * default version) <= min <= max, max >= 0. */
export function validateVersionBounds(
  changeId: string,
  minSupported: unknown,
  maxSupported: unknown,
  what: string,
): { minSupported: number; maxSupported: number } {
  for (const [label, v] of [
    ["minSupported", minSupported],
    ["maxSupported", maxSupported],
  ] as const) {
    if (typeof v !== "number" || !Number.isInteger(v)) {
      throw new VersionRefusal(
        `${what}: getVersion("${changeId}") ${label} must be an integer (got ${describe(v)}); no branch taken`,
      );
    }
  }
  const min = minSupported as number;
  const max = maxSupported as number;
  if (min < -1 || max < 0 || min > max) {
    throw new VersionRefusal(
      `${what}: getVersion("${changeId}", ${min}, ${max}) bounds are invalid — need -1 <= minSupported <= maxSupported and maxSupported >= 0 (-1 is the pre-patch default version); no branch taken`,
    );
  }
  return { minSupported: min, maxSupported: max };
}
