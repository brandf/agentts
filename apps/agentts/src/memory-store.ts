// memory-store — cross-thread store (next-slices slice 6).
//
// Queryable long-term memory across runs: a workflow puts a
// fact under a KEY (storePut({key, value, tags})), a later
// run — another thread, another process, after a restart —
// gets it back (storeGet), finds it by text/tag/key-prefix
// (storeSearch), lists what exists (storeList), or deletes
// it (storeDelete). The CLI mirrors the same verbs
// (`agentts store put|get|delete|list|search`) so a human or
// agent outside a run can seed and inspect the memory.
//
// This is NOT artifacts (slice 16): artifacts are typed,
// versioned outputs passed by name between producer and
// consumer contracts. The store is untyped JSON memory keyed
// for retrieval — latest value wins, revision counts puts,
// tags + text search find it again. And it is NOT run state
// (slice 5): that is one run's working document, editable at
// a gate; the store outlives every run that touches it.
//
// Layout: one JSON file per namespace,
// <stateDir>/store/<namespace>.json — the same key in two
// namespaces is two entries, and neither can read, search,
// or delete the other's (a cross-namespace get answers
// exactly like a missing key). Writes are atomic
// (tmp + rename) and the caller (Host) holds the queue lock
// across read-modify-write, so concurrent puts from parallel
// CLI processes / drivers serialize and no update is lost.
//
// Failure posture: memory is DATA later runs depend on, so a
// corrupt or tampered store file refuses named StoreRefusal
// on every verb and is never silently reset or served as a
// guess. Each entry carries a content hash checked on read.
// Validation refuses named with nothing written: bad key,
// oversize value, secret-named keys (the store key itself or
// any key inside the value — memory is plaintext on disk and
// in the journal's trap arg, never a secret store), garbage
// tags/query/limit. A put re-dispatched after a crash (same
// run + trap, same content) is idempotent — it returns the
// entry it already wrote instead of bumping the revision.
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { canonicalArtifactJson } from "./artifacts";
import { atomicWriteFile } from "./corruption";
import { DEFAULT_NAMESPACE } from "./namespaces";
import { isSecretStateKey } from "./run-state";

/** Store keys: a path-like handle (thread/42/summary,
 * project.decision-7) — segments of [A-Za-z0-9_-] joined by
 * / or ., each segment starting alphanumeric, so a key can
 * never be a dot-segment or forge another key. Runtime keys
 * (thread ids, dates) are fine — unlike artifact names, no
 * string-literal requirement: memory keys are data. */
export const STORE_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*([./][A-Za-z0-9][A-Za-z0-9_-]*)*$/;
export const MAX_STORE_KEY_CHARS = 256;
/** Value cap: memory entries are facts/notes/summaries, not
 * blob storage — past 64KiB of JSON the author wants an
 * artifact or a file + a reference, refused named at put. */
export const MAX_STORE_VALUE_BYTES = 64 * 1024;
export const MAX_STORE_VALUE_DEPTH = 16;
/** Distinct keys per namespace. */
export const MAX_STORE_ENTRIES = 4096;
export const STORE_TAG_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
export const MAX_STORE_TAGS = 16;
export const MAX_STORE_TAG_CHARS = 64;
export const MAX_STORE_QUERY_CHARS = 256;
export const DEFAULT_STORE_LIMIT = 50;
export const MAX_STORE_LIMIT = 200;

export class StoreRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StoreRefusal";
  }
}

/** One stored memory entry, as returned to workflows/CLI. */
export interface StoreEntry {
  key: string;
  value: unknown;
  tags: string[];
  namespace: string;
  /** Puts to this key so far (1-based, monotonic). */
  revision: number;
  /** sha256 of the canonical JSON of {key, value, tags}. */
  hash: string;
  /** Run that last put it, or null for a CLI put. */
  putByRunId: string | null;
  createdAt: string;
  updatedAt: string;
}

interface StoredEntry extends StoreEntry {
  /** Idempotency record for a crash re-dispatched put trap;
   * internal, stripped from every returned entry. */
  lastPutTrap: { runId: string; trapId: string } | null;
}

interface StoreFile {
  v: 1;
  namespace: string;
  entries: Record<string, StoredEntry>;
}

export function storePath(stateDir: string, namespace: string = DEFAULT_NAMESPACE): string {
  // The namespace name regex (no dots/slashes) makes it a
  // safe path segment.
  return path.join(stateDir, "store", `${namespace}.json`);
}

function describe(value: unknown): string {
  const s = JSON.stringify(value) ?? String(value);
  return s.length > 120 ? `${s.slice(0, 117)}...` : s;
}

