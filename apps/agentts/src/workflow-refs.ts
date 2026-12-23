// workflow-refs — reusable versioned workflows (next-slices
// 2026-12-23 slice 7).
//
// A workflow can be PUBLISHED under an immutable pinned ref
// `name@version` (e.g. `judge@1.2.0`, `fleet/triage@0.3.1`)
// and later called/submitted by that ref — from another
// repo, another state dir, another process — instead of by
// literal file path:
//
//   agentts workflow publish judge@1.2.0 ./judge.ts \
//     [--input-schema JSON] [--output-schema JSON] \
//     [--registry-dir DIR]
//   agentts run --ref judge@1.2.0 --input '{...}' [--registry-dir DIR]
//   run<In, Out>({ workflow: "ref:judge@1.2.0", input })  // in-workflow
//
// Semantics (the contract):
//  - PINNED ONLY. A bare name (`judge`) and `judge@latest`
//    are refused named as unpinned — there is no mutable tag
//    to drift under a caller. The version is semver-shaped
//    `MAJOR.MINOR.PATCH` with an optional `-pre`/`+build`
//    suffix; anything else (garbage, path traversal, empty
//    segments) is refused named before anything is read or
//    written.
//  - IMMUTABLE TAG. Re-publishing the same name@version with
//    the same frozen source + same declared schemas is
//    idempotent (returns the existing record, named as
//    already-published); with different source or schemas it
//    is refused named and the registry is untouched. A new
//    version is a new ref — history is never rewritten.
//  - SOURCE SNAPSHOT, NOT A POINTER. Publish copies the
//    workflow's frozen closure (entry + transitive relative
//    imports + the agentts module, exactly the BRA-71
//    freeze set) into the registry, content-addressed by
//    the closure hash. Resolving a ref verifies the stored
//    bytes still hash to the recorded closure hash — a
//    tampered or truncated registry source refuses named,
//    never silently runs different code. The original file
//    may move or change afterwards; the ref still runs the
//    published bytes, and submitting by ref freezes them
//    into the run as today.
//  - TYPED CONTRACT. Publish records the entry's extracted
//    input/output types and JSON schemas. A publisher may
//    declare STRICTER input/output JSON schemas
//    (--input-schema/--output-schema); the declared schema
//    is then the contract: checked at submit (input
//    mismatch refused named, nothing enqueued) and at
//    settle (output mismatch is a named run failure, never
//    a silent done). Absent a declared schema, the
//    extracted entry schema is the contract (the same
//    validation an ordinary submit/result already does).
//    A garbage/oversize/uncompilable declared schema is
//    refused named at publish, nothing written.
//  - REGISTRY LOCATION + NAMESPACE. Default registry:
//    <stateDir>/workflow-refs/. `--registry-dir DIR` (or
//    $AGENTTS_WORKFLOW_REGISTRY_DIR, or Host config) names a
//    shared registry so another repo/state dir resolves the
//    same refs — that is the across-repos route. Inside a
//    registry, refs are namespace-scoped like every other
//    registry (store/artifacts/environments): one manifest
//    per namespace, and a ref published in another
//    namespace answers exactly like an unknown ref.
//  - FAIL CLOSED. A corrupt/malformed manifest refuses
//    named on every verb and is never treated as empty
//    (that would orphan every published ref and let a
//    re-publish rewrite a tag). Publish is a
//    read-modify-write under a registry lock dir, so two
//    concurrent publishers cannot both win one tag with
//    different content.
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import Ajv from "ajv";
import { canonicalArtifactJson } from "./artifacts";
import { atomicWriteFile } from "./corruption";
import { DEFAULT_NAMESPACE } from "./namespaces";

/** Workflow names: a path-like handle (judge, fleet/triage)
 * of lowercase segments — no dots, no empty segment, never
 * a dot-segment, so a name can never traverse. */
