// artifacts — typed outputs passed by name (backlog slice 16).
//
// A workflow publishes a typed value under a NAME
// (putArtifact<Report>({ name: "report", value })) and another
// workflow — a later run, another process, after a restart —
// consumes it by that name (getArtifact<Report>({ name:
// "report" })) instead of threading the value through run
// inputs, files the author manages by hand, or a child run's
// return. The host owns the store (<stateDir>/artifacts/,
// one JSON file per name), validates the value against the
// producer's extracted type at put and against the consumer's
// extracted type at get, and journals both sides with the
// version + content hash, so the pass is provenance, not a
// side channel.
//
// Versions: every put appends a version (1-based, monotonic
// per name, content-hashed, previous hash chained). get
// defaults to the latest; { version: N } pins one. A put
// re-dispatched after a crash (same trapId, same value) is
// idempotent — it returns the version it already wrote
// instead of appending a duplicate, so a driver killed
// between the store write and the resume does not fork the
// history. History is capped (oldest versions pruned, named
// in the record); a pinned get of a pruned version refuses
// named, never silently serves the latest.
//
// Failure posture: unlike the trap cache (an optimization,
// corrupt = miss), an artifact is DATA another workflow
// depends on — a corrupt or mismatched record refuses named
// (ArtifactRefusal / ArtifactTypeMismatch, catchable at the
// call site) and is never overwritten by a get, never served
// as a guess. A put over a corrupt record also refuses: the
// history is the record, and silently resetting it would
// lose versions other runs may pin.
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { atomicWriteFile } from "./corruption";
import { DEFAULT_NAMESPACE } from "./namespaces";

/** Artifact names: a path-like handle (report, judge/verdict,
 * release-notes.v2) — segments of [A-Za-z0-9_-] joined by /
 * or ., never a dot-segment, so a name can never escape the
 * store dir or forge another name's file. */
export const ARTIFACT_NAME_RE = /^[A-Za-z][A-Za-z0-9_-]*([./][A-Za-z0-9][A-Za-z0-9_-]*)*$/;
export const MAX_ARTIFACT_NAME_CHARS = 128;
/** Value cap: artifacts are typed outputs (reports, verdicts,
 * plans), not blob storage — past 1 MiB of JSON the author
 * wants a file + a reference, refused named at put. */
export const MAX_ARTIFACT_VALUE_BYTES = 1024 * 1024;
/** Versions retained per name; older ones prune (named). */
export const MAX_ARTIFACT_VERSIONS = 32;
/** Distinct artifact names per state dir. */
export const MAX_ARTIFACTS = 1024;

export class ArtifactRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ArtifactRefusal";
  }
}

export function validateArtifactName(name: unknown): string {
  if (
    typeof name !== "string" ||
    name.length > MAX_ARTIFACT_NAME_CHARS ||
    !ARTIFACT_NAME_RE.test(name)
  ) {
    throw new ArtifactRefusal(
      `artifact refused: name ${JSON.stringify(name) ?? String(name)} is invalid — a name must match ${ARTIFACT_NAME_RE} and be at most ${MAX_ARTIFACT_NAME_CHARS} chars (e.g. "report", "judge/verdict") — nothing written or read`,
    );
  }
  return name;
}

/** One stored version of an artifact. */
export interface ArtifactVersion {
  version: number;
  value: unknown;
  /** sha256 of the canonical JSON of value. */
  hash: string;
  /** Hash of the previous version, or null for version 1. */
  previousHash: string | null;
  /** Producer's declared type name (putArtifact<T>), or null
   * for a CLI put (untyped JSON — the consumer's schema is
   * still enforced at get). */
  typeName: string | null;
  /** sha256 of the producer's extracted schema (canonical),
   * or null for a CLI put. Provenance: two producers of one
   * name with different schemas are visible here even when
   * their values both satisfy a consumer. */
  schemaHash: string | null;
  producerRunId: string | null;
  producerTrapId: string | null;
  putAt: string;
}

export interface ArtifactRecord {
  name: string;
  versions: ArtifactVersion[];
  /** Highest version pruned by the retention cap (0 = none). */
  prunedThrough: number;
}

/** What put returns / list shows: identity without the value. */
export interface ArtifactRef {
  name: string;
  version: number;
  hash: string;
  typeName: string | null;
  producerRunId: string | null;
  putAt: string;
}

/** The artifact store for one namespace (slice 20): the
 * default namespace keeps the legacy flat layout
 * (<stateDir>/artifacts/<name>.json); any other namespace
 * gets its own subdir, so the same artifact name in two
 * projects is two artifacts and neither can read the
 * other's. The namespace name regex (no dots/slashes)
 * makes it a safe path segment. */
