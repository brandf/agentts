// namespaces — per-project isolation (backlog slice 20).
//
// One state dir serves several projects (AgentTS, CAMwise,
// the household fleet, ...). A NAMESPACE is the isolation
// boundary between them, Temporal-style: every run belongs
// to exactly one namespace, and a caller operating in one
// namespace cannot SEE or CANCEL another namespace's work —
// not its runs (query / result / status / search / runs /
// inbox / subscribe / profile / budget / deliveries /
// watchdog), not its parked decisions (deliver-gate /
// signal / inbox resume), not its artifacts, environments
// (secret references + protected gates), automation rules,
// schedules, or assets, and not its from-chat approvals.
// A cross-namespace runId answers exactly like an unknown
// runId: the refusal names no status, owner, workflow, or
// namespace, so probing cannot confirm a run exists.
//
//   agentts namespace add camwise --description "CNC CAM"
//   agentts run wf.ts --namespace camwise
//   agentts queue run --namespace camwise   (drives only camwise)
//   agentts cancel <runId> --namespace camwise
//
// $AGENTTS_NAMESPACE is the ambient form (a project's lead
// session sets it once); --namespace wins over it. The
// "default" namespace always exists and holds every legacy
// run/record written before this slice (an absent namespace
// field IS default — nothing is migrated or fabricated).
// Any other namespace must be created first: operating in
// an unregistered namespace refuses named, so a typo'd
// project name cannot silently submit into a fresh silo or
// read an empty one as "no work".
//
// Inheritance: a run's children (sync + detached), fork,
// replay, continue-as-new successor, and automation /
// schedule / asset triggered runs stay in the namespace
// that started them — there is no cross-namespace start.
// Concurrency groups and idempotency keys are scoped per
// namespace: the same group/key in two projects is two
// lanes / two keys, and cancel-in-progress never cancels
// across the boundary. RunIds stay globally unique (the
// journal/blob store is keyed by runId): submitting an id
// another namespace holds refuses with a generic
// already-exists that names neither its status nor its
// namespace.
//
// The worker server enforces the same boundary server-side
// (next-slices slice 4): a request selects its namespace via
// the X-AgentTS-Namespace header, ?namespace=, or a body
// `namespace` field (absent = default, so legacy callers are
// untouched; garbage/unregistered/conflicting selections
// refuse named). Jobs, workers, named agents, gate notices,
// tick events, driver endpoints (queue run/list, deliveries,
// deliver-gate/result, escalate, reassign, webhook), and the
// dispatch quotas are all scoped to the selected namespace —
// a cross-namespace job/run answers exactly like an unknown
// one. A job's namespace is stamped at enqueue and checked
// against the run's recorded namespace, so a caller cannot
// file another project's job under its own name.
//
// Authentication (namespace-auth slice): a namespace may
// be registered WITH a token (`namespace add <name>
// --token-env VAR`, or `namespace set-token` later / to
// rotate). Only a salted SHA-256 hash is stored in the
// registry — the plaintext is never journaled, logged,
// listed, or written anywhere in the state dir. Operating
// in a token namespace then REQUIRES the matching token:
// the CLI takes --namespace-token / $AGENTTS_NAMESPACE_TOKEN,
// the worker server takes the X-AgentTS-Namespace-Token
// header (header only — never query/body, which get logged
// and journaled), and a Host refuses construction without
// it. Missing and wrong tokens refuse named
// (NamespaceAuthRefusal; HTTP 401 on the server), and
// another namespace's token is just a wrong token. A
// namespace WITHOUT a token keeps the slice-20 behavior
// exactly (back-compat, named): accident isolation, no
// authentication — anyone with state-dir access can pass
// --namespace. The implicit "default" namespace cannot
// take a token (it is never stored; legacy work stays
// reachable), so token auth protects named projects, not
// default. Stated limit: state-dir write access still
// wins (the registry is a file) — this stops a caller who
// can reach the CLI/server but does not hold the project's
// token, not a deliberate operator with the disk. The
// driver lock
// also stays per state dir: queue runs for two namespaces
// serialize rather than drive in parallel (the queue file
// and trap cache are shared; parallel drivers are a later
// slice if the contention ever bites).
//
// Fail-closed: a corrupt registry refuses named for every
// caller including default — silently treating it as empty
// would orphan every non-default project. Removing a
// namespace refuses while it still holds runs or records:
// the history is the record, and deleting the boundary
// must not strand it.
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { atomicWriteFile } from "./corruption";