export const WORKFLOW_REF_NAME_RE = /^[a-z][a-z0-9_-]*(\/[a-z][a-z0-9_-]*)*$/;
export const MAX_WORKFLOW_REF_NAME_CHARS = 128;
/** Versions are pinned semver-shaped tags, never `latest`. */
export const WORKFLOW_REF_VERSION_RE =
  /^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z]+(\.[0-9A-Za-z]+)*)?(\+[0-9A-Za-z]+(\.[0-9A-Za-z]+)*)?$/;
export const MAX_WORKFLOW_REF_VERSION_CHARS = 64;
export const MAX_WORKFLOW_REF_CHARS = 200;
/** Declared schema cap: a contract, not a program. */
export const MAX_WORKFLOW_REF_SCHEMA_BYTES = 32 * 1024;
export const MAX_WORKFLOW_REF_SCHEMA_DEPTH = 16;
/** Frozen closure cap at publish: source, not blob storage. */
export const MAX_WORKFLOW_REF_SOURCE_BYTES = 8 * 1024 * 1024;
export const MAX_WORKFLOW_REF_SOURCE_FILES = 512;
/** Distinct refs per namespace in one registry. */
export const MAX_WORKFLOW_REFS = 1024;

export class WorkflowRefRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkflowRefRefusal";
  }
}

export interface WorkflowRefParts {
  name: string;
  version: string;
  /** Canonical `name@version`. */
  ref: string;
}

/** One published ref, as recorded in the manifest and
 * returned to callers. `inputSchema`/`outputSchema` are the
 * DECLARED schemas (null = none declared; the extracted
 * entry schema is then the contract). */
export interface WorkflowRefRecord {
  ref: string;
  name: string;
  version: string;
  namespace: string;
  /** Closure hash of the frozen source snapshot. */
  hash: string;
  /** Entry file, relative to sources/<hash>/. */
  entryRel: string;
  /** Every file in the snapshot, relative + sorted — the
   * hash recomputation set (tamper evidence). */
  files: string[];
  inputType: string | null;
  outputType: string;
  inputSchema: unknown | null;
  outputSchema: unknown | null;
  /** Where the publisher's file lived (provenance only —
   * resolution never reads it). */
  sourcePath: string;
  publishedAt: string;
}

interface WorkflowRefsFile {
  v: 1;
  namespace: string;
  refs: Record<string, WorkflowRefRecord>;
}

function describe(value: unknown): string {
  const s = JSON.stringify(value) ?? String(value);
  return s.length > 120 ? `${s.slice(0, 117)}...` : s;
}

/** Parse + validate a pinned ref. Bare names and @latest
 * refuse as UNPINNED (the done-condition: an unpinned call
 * must never silently resolve to whatever is newest);
 * garbage/traversal refuses as invalid. `what` prefixes
 * the refusal ("workflow publish", "run --ref", ...). */
export function parseWorkflowRef(ref: unknown, what = "workflow ref"): WorkflowRefParts {
  if (typeof ref !== "string" || ref.length === 0 || ref.length > MAX_WORKFLOW_REF_CHARS) {
    throw new WorkflowRefRefusal(
      `${what} refused: ref ${describe(ref)} is invalid — a pinned ref is name@version (e.g. "judge@1.2.0"), at most ${MAX_WORKFLOW_REF_CHARS} chars; nothing done`,
    );
  }
  const at = ref.lastIndexOf("@");
  if (at < 0) {
    throw new WorkflowRefRefusal(
      `${what} refused: ref ${JSON.stringify(ref)} is unpinned — name the exact version (e.g. "${ref}@1.0.0"); a bare name never resolves to the newest published version; nothing done`,
    );
  }
  const name = ref.slice(0, at);
  const version = ref.slice(at + 1);
  if (version === "latest" || version === "") {
    throw new WorkflowRefRefusal(
      `${what} refused: ref ${JSON.stringify(ref)} is unpinned — "@latest" is a mutable tag and is never resolved; name the exact version (e.g. "${name}@1.0.0"); nothing done`,
    );
  }
  if (
    name.length > MAX_WORKFLOW_REF_NAME_CHARS ||
    !WORKFLOW_REF_NAME_RE.test(name)
  ) {
    throw new WorkflowRefRefusal(
      `${what} refused: ref name ${JSON.stringify(name)} is invalid — a name must match ${WORKFLOW_REF_NAME_RE} and be at most ${MAX_WORKFLOW_REF_NAME_CHARS} chars (e.g. "judge", "fleet/triage"); nothing done`,
    );
  }
  if (
    version.length > MAX_WORKFLOW_REF_VERSION_CHARS ||
    !WORKFLOW_REF_VERSION_RE.test(version)
  ) {
    throw new WorkflowRefRefusal(
      `${what} refused: ref version ${JSON.stringify(version)} is invalid — a version is a pinned semver tag MAJOR.MINOR.PATCH with optional -pre/+build (e.g. "1.2.0", "0.3.1-rc.1"), at most ${MAX_WORKFLOW_REF_VERSION_CHARS} chars; nothing done`,
    );
  }
  return { name, version, ref: `${name}@${version}` };
}

