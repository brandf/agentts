// environments — secrets + protected targets (backlog slice 18).
//
// A named environment (GHA environments, adapted) is a deploy
// target a workflow names on an exec trap:
//
//   exec({ cmd: "./deploy.sh", environment: "prod",
//          secrets: ["API_KEY"] })
//
// The environment record lives in <stateDir>/environments.json
// and holds NO secret values, ever — only, per secret, the NAME
// of the host environment variable the value is read from at
// dispatch time:
//
//   agentts env add prod --protected --secret API_KEY=PROD_API_KEY
//
// Injection is env-only: the host resolves the value from its
// own process env at dispatch and hands it to the adapter in
// TrapContext.env, which the adapter merges into the exec
// child's process environment — and nowhere else. The value
// never crosses into the workflow (the trap arg carries names
// only), never enters the journal, queue, snapshot, or trap
// cache, and any occurrence in the exec's stdout/stderr (or a
// later journal event for the run) is masked to "***" before
// it is recorded or resumed (maskSecrets). A command that
// transforms the value (base64, split, reversed) can still
// exfiltrate it — the same limit GHA masking has; the record
// at least never carries the literal.
//
// Protected targets are gated by the HOST, not by workflow
// politeness: the first exec naming a protected environment in
// a run holds like a human gate (no adapter auto-answers it,
// --gates auto included) until deliver-gate / inbox resume
// answers yes/no. The approval is journaled
// (environment-approved) and covers the run; a denial
// (environment-denied) refuses that exec named and the next
// exec naming the target gates again. The secret value is not
// even read from the host env until approval lands.
//
// Fail-closed everywhere: an unknown environment, an
// undeclared secret, a host variable that is unset/empty, a
// corrupt store, secrets on a non-exec trap, cache/stream
// combined with secrets — all refused named
// (EnvironmentRefusal, catchable at the call site), nothing
// dispatched. Declared host variables are also STRIPPED from
// every exec/job child environment unless injected for that
// trap: children inherit the driver's env by default, and
// without the strip any plain exec could read the secret the
// gate was protecting.
import * as fs from "node:fs";
import * as path from "node:path";
import { atomicWriteFile } from "./corruption";
import { DEFAULT_NAMESPACE, namespaceOf, validateNamespaceName } from "./namespaces";

/** Environment names: a target handle (prod, staging-eu). */
export const ENVIRONMENT_NAME_RE = /^[A-Za-z][A-Za-z0-9_-]*$/;
export const MAX_ENVIRONMENT_NAME_CHARS = 64;
/** Secret / host variable names: POSIX env names. */
export const SECRET_NAME_RE = /^[A-Z_][A-Z0-9_]*$/;
export const MAX_SECRET_NAME_CHARS = 128;
/** Caps: hand-authored targets, not a vault. */
export const MAX_ENVIRONMENTS = 256;
export const MAX_SECRETS_PER_ENVIRONMENT = 64;
export const MAX_SECRETS_PER_EXEC = 32;

export class EnvironmentRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EnvironmentRefusal";
  }
}

export interface EnvironmentRecord {
  name: string;
  /** Owning namespace (slice 20): an environment is defined
   * per project — the same target name in two namespaces is
   * two records with two secret mappings, and a run can
   * only name its own namespace's targets. Absent = the
   * default namespace (records written before slice 20).
   * The store key is the bare name for default (legacy
   * layout) and "<namespace>/<name>" otherwise. */
  namespace?: string;
  /** Protected targets gate on first use per run (host-held). */
  protected: boolean;
  /** Injected env name -> host env var name the value is read
   * from at dispatch. Values are never stored. */
  secrets: Record<string, string>;
  createdAt: string;
  updatedAt: string;
}

export interface EnvironmentsStore {
  v: 1;
  environments: Record<string, EnvironmentRecord>;
}

export function environmentsPath(stateDir: string): string {
  return path.join(stateDir, "environments.json");
}

/** Store key for one namespace's environment (slice 20). */
export function environmentKey(namespace: string, name: string): string {
  return namespace === DEFAULT_NAMESPACE ? name : `${namespace}/${name}`;
}