/** The implicit namespace: always exists, holds legacy work. */
export const DEFAULT_NAMESPACE = "default";
/** Namespace names: a project handle (camwise, agentts,
 * household). No dots/slashes — the name becomes a store
 * path segment (artifacts/<ns>/, chat-workflows/<ns>/). */
export const NAMESPACE_NAME_RE = /^[A-Za-z][A-Za-z0-9_-]*$/;
export const MAX_NAMESPACE_NAME_CHARS = 64;
export const MAX_NAMESPACE_DESCRIPTION_CHARS = 256;
/** Caps: projects sharing one state dir, not tenants. */
export const MAX_NAMESPACES = 64;
/** Namespace token bounds (namespace-auth slice). The
 * minimum is the entropy floor the salted-SHA-256 storage
 * relies on: a token is a machine secret, not a password
 * a human memorizes — generate one (e.g. `openssl rand
 * -hex 32`). Whitespace/control characters refuse: a token
 * travels in an env var and an HTTP header, both of which
 * mangle them silently. */
export const MIN_NAMESPACE_TOKEN_CHARS = 16;
export const MAX_NAMESPACE_TOKEN_CHARS = 512;
/** Stored form: `sha256:<saltHex>:<hashHex>`. */
export const NAMESPACE_TOKEN_HASH_RE = /^sha256:[0-9a-f]{32}:[0-9a-f]{64}$/;

export class NamespaceRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NamespaceRefusal";
  }
}

/** Authentication refusal (namespace-auth slice): the
 * namespace has a token and the caller presented none or
 * a wrong one. A NamespaceRefusal subclass so CLI refusal
 * handling is unchanged; the worker server maps it to
 * HTTP 401 (vs 400 for a bad selection). The message
 * never carries the presented token. */
export class NamespaceAuthRefusal extends NamespaceRefusal {
  constructor(message: string) {
    super(message);
    this.name = "NamespaceAuthRefusal";
  }
}

export interface NamespaceRecord {
  name: string;
  description?: string;
  createdAt: string;
  /** Salted token hash (namespace-auth slice), present
   * only on a token namespace. INTERNAL: list/add/set-token
   * surfaces strip it and report `tokenRequired` instead —
   * a leaked hash is an offline guessing oracle. */
  tokenHash?: string;
  /** Public projection: whether operating in this
   * namespace requires a token. Set by list/add/set-token
   * returns; never stored in the registry. */
  tokenRequired?: boolean;
}

export interface NamespacesStore {
  v: 1;
  namespaces: Record<string, NamespaceRecord>;
}

export function namespacesPath(stateDir: string): string {
  return path.join(stateDir, "namespaces.json");
}

export function validateNamespaceName(name: unknown): string {
  if (
    typeof name !== "string" ||
    name.length > MAX_NAMESPACE_NAME_CHARS ||
    !NAMESPACE_NAME_RE.test(name)
  ) {
    throw new NamespaceRefusal(
      `namespace refused: name ${JSON.stringify(name) ?? String(name)} is invalid — a name must match ${NAMESPACE_NAME_RE} and be at most ${MAX_NAMESPACE_NAME_CHARS} chars (e.g. "camwise", "agentts") — nothing written`,
    );
  }
  return name;
}

export function validateNamespaceDescription(description: unknown): string | undefined {
  if (description === undefined) return undefined;
  if (
    typeof description !== "string" ||
    description.length > MAX_NAMESPACE_DESCRIPTION_CHARS ||
    /[\u0000-\u001f\u007f]/.test(description)
  ) {
    throw new NamespaceRefusal(
      `namespace refused: description must be a string of at most ${MAX_NAMESPACE_DESCRIPTION_CHARS} chars without control characters — nothing written`,
    );
  }
  return description || undefined;
}