/** Is this run() workflow literal a ref call? `ref:name@ver`. */
export function isWorkflowRefLiteral(workflow: string): boolean {
  return workflow.startsWith("ref:");
}

/** Validate a declared input/output JSON schema at publish:
 * a plain JSON object, bounded size/depth, no prototype
 * keys, and compilable by the same AJV the boundary uses
 * (an unresolvable $ref fails here, not at settle). Returns
 * a clean deep copy. */
export function validateDeclaredSchema(
  schema: unknown,
  what: string,
): Record<string, unknown> {
  const walk = (v: unknown, at: string, depth: number): unknown => {
    if (v === null || typeof v === "boolean" || typeof v === "string") return v;
    if (typeof v === "number") {
      if (!Number.isFinite(v)) {
        throw new WorkflowRefRefusal(
          `${what} refused: schema number at ${at} must be finite; nothing published`,
        );
      }
      return v;
    }
    if (depth > MAX_WORKFLOW_REF_SCHEMA_DEPTH) {
      throw new WorkflowRefRefusal(
        `${what} refused: schema nests deeper than ${MAX_WORKFLOW_REF_SCHEMA_DEPTH} levels at ${at}; nothing published`,
      );
    }
    if (Array.isArray(v)) return v.map((item, i) => walk(item, `${at}[${i}]`, depth + 1));
    if (typeof v === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
        if (k === "__proto__" || k === "constructor" || k === "prototype") {
          throw new WorkflowRefRefusal(
            `${what} refused: schema key ${JSON.stringify(k)} at ${at} is a prototype key — never stored; nothing published`,
          );
        }
        out[k] = walk(val, `${at}.${k}`, depth + 1);
      }
      return out;
    }
    throw new WorkflowRefRefusal(
      `${what} refused: schema value at ${at} is ${describe(v)} — a schema must be JSON; nothing published`,
    );
  };
  if (schema === null || typeof schema !== "object" || Array.isArray(schema)) {
    throw new WorkflowRefRefusal(
      `${what} refused: schema must be a JSON-schema object (got ${describe(schema)}) — e.g. {"type":"object","required":["label"],"properties":{"label":{"type":"string"}}}; nothing published`,
    );
  }
  const clean = walk(schema, "$", 0) as Record<string, unknown>;
  const bytes = Buffer.byteLength(canonicalArtifactJson(clean), "utf8");
  if (bytes > MAX_WORKFLOW_REF_SCHEMA_BYTES) {
    throw new WorkflowRefRefusal(
      `${what} refused: schema is ${bytes} bytes of JSON, over the ${MAX_WORKFLOW_REF_SCHEMA_BYTES}-byte cap — a contract, not a program; nothing published`,
    );
  }
  try {
    new Ajv({ allErrors: true, strict: false }).compile(clean);
  } catch (e) {
    throw new WorkflowRefRefusal(
      `${what} refused: schema does not compile as JSON schema (${e instanceof Error ? e.message : String(e)}) — fix the schema; nothing published`,
    );
  }
  return clean;
}

/** The registry dir for a state dir + optional explicit
 * override: explicit wins, then $AGENTTS_WORKFLOW_REGISTRY_DIR,
 * then <stateDir>/workflow-refs. */