/** The record for `name` in `namespace`, or undefined. A
 * same-named target in another namespace is invisible —
 * exactly like an undefined one. */
export function environmentIn(
  store: EnvironmentsStore,
  namespace: string,
  name: string,
): EnvironmentRecord | undefined {
  return store.environments[environmentKey(namespace, name)];
}

/** Every environment defined in `namespace`, name-sorted. */
export function environmentsIn(
  store: EnvironmentsStore,
  namespace: string,
): EnvironmentRecord[] {
  return Object.values(store.environments)
    .filter((rec) => namespaceOf(rec) === namespace)
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function validateEnvironmentName(name: unknown): string {
  if (
    typeof name !== "string" ||
    name.length > MAX_ENVIRONMENT_NAME_CHARS ||
    !ENVIRONMENT_NAME_RE.test(name)
  ) {
    throw new EnvironmentRefusal(
      `environment refused: name ${JSON.stringify(name) ?? String(name)} is invalid — a name must match ${ENVIRONMENT_NAME_RE} and be at most ${MAX_ENVIRONMENT_NAME_CHARS} chars (e.g. "prod", "staging-eu") — nothing written or dispatched`,
    );
  }
  return name;
}

export function validateSecretName(name: unknown, what = "secret"): string {
  if (
    typeof name !== "string" ||
    name.length > MAX_SECRET_NAME_CHARS ||
    !SECRET_NAME_RE.test(name)
  ) {
    throw new EnvironmentRefusal(
      `environment refused: ${what} name ${JSON.stringify(name) ?? String(name)} is invalid — an env var name must match ${SECRET_NAME_RE} and be at most ${MAX_SECRET_NAME_CHARS} chars (e.g. "API_KEY") — nothing written or dispatched`,
    );
  }
  return name;
}

/** Validate a secrets mapping (injected name -> host var name).
 * A mapping value that is not an env var NAME is refused: the
 * store holds references, never literal values, so a value
 * pasted where a name belongs fails loudly instead of being
 * persisted. */
export function validateSecretMap(secrets: unknown): Record<string, string> {
  if (secrets === undefined) return {};
  if (secrets === null || typeof secrets !== "object" || Array.isArray(secrets)) {
    throw new EnvironmentRefusal(
      `environment refused: secrets must be an object mapping injected env name -> host env var name — nothing written`,
    );
  }
  const entries = Object.entries(secrets as Record<string, unknown>);
  if (entries.length > MAX_SECRETS_PER_ENVIRONMENT) {
    throw new EnvironmentRefusal(
      `environment refused: ${entries.length} secrets exceeds the cap of ${MAX_SECRETS_PER_ENVIRONMENT} per environment — nothing written`,
    );
  }
  const out: Record<string, string> = {};
  for (const [injected, hostVar] of entries) {
    validateSecretName(injected, "secret");
    validateSecretName(hostVar, `host variable for secret ${injected}`);
    out[injected] = hostVar as string;
  }
  return out;
}

/** Read the store. Absent file = no environments. A corrupt or
 * malformed store refuses named (fail closed): silently
 * treating it as empty would strip nothing and gate nothing,
 * which is exactly the failure this slice exists to remove. */
export function readEnvironments(stateDir: string): EnvironmentsStore {
  const p = environmentsPath(stateDir);
  if (!fs.existsSync(p)) return { v: 1, environments: {} };
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(p, "utf8"));
  } catch (e) {
    throw new EnvironmentRefusal(
      `environment store ${p} is corrupt (${e instanceof Error ? e.message : String(e)}) — refusing to dispatch or write until it is repaired by hand; nothing dispatched`,
    );
  }
  if (
    parsed === null ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    (parsed as any).v !== 1 ||
    (parsed as any).environments === null ||
    typeof (parsed as any).environments !== "object" ||
    Array.isArray((parsed as any).environments)
  ) {
    throw new EnvironmentRefusal(
      `environment store ${p} is malformed (expected {v:1, environments:{...}}) — refusing to dispatch or write until it is repaired by hand; nothing dispatched`,
    );
  }
  const environments: Record<string, EnvironmentRecord> = {};
  for (const [key, rec] of Object.entries((parsed as any).environments)) {
    const r = rec as any;
    if (
      r === null ||
      typeof r !== "object" ||
      Array.isArray(r) ||
      typeof r.protected !== "boolean"
    ) {
      throw new EnvironmentRefusal(
        `environment store ${p} is malformed (environment "${key}" has no boolean protected flag) — refusing to dispatch or write until it is repaired by hand; nothing dispatched`,
      );
    }
    // Slice 20: the key is "<namespace>/<name>" outside the
    // default namespace, the bare name inside it. A key whose
    // namespace disagrees with the record's is malformed —
    // fail closed rather than guess which project owns it.
    const slash = key.indexOf("/");
    const namespace = slash >= 0 ? key.slice(0, slash) : DEFAULT_NAMESPACE;
    const name = slash >= 0 ? key.slice(slash + 1) : key;
    if (namespace !== DEFAULT_NAMESPACE) validateNamespaceName(namespace);
    validateEnvironmentName(name);
    if (r.namespace !== undefined && r.namespace !== namespace) {
      throw new EnvironmentRefusal(
        `environment store ${p} is malformed (environment "${key}" records namespace ${JSON.stringify(r.namespace)}) — refusing to dispatch or write until it is repaired by hand; nothing dispatched`,
      );
    }
    environments[key] = {
      name,
      ...(namespace !== DEFAULT_NAMESPACE ? { namespace } : {}),
      protected: r.protected,
      secrets: validateSecretMap(r.secrets ?? {}),
      createdAt: typeof r.createdAt === "string" ? r.createdAt : "",
      updatedAt: typeof r.updatedAt === "string" ? r.updatedAt : "",
    };
  }
  return { v: 1, environments };
}