export function validateStoreKey(key: unknown, what = "store"): string {
  if (
    typeof key !== "string" ||
    key.length > MAX_STORE_KEY_CHARS ||
    !STORE_KEY_RE.test(key)
  ) {
    throw new StoreRefusal(
      `${what} refused: key ${describe(key)} is invalid — a key must match ${STORE_KEY_RE} and be at most ${MAX_STORE_KEY_CHARS} chars (e.g. "thread/42/summary", "project.decision-7") — nothing written or read`,
    );
  }
  // The last segment naming a credential refuses: memory is
  // plaintext, so "auth/apiToken" is a secret looking for a
  // home it must not find here.
  const last = key.split(/[./]/).pop() ?? key;
  if (isSecretStateKey(last)) {
    throw new StoreRefusal(
      `${what} refused: key ${JSON.stringify(key)} names a secret — the store is plaintext long-term memory and is never a secret store (use an environment secret, slice 18); nothing written or read`,
    );
  }
  return key;
}

export function validateStoreTags(tags: unknown, what = "store"): string[] {
  if (tags === undefined) return [];
  if (!Array.isArray(tags) || tags.length > MAX_STORE_TAGS) {
    throw new StoreRefusal(
      `${what} refused: tags must be a list of at most ${MAX_STORE_TAGS} tags, got ${describe(tags)} — nothing written`,
    );
  }
  const out: string[] = [];
  for (const tag of tags) {
    if (
      typeof tag !== "string" ||
      tag.length > MAX_STORE_TAG_CHARS ||
      !STORE_TAG_RE.test(tag)
    ) {
      throw new StoreRefusal(
        `${what} refused: tag ${describe(tag)} is invalid — a tag must match ${STORE_TAG_RE} and be at most ${MAX_STORE_TAG_CHARS} chars — nothing written`,
      );
    }
    if (!out.includes(tag)) out.push(tag);
  }
  return out.sort();
}

/** Validate a value recursively; returns a clean deep copy.
 * Secret-named and prototype keys refuse at every depth —
 * the value lands in plaintext on disk and in the journal. */
function validateStoreValue(value: unknown, what: string, at: string, depth: number): unknown {
  if (value === null || typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new StoreRefusal(
        `${what} refused: value number at ${at} must be finite (got ${String(value)}); nothing written`,
      );
    }
    return value;
  }
  if (depth > MAX_STORE_VALUE_DEPTH) {
    throw new StoreRefusal(
      `${what} refused: value at ${at} nests deeper than ${MAX_STORE_VALUE_DEPTH} levels; nothing written`,
    );
  }
  if (Array.isArray(value)) {
    return value.map((item, i) => validateStoreValue(item, what, `${at}[${i}]`, depth + 1));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === "__proto__" || k === "constructor" || k === "prototype") {
        throw new StoreRefusal(
          `${what} refused: value key ${JSON.stringify(k)} at ${at} is a prototype key — never stored; nothing written`,
        );
      }
      if (isSecretStateKey(k)) {
        throw new StoreRefusal(
          `${what} refused: value key ${JSON.stringify(k)} at ${at} names a secret — the store is plaintext long-term memory and is never a secret store (use an environment secret, slice 18); nothing written`,
        );
      }
      out[k] = validateStoreValue(v, what, `${at}.${k}`, depth + 1);
    }
    return out;
  }
  throw new StoreRefusal(
    `${what} refused: value at ${at} is ${describe(value)} — values must be JSON (string, finite number, boolean, null, array, object); nothing written`,
  );
}