export function workflowRegistryDir(
  stateDir: string,
  explicit?: string,
): string {
  const dir =
    explicit ?? process.env.AGENTTS_WORKFLOW_REGISTRY_DIR ?? undefined;
  if (dir !== undefined) {
    if (typeof dir !== "string" || dir.trim().length === 0 || /[\u0000-\u001f\u007f]/.test(dir)) {
      throw new WorkflowRefRefusal(
        `workflow registry refused: registry dir ${describe(dir)} is invalid — name a directory path; nothing done`,
      );
    }
    return path.resolve(dir);
  }
  return path.join(stateDir, "workflow-refs");
}

export function workflowRefsManifestPath(
  registryDir: string,
  namespace: string = DEFAULT_NAMESPACE,
): string {
  // The namespace name regex (no dots/slashes) makes it a
  // safe path segment, as with the store.
  return path.join(registryDir, `${namespace}.json`);
}

function validateRecord(
  raw: unknown,
  namespace: string,
  manifestPath: string,
): WorkflowRefRecord {
  const bad = (why: string): never => {
    throw new WorkflowRefRefusal(
      `workflow registry ${manifestPath} is malformed (${why}) — refusing to publish or resolve until it is repaired by hand; nothing done`,
    );
  };
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) bad("a ref record is not an object");
  const r = raw as Record<string, unknown>;
  let parts: WorkflowRefParts;
  try {
    parts = parseWorkflowRef(r.ref, "workflow registry");
  } catch {
    return bad(`record ref ${describe(r.ref)} is not a pinned ref`);
  }
  if (r.name !== parts.name || r.version !== parts.version) bad(`record ${parts.ref} name/version disagree with its ref`);
  if (r.namespace !== namespace) bad(`record ${parts.ref} records namespace ${describe(r.namespace)}`);
  if (typeof r.hash !== "string" || !/^[0-9a-f]{64}$/.test(r.hash)) bad(`record ${parts.ref} hash is not a sha256`);
  if (
    typeof r.entryRel !== "string" ||
    r.entryRel.length === 0 ||
    path.isAbsolute(r.entryRel) ||
    r.entryRel.split(/[\\/]/).includes("..")
  ) {
    bad(`record ${parts.ref} entryRel ${describe(r.entryRel)} escapes the source snapshot`);
  }
  if (
    !Array.isArray(r.files) ||
    r.files.length === 0 ||
    r.files.length > MAX_WORKFLOW_REF_SOURCE_FILES ||
    !r.files.every(
      (f) =>
        typeof f === "string" &&
        f.length > 0 &&
        !path.isAbsolute(f) &&
        !f.split(/[\\/]/).includes(".."),
    )
  ) {
    bad(`record ${parts.ref} files list is malformed`);
  }
  if (!(r.files as string[]).includes(r.entryRel as string)) {
    bad(`record ${parts.ref} entryRel is not in its files list`);
  }
  if (r.inputType !== null && typeof r.inputType !== "string") bad(`record ${parts.ref} inputType is malformed`);
  if (typeof r.outputType !== "string") bad(`record ${parts.ref} outputType is malformed`);
  for (const key of ["inputSchema", "outputSchema"] as const) {
    if (r[key] !== null) {
      try {
        validateDeclaredSchema(r[key], "workflow registry");
      } catch {
        bad(`record ${parts.ref} ${key} is not a valid declared schema`);
      }
    }
  }
  if (typeof r.sourcePath !== "string" || typeof r.publishedAt !== "string") {
    bad(`record ${parts.ref} provenance is malformed`);
  }
  return r as unknown as WorkflowRefRecord;
}

/** Read one namespace's manifest. Absent = no refs yet. A
 * corrupt/malformed manifest refuses named (fail closed):
 * treating it as empty would orphan published refs and let
 * a re-publish silently rewrite an immutable tag. */