export function artifactsDir(stateDir: string, namespace: string = DEFAULT_NAMESPACE): string {
  return namespace === DEFAULT_NAMESPACE
    ? path.join(stateDir, "artifacts")
    : path.join(stateDir, "artifacts", namespace);
}

function artifactPath(stateDir: string, name: string, namespace: string): string {
  // encodeURIComponent flattens / and . — one file per name,
  // no subdirs, no traversal (the name regex already forbids
  // dot-segments; this is belt and braces).
  return path.join(artifactsDir(stateDir, namespace), `${encodeURIComponent(name)}.json`);
}

/** Canonical JSON: sorted object keys, recursively — the
 * hash input, so key order never forks a hash. */
export function canonicalArtifactJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalArtifactJson).join(",")}]`;
  const keys = Object.keys(value as Record<string, unknown>).sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${canonicalArtifactJson((value as Record<string, unknown>)[k])}`)
    .join(",")}}`;
}

export function artifactHash(value: unknown): string {
  return crypto.createHash("sha256").update(canonicalArtifactJson(value)).digest("hex");
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/** Read one artifact record. Null when absent; a present but
 * corrupt/mismatched file refuses named — never treated as
 * absent (a get would then lie "not found", a put would
 * silently reset the history). */
export function readArtifact(stateDir: string, name: string, namespace: string = DEFAULT_NAMESPACE): ArtifactRecord | null {
  validateArtifactName(name);
  const p = artifactPath(stateDir, name, namespace);
  let raw: string;
  try {
    raw = fs.readFileSync(p, "utf8");
  } catch (e: any) {
    if (e?.code === "ENOENT") return null;
    throw new ArtifactRefusal(
      `artifact "${name}" refused: store file ${p} is unreadable (${e instanceof Error ? e.message : String(e)}) — nothing served or overwritten`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ArtifactRefusal(
      `artifact "${name}" refused: store file ${p} is corrupt (not JSON) — refusing to serve or overwrite it; fix or remove the file by hand`,
    );
  }
  if (
    !isRecord(parsed) ||
    parsed.name !== name ||
    !Array.isArray(parsed.versions) ||
    parsed.versions.length === 0 ||
    typeof parsed.prunedThrough !== "number"
  ) {
    throw new ArtifactRefusal(
      `artifact "${name}" refused: store file ${p} does not hold a well-formed artifact record for this name — refusing to serve or overwrite it`,
    );
  }
  let prevVersion = 0;
  for (const v of parsed.versions as any[]) {
    if (
      !isRecord(v) ||
      typeof v.version !== "number" ||
      !Number.isInteger(v.version) ||
      v.version <= prevVersion ||
      typeof v.hash !== "string" ||
      !("value" in v) ||
      artifactHash(v.value) !== v.hash
    ) {
      throw new ArtifactRefusal(
        `artifact "${name}" refused: stored version ${JSON.stringify(v?.version)} fails its integrity check (hash mismatch or malformed) — refusing to serve or overwrite it`,
      );
    }
    prevVersion = v.version;
  }
  return parsed as unknown as ArtifactRecord;
}

export interface PutArtifactOptions {
  typeName?: string | null;
  schemaHash?: string | null;
  producerRunId?: string | null;
  producerTrapId?: string | null;
}

/** Append a version. Idempotent per (producerTrapId, hash):
 * a re-dispatched put trap returns its existing version.
 * The caller (Host) holds the queue lock across read+write,
 * so concurrent puts serialize and versions never collide. */
export function putArtifact(
  stateDir: string,
  name: string,
  value: unknown,
  opts: PutArtifactOptions = {},
  namespace: string = DEFAULT_NAMESPACE,
): ArtifactRef & { idempotent: boolean } {
  validateArtifactName(name);
  const bytes = Buffer.byteLength(canonicalArtifactJson(value), "utf8");
  if (bytes > MAX_ARTIFACT_VALUE_BYTES) {
    throw new ArtifactRefusal(
      `artifact "${name}" refused: value is ${bytes} bytes of JSON, over the ${MAX_ARTIFACT_VALUE_BYTES}-byte cap — store a file and put a reference to it instead; nothing written`,
    );
  }
  const existing = readArtifact(stateDir, name, namespace);
  const hash = artifactHash(value);
  if (existing && opts.producerTrapId) {
    const prior = existing.versions.find((v) => v.producerTrapId === opts.producerTrapId);
    if (prior) {
      if (prior.hash !== hash) {
        throw new ArtifactRefusal(
          `artifact "${name}" refused: trap ${opts.producerTrapId} already put version ${prior.version} with different content — one trap execution puts one value; nothing written`,
        );
      }
      return { ...refOf(existing, prior), idempotent: true };
    }
  }
  if (!existing) {
    const dir = artifactsDir(stateDir, namespace);
    const count = fs.existsSync(dir)
      ? fs.readdirSync(dir, { withFileTypes: true }).filter((f) => f.isFile() && f.name.endsWith(".json")).length
      : 0;
    if (count >= MAX_ARTIFACTS) {
      throw new ArtifactRefusal(
        `artifact "${name}" refused: ${count} artifacts already stored, at the cap of ${MAX_ARTIFACTS} — nothing written`,
      );
    }
  }
  const versions = existing ? [...existing.versions] : [];
  const last = versions[versions.length - 1];
  const version: ArtifactVersion = {
    version: (last?.version ?? 0) + 1,
    value,
    hash,
    previousHash: last?.hash ?? null,
    typeName: opts.typeName ?? null,
    schemaHash: opts.schemaHash ?? null,
    producerRunId: opts.producerRunId ?? null,
    producerTrapId: opts.producerTrapId ?? null,
    putAt: new Date().toISOString(),
  };
  versions.push(version);
  let prunedThrough = existing?.prunedThrough ?? 0;
  while (versions.length > MAX_ARTIFACT_VERSIONS) {
    prunedThrough = versions.shift()!.version;
  }
  const record: ArtifactRecord = { name, versions, prunedThrough };
  fs.mkdirSync(artifactsDir(stateDir, namespace), { recursive: true });
  atomicWriteFile(artifactPath(stateDir, name, namespace), JSON.stringify(record, null, 1) + "\n");
  return { ...refOf(record, version), idempotent: false };
}

function refOf(record: ArtifactRecord, v: ArtifactVersion): ArtifactRef {
  return {
    name: record.name,
    version: v.version,
    hash: v.hash,
    typeName: v.typeName,
    producerRunId: v.producerRunId,
    putAt: v.putAt,
  };
}

/** Resolve a get: latest, or a pinned version. Every miss
 * refuses named with what exists — never a silent null. */
export function getArtifactVersion(
  stateDir: string,
  name: string,
  version?: number,
  namespace: string = DEFAULT_NAMESPACE,
): { record: ArtifactRecord; version: ArtifactVersion } {
  validateArtifactName(name);
  if (version !== undefined && (!Number.isInteger(version) || version < 1)) {
    throw new ArtifactRefusal(
      `artifact "${name}" refused: version must be an integer >= 1, got ${JSON.stringify(version) ?? String(version)} — nothing read`,
    );
  }
  const record = readArtifact(stateDir, name, namespace);
  if (!record) {
    throw new ArtifactRefusal(
      `artifact "${name}" not found: no workflow has put it in ${stateDir} — put it first (putArtifact / agentts artifact put), then get it by name`,
    );
  }
  const latest = record.versions[record.versions.length - 1];
  if (version === undefined) return { record, version: latest };
  const found = record.versions.find((v) => v.version === version);
  if (!found) {
    throw new ArtifactRefusal(
      version <= record.prunedThrough
        ? `artifact "${name}" version ${version} was pruned (retention keeps the last ${MAX_ARTIFACT_VERSIONS} versions; oldest retained is ${record.versions[0].version}, latest is ${latest.version}) — pin a retained version or get the latest`
        : `artifact "${name}" has no version ${version} (latest is ${latest.version}) — nothing read`,
    );
  }
  return { record, version: found };
}

/** Every artifact's latest ref + version count, name-sorted.
 * A corrupt file is named in `corrupt`, never hidden and
 * never fatal to listing the rest. */
export function listArtifacts(stateDir: string, namespace: string = DEFAULT_NAMESPACE): {
  artifacts: (ArtifactRef & { versions: number; prunedThrough: number })[];
  corrupt: { file: string; detail: string }[];
} {
  const dir = artifactsDir(stateDir, namespace);
  if (!fs.existsSync(dir)) return { artifacts: [], corrupt: [] };
  const artifacts: (ArtifactRef & { versions: number; prunedThrough: number })[] = [];
  const corrupt: { file: string; detail: string }[] = [];
  // Files only: the default store's subdirs are other
  // namespaces' stores (slice 20), never this one's artifacts.
  for (const file of fs.readdirSync(dir, { withFileTypes: true }).filter((f) => f.isFile() && f.name.endsWith(".json")).map((f) => f.name).sort()) {
    const name = decodeURIComponent(file.slice(0, -".json".length));
    try {
      const record = readArtifact(stateDir, name, namespace);
      if (!record) continue;
      const latest = record.versions[record.versions.length - 1];
      artifacts.push({
        ...refOf(record, latest),
        versions: record.versions.length,
        prunedThrough: record.prunedThrough,
      });
    } catch (e) {
      corrupt.push({ file, detail: e instanceof Error ? e.message : String(e) });
    }
  }
  artifacts.sort((a, b) => a.name.localeCompare(b.name));
  return { artifacts, corrupt };
}