export function writeEnvironments(stateDir: string, store: EnvironmentsStore): void {
  fs.mkdirSync(stateDir, { recursive: true });
  atomicWriteFile(environmentsPath(stateDir), JSON.stringify(store, null, 1) + "\n");
}

/** Every host env var name any environment references — the
 * strip list for child environments that were not injected. */
export function declaredHostVars(store: EnvironmentsStore): Set<string> {
  const out = new Set<string>();
  for (const rec of Object.values(store.environments)) {
    for (const hostVar of Object.values(rec.secrets)) out.add(hostVar);
  }
  return out;
}

/** The child environment for one trap: the driver's env minus
 * every declared secret host variable, plus this trap's
 * injected secrets. Adapters spawn with exactly this. */
export function childEnv(
  store: EnvironmentsStore,
  injected: Record<string, string>,
  base: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const strip = declaredHostVars(store);
  // Namespace-auth: the namespace token authenticates the
  // operator to the Host/server; a trap child is workflow
  // code and must never inherit it, declared or not.
  strip.add("AGENTTS_NAMESPACE_TOKEN");
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) {
    if (v !== undefined && !strip.has(k)) out[k] = v;
  }
  for (const [k, v] of Object.entries(injected)) out[k] = v;
  return out;
}

/** Mask every occurrence of each secret value (and each of its
 * lines of >= 4 chars — a multi-line key echoed line by line)
 * in a string. Short values (< 4 chars) are still masked whole:
 * a 3-char secret is a bad secret, but the journal does not
 * get to keep it either. */
export function maskSecretText(text: string, values: Iterable<string>): string {
  let out = text;
  for (const value of values) {
    if (!value) continue;
    const needles = new Set<string>([value]);
    for (const line of value.split("\n")) {
      if (line.trim().length >= 4) needles.add(line.trim());
    }
    // Longest first so a whole-value match wins over a line.
    for (const needle of [...needles].sort((a, b) => b.length - a.length)) {
      if (needle && out.includes(needle)) out = out.split(needle).join("***");
    }
  }
  return out;
}

/** Deep-mask every string in a JSON-shaped value. */
export function maskSecrets<T>(value: T, values: Iterable<string>): T {
  const list = [...values].filter(Boolean);
  if (!list.length) return value;
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return maskSecretText(v, list);
    if (Array.isArray(v)) return v.map(walk);
    if (v !== null && typeof v === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
        out[maskSecretText(k, list)] = walk(x);
      }
      return out;
    }
    return v;
  };
  return walk(value) as T;
}