export function readWorkflowRefs(
  registryDir: string,
  namespace: string = DEFAULT_NAMESPACE,
): WorkflowRefRecord[] {
  const p = workflowRefsManifestPath(registryDir, namespace);
  if (!fs.existsSync(p)) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(p, "utf8"));
  } catch (e) {
    throw new WorkflowRefRefusal(
      `workflow registry ${p} is corrupt (${e instanceof Error ? e.message : String(e)}) — refusing to publish or resolve until it is repaired by hand; nothing done`,
    );
  }
  const file = parsed as Partial<WorkflowRefsFile> | null;
  if (
    file === null ||
    typeof file !== "object" ||
    file.v !== 1 ||
    file.namespace !== namespace ||
    file.refs === null ||
    typeof file.refs !== "object" ||
    Array.isArray(file.refs)
  ) {
    throw new WorkflowRefRefusal(
      `workflow registry ${p} is malformed (expected {v:1, namespace:${JSON.stringify(namespace)}, refs:{...}}) — refusing to publish or resolve until it is repaired by hand; nothing done`,
    );
  }
  const out: WorkflowRefRecord[] = [];
  for (const [key, raw] of Object.entries(file.refs)) {
    const rec = validateRecord(raw, namespace, p);
    if (rec.ref !== key) {
      throw new WorkflowRefRefusal(
        `workflow registry ${p} is malformed (record key ${JSON.stringify(key)} holds ref ${JSON.stringify(rec.ref)}) — refusing to publish or resolve until it is repaired by hand; nothing done`,
      );
    }
    out.push(rec);
  }
  return out.sort((a, b) => (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0));
}

function writeWorkflowRefs(
  registryDir: string,
  namespace: string,
  records: WorkflowRefRecord[],
): void {
  fs.mkdirSync(registryDir, { recursive: true });
  const refs: Record<string, WorkflowRefRecord> = {};
  for (const r of records) refs[r.ref] = r;
  const file: WorkflowRefsFile = { v: 1, namespace, refs };
  atomicWriteFile(
    workflowRefsManifestPath(registryDir, namespace),
    JSON.stringify(file, null, 2),
  );
}

/** Registry lock: a mkdir lock dir (the queue-lock shape),
 * so concurrent publishers in different processes/repos
 * serialize the manifest read-modify-write and one tag
 * cannot be won twice with different content. A lock held
 * by a dead pid, or older than the stale bound, is broken
 * loudly; a live holder past the wait bound refuses named. */
const REGISTRY_LOCK_WAIT_MS = 10_000;
const REGISTRY_LOCK_STALE_MS = 30_000;
export function withWorkflowRegistryLock<T>(registryDir: string, fn: () => T): T {
  fs.mkdirSync(registryDir, { recursive: true });
  const dir = path.join(registryDir, ".publish.lock");
  const deadline = Date.now() + REGISTRY_LOCK_WAIT_MS;
  for (;;) {
    try {
      fs.mkdirSync(dir);
      break;
    } catch (e: any) {
      if (e?.code !== "EEXIST") throw e;
      let holderPid: number | null = null;
      let startedAt = 0;
      try {
        const holder = JSON.parse(fs.readFileSync(path.join(dir, "holder.json"), "utf8"));
        if (typeof holder?.pid === "number") holderPid = holder.pid;
        startedAt = Date.parse(holder?.startedAt ?? "") || 0;
      } catch {
        /* no readable holder record yet */
      }
      let alive = false;
      if (holderPid !== null) {
        try {
          process.kill(holderPid, 0);
          alive = true;
        } catch {
          alive = false;
        }
      }
      const ageMs = startedAt ? Date.now() - startedAt : Number.POSITIVE_INFINITY;
      if (alive && ageMs <= REGISTRY_LOCK_STALE_MS) {
        if (Date.now() >= deadline) {
          throw new WorkflowRefRefusal(
            `workflow registry refused: publish lock for ${registryDir} held by a live publisher (pid ${holderPid}) for over ${REGISTRY_LOCK_WAIT_MS / 1000}s — retry the publish; nothing published`,
          );
        }
        Bun.sleepSync(25);
        continue;
      }
      console.error(
        `WARNING: breaking a stale workflow-registry publish lock for ${registryDir} (holder pid ${holderPid ?? "?"})`,
      );
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        /* fall through to the retry */
      }
    }
  }
  try {
    fs.writeFileSync(
      path.join(dir, "holder.json"),
      JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }, null, 2),
    );
    return fn();
  } finally {
    try {
      const holder = JSON.parse(fs.readFileSync(path.join(dir, "holder.json"), "utf8"));
      if (holder?.pid === process.pid) fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* lock already gone */
    }
  }
}