/** The namespace a record belongs to: absent field = the
 * default namespace (every record written before slice 20). */
export function namespaceOf(rec: { namespace?: string } | null | undefined): string {
  return rec?.namespace ?? DEFAULT_NAMESPACE;
}

/** Read the registry. Absent file = only the default
 * namespace. A corrupt or malformed registry refuses named
 * (fail closed): treating it as empty would orphan every
 * non-default project and let a submit recreate a silo
 * over its history. */
export function readNamespaces(stateDir: string): NamespacesStore {
  const p = namespacesPath(stateDir);
  if (!fs.existsSync(p)) return { v: 1, namespaces: {} };
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(p, "utf8"));
  } catch (e) {
    throw new NamespaceRefusal(
      `namespace registry ${p} is corrupt (${e instanceof Error ? e.message : String(e)}) — refusing to operate until it is repaired by hand; nothing written`,
    );
  }
  if (
    parsed === null ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    (parsed as any).v !== 1 ||
    (parsed as any).namespaces === null ||
    typeof (parsed as any).namespaces !== "object" ||
    Array.isArray((parsed as any).namespaces)
  ) {
    throw new NamespaceRefusal(
      `namespace registry ${p} is malformed (expected {v:1, namespaces:{...}}) — refusing to operate until it is repaired by hand; nothing written`,
    );
  }
  const namespaces: Record<string, NamespaceRecord> = {};
  for (const [name, rec] of Object.entries((parsed as any).namespaces)) {
    validateNamespaceName(name);
    if (name === DEFAULT_NAMESPACE) {
      throw new NamespaceRefusal(
        `namespace registry ${p} is malformed ("default" is the implicit namespace and is never stored) — refusing to operate until it is repaired by hand; nothing written`,
      );
    }
    const r = rec as any;
    if (r === null || typeof r !== "object" || Array.isArray(r)) {
      throw new NamespaceRefusal(
        `namespace registry ${p} is malformed (namespace "${name}" is not a record) — refusing to operate until it is repaired by hand; nothing written`,
      );
    }
    if (r.tokenHash !== undefined &&
        (typeof r.tokenHash !== "string" || !NAMESPACE_TOKEN_HASH_RE.test(r.tokenHash))) {
      // A malformed hash must fail closed like any other
      // registry corruption: treating it as "no token"
      // would silently drop the authentication boundary.
      throw new NamespaceRefusal(
        `namespace registry ${p} is malformed (namespace "${name}" has a malformed tokenHash) — refusing to operate until it is repaired by hand; nothing written`,
      );
    }
    namespaces[name] = {
      name,
      ...(typeof r.description === "string" && r.description
        ? { description: r.description }
        : {}),
      createdAt: typeof r.createdAt === "string" ? r.createdAt : "",
      ...(typeof r.tokenHash === "string" ? { tokenHash: r.tokenHash } : {}),
    };
  }
  return { v: 1, namespaces };
}

export function writeNamespaces(stateDir: string, store: NamespacesStore): void {
  fs.mkdirSync(stateDir, { recursive: true });
  atomicWriteFile(namespacesPath(stateDir), JSON.stringify(store, null, 1) + "\n");
}

/** Does this namespace exist? Default always does. */
export function namespaceExists(store: NamespacesStore, name: string): boolean {
  return name === DEFAULT_NAMESPACE || name in store.namespaces;
}

/** Validate a caller-selected namespace against the registry
 * (next-slices slice 4: the worker server selects a namespace
 * per request exactly as a Host does per process). Garbage
 * syntax and an unregistered name refuse named
 * NamespaceRefusal; a corrupt registry fails closed for every
 * caller including default (readNamespaces). Absent selection
 * is the caller's business — it resolves to default before
 * this check, so legacy callers keep working byte-identical. */
export function requireRegisteredNamespace(stateDir: string, name: unknown): string {
  const valid = validateNamespaceName(name);
  if (!namespaceExists(readNamespaces(stateDir), valid)) {
    throw new NamespaceRefusal(
      `namespace refused: no namespace ${JSON.stringify(valid)} in ${stateDir} — create it first: agentts namespace add ${valid} --state-dir ${stateDir}; nothing written`,
    );
  }
  return valid;
}