export function storeEntryHash(key: string, value: unknown, tags: string[]): string {
  return crypto
    .createHash("sha256")
    .update(canonicalArtifactJson({ key, value, tags }))
    .digest("hex");
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/** Read one namespace's store. Absent file = empty store. A
 * present but corrupt/mismatched/tampered file refuses named
 * — never treated as empty (a get would lie "not found", a
 * put would silently reset the memory). */
function readStore(stateDir: string, namespace: string): StoreFile {
  const p = storePath(stateDir, namespace);
  let raw: string;
  try {
    raw = fs.readFileSync(p, "utf8");
  } catch (e: any) {
    if (e?.code === "ENOENT") return { v: 1, namespace, entries: {} };
    throw new StoreRefusal(
      `store refused: store file ${p} is unreadable (${e instanceof Error ? e.message : String(e)}) — nothing served or overwritten`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new StoreRefusal(
      `store refused: store file ${p} is corrupt (not JSON) — refusing to serve or overwrite it; fix or remove the file by hand`,
    );
  }
  if (
    !isRecord(parsed) ||
    parsed.v !== 1 ||
    parsed.namespace !== namespace ||
    !isRecord(parsed.entries)
  ) {
    throw new StoreRefusal(
      `store refused: store file ${p} does not hold a well-formed store for namespace ${JSON.stringify(namespace)} — refusing to serve or overwrite it`,
    );
  }
  for (const [key, entry] of Object.entries(parsed.entries)) {
    const e = entry as any;
    if (
      !isRecord(e) ||
      e.key !== key ||
      e.namespace !== namespace ||
      !("value" in e) ||
      !Array.isArray(e.tags) ||
      typeof e.revision !== "number" ||
      !Number.isInteger(e.revision) ||
      e.revision < 1 ||
      typeof e.hash !== "string" ||
      storeEntryHash(key, e.value, e.tags) !== e.hash
    ) {
      throw new StoreRefusal(
        `store refused: stored entry ${JSON.stringify(key)} in ${p} fails its integrity check (hash mismatch or malformed) — refusing to serve or overwrite the store`,
      );
    }
  }
  return parsed as unknown as StoreFile;
}

function writeStore(stateDir: string, store: StoreFile): void {
  fs.mkdirSync(path.dirname(storePath(stateDir, store.namespace)), { recursive: true });
  atomicWriteFile(storePath(stateDir, store.namespace), JSON.stringify(store, null, 1) + "\n");
}

function publicEntry(e: StoredEntry): StoreEntry {
  const { lastPutTrap: _lastPutTrap, ...rest } = e;
  return JSON.parse(JSON.stringify(rest)) as StoreEntry;
}

export interface StorePutOptions {
  tags?: string[];
  putByRunId?: string | null;
  putTrapId?: string | null;
}

/** Put (create or replace) one entry. Latest value wins;
 * revision counts puts. Idempotent per (runId, trapId): a
 * re-dispatched put trap with the same content returns its
 * existing entry; the same trap with different content
 * refuses named. The caller (Host) holds the queue lock
 * across read+write so concurrent puts serialize. */
export function putStoreEntry(
  stateDir: string,
  key: unknown,
  value: unknown,
  opts: StorePutOptions = {},
  namespace: string = DEFAULT_NAMESPACE,
): StoreEntry & { idempotent: boolean } {
  const validKey = validateStoreKey(key, "store put");
  const tags = validateStoreTags(opts.tags, "store put");
  const clean = validateStoreValue(value, "store put", "value", 1);
  const bytes = Buffer.byteLength(canonicalArtifactJson(clean), "utf8");
  if (bytes > MAX_STORE_VALUE_BYTES) {
    throw new StoreRefusal(
      `store put refused: value for ${JSON.stringify(validKey)} is ${bytes} bytes of JSON, over the ${MAX_STORE_VALUE_BYTES}-byte cap — store a summary or an artifact reference instead; nothing written`,
    );
  }
  const store = readStore(stateDir, namespace);
  const hash = storeEntryHash(validKey, clean, tags);
  const existing = store.entries[validKey];
  if (
    existing &&
    opts.putByRunId &&
    opts.putTrapId &&
    existing.lastPutTrap?.runId === opts.putByRunId &&
    existing.lastPutTrap?.trapId === opts.putTrapId
  ) {
    if (existing.hash !== hash) {
      throw new StoreRefusal(
        `store put refused: trap ${opts.putTrapId} of run ${opts.putByRunId} already put ${JSON.stringify(validKey)} (revision ${existing.revision}) with different content — one trap execution puts one value; nothing written`,
      );
    }
    return { ...publicEntry(existing), idempotent: true };
  }
  if (!existing && Object.keys(store.entries).length >= MAX_STORE_ENTRIES) {
    throw new StoreRefusal(
      `store put refused: ${Object.keys(store.entries).length} entries already stored in namespace ${JSON.stringify(namespace)}, at the cap of ${MAX_STORE_ENTRIES} — delete something first; nothing written`,
    );
  }
  const now = new Date().toISOString();
  const entry: StoredEntry = {
    key: validKey,
    value: clean,
    tags,
    namespace,
    revision: (existing?.revision ?? 0) + 1,
    hash,
    putByRunId: opts.putByRunId ?? null,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    lastPutTrap:
      opts.putByRunId && opts.putTrapId
        ? { runId: opts.putByRunId, trapId: opts.putTrapId }
        : null,
  };
  store.entries[validKey] = entry;
  writeStore(stateDir, store);
  return { ...publicEntry(entry), idempotent: false };
}

/** Get one entry, or null when absent — a missing key (or
 * another namespace's key: indistinguishable by design) is
 * an ordinary memory miss, not an error. A corrupt store
 * still refuses named: "absent" must never be a guess. */
export function getStoreEntry(
  stateDir: string,
  key: unknown,
  namespace: string = DEFAULT_NAMESPACE,
): StoreEntry | null {
  const validKey = validateStoreKey(key, "store get");
  const entry = readStore(stateDir, namespace).entries[validKey];
  return entry ? publicEntry(entry) : null;
}

/** Delete one entry; returns what was deleted. A missing
 * key refuses named — deleting memory that is not there
 * (or is another namespace's) must not read as success.
 * Caller holds the queue lock (see putStoreEntry). */
export function deleteStoreEntry(
  stateDir: string,
  key: unknown,
  namespace: string = DEFAULT_NAMESPACE,
): StoreEntry {
  const validKey = validateStoreKey(key, "store delete");
  const store = readStore(stateDir, namespace);
  const existing = store.entries[validKey];
  if (!existing) {
    throw new StoreRefusal(
      `store delete refused: no entry ${JSON.stringify(validKey)} in namespace ${JSON.stringify(namespace)} — nothing deleted`,
    );
  }
  delete store.entries[validKey];
  writeStore(stateDir, store);
  return publicEntry(existing);
}

export interface StoreSearchOptions {
  /** Free text: whitespace-separated terms, ALL must match
   * (case-insensitive substring over key, tags, and the
   * value's JSON). */
  query?: string;
  /** Exact tag match. */
  tag?: string;
  /** Key prefix match. */
  prefix?: string;
  limit?: number;
}

function validateSearchOptions(opts: StoreSearchOptions, what: string, requireFilter: boolean): Required<Omit<StoreSearchOptions, "query" | "tag" | "prefix">> & StoreSearchOptions {
  const { query, tag, prefix } = opts;
  if (query !== undefined && (typeof query !== "string" || !query.trim() || query.length > MAX_STORE_QUERY_CHARS)) {
    throw new StoreRefusal(
      `${what} refused: query must be non-empty text of at most ${MAX_STORE_QUERY_CHARS} chars, got ${describe(query)} — nothing read`,
    );
  }
  if (tag !== undefined) validateStoreTags([tag], what);
  if (prefix !== undefined && (typeof prefix !== "string" || !prefix || prefix.length > MAX_STORE_KEY_CHARS || /[^A-Za-z0-9_./-]/.test(prefix))) {
    throw new StoreRefusal(
      `${what} refused: prefix ${describe(prefix)} is invalid — a key prefix of at most ${MAX_STORE_KEY_CHARS} chars from [A-Za-z0-9_./-] — nothing read`,
    );
  }
  const limit = opts.limit ?? DEFAULT_STORE_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_STORE_LIMIT) {
    throw new StoreRefusal(
      `${what} refused: limit must be an integer in [1, ${MAX_STORE_LIMIT}], got ${describe(opts.limit)} — nothing read`,
    );
  }
  if (requireFilter && query === undefined && tag === undefined && prefix === undefined) {
    throw new StoreRefusal(
      `${what} refused: search needs a query, a tag, or a key prefix — use list to see everything; nothing read`,
    );
  }
  return { query, tag, prefix, limit };
}

function searchEntries(
  stateDir: string,
  opts: StoreSearchOptions,
  namespace: string,
  what: string,
  requireFilter: boolean,
): { entries: StoreEntry[]; total: number } {
  const { query, tag, prefix, limit } = validateSearchOptions(opts, what, requireFilter);
  const terms = query ? query.toLowerCase().split(/\s+/).filter(Boolean) : [];
  const all = Object.values(readStore(stateDir, namespace).entries)
    .filter((e) => prefix === undefined || e.key.startsWith(prefix))
    .filter((e) => tag === undefined || e.tags.includes(tag))
    .filter((e) => {
      if (!terms.length) return true;
      const haystack = `${e.key} ${e.tags.join(" ")} ${canonicalArtifactJson(e.value)}`.toLowerCase();
      return terms.every((t) => haystack.includes(t));
    })
    .sort((a, b) => a.key.localeCompare(b.key));
  return { entries: all.slice(0, limit).map(publicEntry), total: all.length };
}

/** Search this namespace's memory by text terms / tag / key
 * prefix (AND). `total` counts every match; `entries` is
 * capped at limit, key-sorted. Another namespace's entries
 * are never visible here. */
export function searchStoreEntries(
  stateDir: string,
  opts: StoreSearchOptions,
  namespace: string = DEFAULT_NAMESPACE,
): { entries: StoreEntry[]; total: number } {
  return searchEntries(stateDir, opts, namespace, "store search", true);
}

/** List this namespace's entries (optionally prefix/tag
 * filtered), key-sorted, capped at limit with the full
 * total named. */
export function listStoreEntries(
  stateDir: string,
  opts: StoreSearchOptions = {},
  namespace: string = DEFAULT_NAMESPACE,
): { entries: StoreEntry[]; total: number } {
  return searchEntries(stateDir, opts, namespace, "store list", false);
}

/** Entry count for namespace-remove accounting. A corrupt
 * store refuses named (readStore) — removing the boundary
 * over unreadable memory must not strand it. */
export function countStoreEntries(
  stateDir: string,
  namespace: string = DEFAULT_NAMESPACE,
): number {
  return Object.keys(readStore(stateDir, namespace).entries).length;
}