/** Every file under a frozen closure dir, relative + sorted
 * — exactly the freeze hash's input set. */
export function listSourceFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const name of fs.readdirSync(dir).sort()) {
      const abs = path.join(dir, name);
      const st = fs.lstatSync(abs);
      if (st.isDirectory()) walk(abs);
      else if (st.isFile()) out.push(path.relative(root, abs));
    }
  };
  walk(root);
  return out.sort();
}

/** Recompute the BRA-71 closure hash over a snapshot dir:
 * sha256 of (rel, NUL, content, NUL) per sorted rel — the
 * same construction freezeWorkflow uses, so a registry
 * snapshot verifies against the recorded hash byte for byte. */
export function sourceSnapshotHash(root: string, files: string[]): string {
  const h = crypto.createHash("sha256");
  for (const rel of [...files].sort()) {
    h.update(rel);
    h.update("\0");
    h.update(fs.readFileSync(path.join(root, rel)));
    h.update("\0");
  }
  return h.digest("hex");
}

export function workflowRefSourceDir(registryDir: string, hash: string): string {
  return path.join(registryDir, "sources", hash);
}

/** Copy a frozen closure into the registry, content-
 * addressed. Idempotent when the identical snapshot is
 * already there (verified); a present-but-different dir
 * under the hash refuses named (tamper/corruption), never
 * overwritten silently. Returns the snapshot's file list. */
