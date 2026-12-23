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
// What namespaces are NOT: an authentication boundary.
// Anyone with state-dir access can pass --namespace; this
// stops projects stepping on each other by accident (the
// CAMwise rules firing on AgentTS work and vice versa),
// it does not stop a deliberate operator. The driver lock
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

export class NamespaceRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NamespaceRefusal";
  }
}

export interface NamespaceRecord {
  name: string;
  description?: string;
  createdAt: string;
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
    namespaces[name] = {
      name,
      ...(typeof r.description === "string" && r.description
        ? { description: r.description }
        : {}),
      createdAt: typeof r.createdAt === "string" ? r.createdAt : "",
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