/** Validate a token being REGISTERED (add / set-token).
 * Refuses named; the refusal never echoes the token. */
export function validateNamespaceToken(token: unknown): string {
  if (
    typeof token !== "string" ||
    token.length < MIN_NAMESPACE_TOKEN_CHARS ||
    token.length > MAX_NAMESPACE_TOKEN_CHARS ||
    /[\s\u0000-\u001f\u007f]/.test(token)
  ) {
    throw new NamespaceRefusal(
      `namespace refused: token must be ${MIN_NAMESPACE_TOKEN_CHARS}-${MAX_NAMESPACE_TOKEN_CHARS} chars without whitespace or control characters (generate one, e.g. openssl rand -hex 32) — nothing written`,
    );
  }
  return token;
}

/** Hash a token for storage: salted SHA-256. The token is
 * a high-entropy machine secret (the length floor above),
 * so a fast hash with a per-namespace salt is the right
 * storage — verification runs per CLI invocation and per
 * server request (tick/get-job polling included), where a
 * password KDF would tax every poll. The plaintext is
 * never stored, journaled, or logged. */
export function hashNamespaceToken(token: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.createHash("sha256").update(`${salt}:${token}`).digest("hex");
  return `sha256:${salt}:${hash}`;
}

/** Constant-time check of a presented token against the
 * stored hash. A malformed stored hash never matches
 * (readNamespaces refuses it before this is reached). */
export function namespaceTokenMatches(storedHash: string, presented: unknown): boolean {
  if (typeof presented !== "string" || !presented) return false;
  const m = /^sha256:([0-9a-f]{32}):([0-9a-f]{64})$/.exec(storedHash);
  if (!m) return false;
  const actual = crypto.createHash("sha256").update(`${m[1]}:${presented}`).digest();
  const expected = Buffer.from(m[2], "hex");
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

/** Does operating in this namespace require a token?
 * Default never does (implicit, never stored — named). */
export function namespaceTokenRequired(stateDir: string, name: string): boolean {
  if (name === DEFAULT_NAMESPACE) return false;
  return readNamespaces(stateDir).namespaces[name]?.tokenHash !== undefined;
}

/** Authenticate a caller for one namespace (namespace-auth
 * slice): a namespace without a token passes untouched
 * (back-compat, named); a token namespace requires the
 * matching token — missing and wrong refuse named
 * NamespaceAuthRefusal, and another namespace's token is
 * simply wrong here. The refusal names the namespace and
 * the presentation forms, never the presented value. The
 * caller validates registration first
 * (requireRegisteredNamespace); an unregistered name has
 * no record and therefore no token, so this passes it —
 * registration refusal stays the caller's named error. */
export function requireNamespaceAuth(
  stateDir: string,
  name: string,
  presented: string | undefined,
): void {
  if (name === DEFAULT_NAMESPACE) return;
  const record = readNamespaces(stateDir).namespaces[name];
  if (!record?.tokenHash) return;
  if (presented === undefined || presented === "") {
    throw new NamespaceAuthRefusal(
      `namespace auth refused: namespace ${JSON.stringify(name)} requires a token — present it via --namespace-token / $AGENTTS_NAMESPACE_TOKEN (CLI) or the X-AgentTS-Namespace-Token header (worker server); nothing done`,
    );
  }
  if (!namespaceTokenMatches(record.tokenHash, presented)) {
    throw new NamespaceAuthRefusal(
      `namespace auth refused: wrong token for namespace ${JSON.stringify(name)} — nothing done`,
    );
  }
}

/** Public projection of a record: tokenHash stripped,
 * tokenRequired named. Every surface that prints or
 * returns a record to a caller goes through this. */
export function publicNamespaceRecord(record: NamespaceRecord): NamespaceRecord {
  const { tokenHash, ...rest } = record;
  return { ...rest, tokenRequired: tokenHash !== undefined };
}