export function installWorkflowRefSource(
  registryDir: string,
  frozenDir: string,
  hash: string,
  what: string,
): string[] {
  const files = listSourceFiles(frozenDir);
  if (files.length === 0 || files.length > MAX_WORKFLOW_REF_SOURCE_FILES) {
    throw new WorkflowRefRefusal(
      `${what} refused: workflow closure has ${files.length} files (cap ${MAX_WORKFLOW_REF_SOURCE_FILES}) — nothing published`,
    );
  }
  let bytes = 0;
  for (const rel of files) bytes += fs.statSync(path.join(frozenDir, rel)).size;
  if (bytes > MAX_WORKFLOW_REF_SOURCE_BYTES) {
    throw new WorkflowRefRefusal(
      `${what} refused: workflow closure is ${bytes} bytes, over the ${MAX_WORKFLOW_REF_SOURCE_BYTES}-byte publish cap — nothing published`,
    );
  }
  if (sourceSnapshotHash(frozenDir, files) !== hash) {
    throw new WorkflowRefRefusal(
      `${what} refused: frozen closure does not hash to ${hash.slice(0, 12)}… — refusing to publish unverified source; nothing published`,
    );
  }
  const destDir = workflowRefSourceDir(registryDir, hash);
  if (fs.existsSync(destDir)) {
    verifyWorkflowRefSource(registryDir, { hash, files }, what);
    return files;
  }
  fs.mkdirSync(path.dirname(destDir), { recursive: true });
  const tmp = path.join(path.dirname(destDir), `.tmp-${hash}-${process.pid}`);
  fs.rmSync(tmp, { recursive: true, force: true });
  try {
    for (const rel of files) {
      const dest = path.join(tmp, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(path.join(frozenDir, rel), dest);
    }
    if (fs.existsSync(destDir)) {
      // Lost a race with an identical publish: verify + keep.
      verifyWorkflowRefSource(registryDir, { hash, files }, what);
    } else {
      fs.renameSync(tmp, destDir);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return files;
}

/** Verify a stored snapshot still hashes to the recorded
 * closure hash over exactly the recorded files. Missing or
 * tampered bytes refuse named — a ref never silently runs
 * different code than was published. */
export function verifyWorkflowRefSource(
  registryDir: string,
  rec: { hash: string; files: string[] },
  what: string,
): string {
  const dir = workflowRefSourceDir(registryDir, rec.hash);
  for (const rel of rec.files) {
    if (!fs.existsSync(path.join(dir, rel))) {
      throw new WorkflowRefRefusal(
        `${what} refused: registry source snapshot ${rec.hash.slice(0, 12)}… is missing ${JSON.stringify(rel)} under ${dir} — the registry is incomplete; restore it or re-publish under a new version; nothing done`,
      );
    }
  }
  const actual = sourceSnapshotHash(dir, rec.files);
  if (actual !== rec.hash) {
    throw new WorkflowRefRefusal(
      `${what} refused: registry source snapshot under ${dir} hashes to ${actual.slice(0, 12)}…, not the published ${rec.hash.slice(0, 12)}… — the registry was tampered with or corrupted; refusing to run different code under a pinned ref; nothing done`,
    );
  }
  return dir;
}

/** Publish one record under the registry lock. The caller
 * (Host) froze + extracted the workflow and installed the
 * source snapshot first; this is the atomic tag claim:
 * same ref + same hash + same declared schemas = idempotent
 * (alreadyPublished), same ref + anything different =
 * refused named, manifest untouched. */
export function publishWorkflowRefRecord(
  registryDir: string,
  record: WorkflowRefRecord,
  what: string,
): { record: WorkflowRefRecord; alreadyPublished: boolean } {
  return withWorkflowRegistryLock(registryDir, () => {
    const records = readWorkflowRefs(registryDir, record.namespace);
    const existing = records.find((r) => r.ref === record.ref);
    if (existing) {
      const same =
        existing.hash === record.hash &&
        canonicalArtifactJson(existing.inputSchema) ===
          canonicalArtifactJson(record.inputSchema) &&
        canonicalArtifactJson(existing.outputSchema) ===
          canonicalArtifactJson(record.outputSchema);
      if (!same) {
        throw new WorkflowRefRefusal(
          `${what} refused: ${record.ref} is already published with different ${existing.hash !== record.hash ? "source" : "declared schemas"} (published ${existing.publishedAt}, hash ${existing.hash.slice(0, 12)}…) — a pinned tag is immutable; publish a new version instead; nothing published`,
        );
      }
      return { record: existing, alreadyPublished: true };
    }
    if (records.length >= MAX_WORKFLOW_REFS) {
      throw new WorkflowRefRefusal(
        `${what} refused: namespace ${JSON.stringify(record.namespace)} already holds ${records.length} published refs (cap ${MAX_WORKFLOW_REFS}) — nothing published`,
      );
    }
    records.push(record);
    writeWorkflowRefs(registryDir, record.namespace, records);
    return { record, alreadyPublished: false };
  });
}

/** Resolve a pinned ref in one namespace. Unknown name or
 * version refuses named (listing what IS published under
 * that name, when anything is); another namespace's ref
 * answers exactly like an unknown one. Verifies the source
 * snapshot bytes before returning the entry path. */
export function resolveWorkflowRef(
  registryDir: string,
  namespace: string,
  ref: unknown,
  what: string,
): { record: WorkflowRefRecord; entryPath: string } {
  const parts = parseWorkflowRef(ref, what);
  const records = readWorkflowRefs(registryDir, namespace);
  const record = records.find((r) => r.ref === parts.ref);
  if (!record) {
    const versions = records.filter((r) => r.name === parts.name).map((r) => r.version);
    throw new WorkflowRefRefusal(
      versions.length
        ? `${what} refused: workflow ref ${parts.ref} is not published in namespace ${JSON.stringify(namespace)} (published versions of ${JSON.stringify(parts.name)}: ${versions.join(", ")}) — nothing done`
        : `${what} refused: workflow ref ${parts.ref} is not published in namespace ${JSON.stringify(namespace)} — publish it first (agentts workflow publish ${parts.ref} <workflow.ts>); nothing done`,
    );
  }
  const dir = verifyWorkflowRefSource(registryDir, record, what);
  return { record, entryPath: path.join(dir, record.entryRel) };
}
