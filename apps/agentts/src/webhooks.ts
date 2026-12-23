// webhooks — external event triggers (next-slices Dec 22, slice 2).
//
// A WEBHOOK is a named inbound endpoint: an external system
// delivers a JSON payload, the payload is validated, and the
// webhook's workflow starts — exactly once per event:
//
//   agentts webhook add ci-failed --run workflows/triage.ts \
//     --event-type ci.failed --require id:string,repo:string \
//     --secret-env CI_WEBHOOK_SECRET
//   agentts webhook deliver ci-failed '{"type":"ci.failed","id":"evt-1","repo":"x"}' \
//     --signature <hmac-sha256-hex>
//   POST /webhook/ci-failed   (worker server; X-AgentTS-Event-Id
//                              + X-AgentTS-Signature headers)
//
// Delivery paths (CLI + worker-server HTTP) share ONE Host
// method (Host.deliverWebhook), so validation/dedup semantics
// cannot drift between them. The started run drives on the
// next queue run like every triggered run (automation /
// schedule / asset); delivery itself only submits.
//
// Payload validation, all refused named with nothing started:
//   - body must be a JSON object, at most 64KiB;
//   - --event-type T: payload.type must equal T;
//   - --require field:type,...: each field present and of the
//     declared type (string|number|boolean|object|array|
//     string[]|number[]); nested paths use dots (a.b:string);
//   - --secret-env HOST_VAR: delivery must carry an
//     HMAC-SHA256 hex signature over the RAW payload bytes,
//     keyed by the host env var's value read at delivery
//     time. The secret VALUE is never accepted at creation,
//     never stored (only the var NAME, like environments),
//     and never journaled. A missing env var refuses named
//     (fail closed — an unverifiable delivery never starts
//     work); signature compare is constant-time.
//   - the workflow's own input type is the final validator:
//     default input is the payload itself; --input template
//     strings may carry {{webhook}} {{eventId}} {{eventType}}
//     {{payload.<path>}} (a missing path refuses named).
//
// Idempotent: the event id is --event-id / X-AgentTS-Event-Id,
// else payload.id / payload.eventId / payload.idempotencyKey
// (string or number), else a hash of the canonical payload.
// The triggered runId is deterministic (webhook + event id),
// so a duplicate delivery finds the existing run and starts
// nothing — named as a duplicate with its status. The same
// event id with a DIFFERENT payload is a conflict, refused
// named: an id must never silently return a run the caller
// did not ask for. Provenance rides the queue entry
// (QueueEntry.webhook: webhook, eventId, payloadHash) — the
// dedup record lives as long as the entry is retained
// (--keep preserves it past GC, like idempotency keys).
//
// Webhooks are per-namespace (slice 20): the CLI operates in
// the caller's namespace; the worker server delivers into
// the default namespace (its stated limit). A corrupt store
// refuses named, fail closed. This module owns the webhook
// shape, validation, and store; Host owns delivery.
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { atomicWriteFile } from "./corruption";
import { DEFAULT_NAMESPACE } from "./namespaces";

/** Max webhooks per namespace. */
export const MAX_WEBHOOKS = 256;
/** Payload size cap: an event, not a data dump. */
export const MAX_WEBHOOK_PAYLOAD_BYTES = 64 * 1024;
export const MAX_WEBHOOK_EVENT_ID_CHARS = 256;

const NAME_RE = /^[A-Za-z][A-Za-z0-9_-]*$/;
const FIELD_TYPES = ["string", "number", "boolean", "object", "array", "string[]", "number[]"] as const;
export type WebhookFieldType = (typeof FIELD_TYPES)[number];

export class WebhookRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WebhookRefusal";
  }
}

function refuse(msg: string): never {
  throw new WebhookRefusal(`webhook refused: ${msg} — nothing started`);
}

/** One persisted webhook endpoint. */
export interface Webhook {
  name: string;
  /** Owning namespace (slice 20). Absent = default. */
  namespace?: string;
  /** The workflow a delivery starts (resolved absolute). */
  workflowPath: string;
  /** Required payload.type value. Absent = any/absent type. */
  eventType?: string;
  /** Required payload fields: dotted path -> declared type. */
  require?: Record<string, WebhookFieldType>;
  /** Input template with {{webhook}}/{{eventId}}/
   * {{eventType}}/{{payload.<path>}} placeholders. Absent =
   * the payload itself is the workflow input. */
  input?: unknown;
  /** Host env var NAME holding the HMAC secret. The value is
   * read at delivery, never stored. Absent = unsigned. */
  secretEnv?: string;
  adapter?: string;
  owner?: string;
  keep?: boolean;
  enabled: boolean;
  createdAt: string;
  /** Successful first deliveries (duplicates are not). */
  fireCount: number;
  lastDeliveredAt?: string;
  lastEventId?: string;
  lastTriggeredRunId?: string;
  /** Most recent refused delivery, named. Cleared on success. */
  lastError?: string;
}

/** Provenance recorded on a triggered queue entry. */
export interface WebhookProvenance {
  webhook: string;
  eventId: string;
  /** sha256 of the canonical payload JSON — the conflict
   * check for a reused event id. */
  payloadHash: string;
  eventType?: string;
}

export function webhooksPath(stateDir: string): string {
  return path.join(stateDir, "webhooks.json");
}

export function validateWebhookName(name: unknown): string {
  if (typeof name !== "string" || !NAME_RE.test(name) || name.length > 64) {
    refuse(`webhook name ${JSON.stringify(name)} must match ${NAME_RE} and be at most 64 chars`);
  }
  return name as string;
}

/** Parse --require field:type,field:type into the record.
 * Garbage refuses named at creation — a requirement that
 * cannot be checked must never become a silent pass. */
export function parseWebhookRequire(raw: string): Record<string, WebhookFieldType> {
  const out: Record<string, WebhookFieldType> = {};
  for (const part of raw.split(",")) {
    const m = /^([A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)*):(.+)$/.exec(part.trim());
    if (!m || !(FIELD_TYPES as readonly string[]).includes(m[2])) {
      refuse(
        `--require entry ${JSON.stringify(part.trim())} is not field:type with type one of ${FIELD_TYPES.join(", ")} (nested paths use dots)`,
      );
    }
    if (m[1] in out) refuse(`--require field ${JSON.stringify(m[1])} given twice`);
    out[m[1]] = m[2] as WebhookFieldType;
  }
  if (!Object.keys(out).length) refuse(`--require needs at least one field:type`);
  return out;
}

const PLACEHOLDER_RE = /^(webhook|eventId|eventType|payload(?:\.[A-Za-z][A-Za-z0-9_]*)+)$/;

export function validateWebhookInput(input: unknown): void {
  const walk = (v: unknown): void => {
    if (typeof v === "string") {
      for (const m of v.matchAll(/\{\{([^}]*)\}\}/g)) {
        if (!PLACEHOLDER_RE.test(m[1])) {
          refuse(
            `input placeholder {{${m[1]}}} is not one of {{webhook}}, {{eventId}}, {{eventType}}, {{payload.<path>}}`,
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

function payloadAt(payload: Record<string, unknown>, dotted: string): unknown {
  let cur: unknown = payload;
  for (const seg of dotted.split(".")) {
    if (cur === null || typeof cur !== "object" || Array.isArray(cur)) return undefined;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur;
}

/** Substitute template placeholders (deep copy). A missing
 * payload path refuses named — a literal {{payload.x}} or an
 * empty string reaching the workflow would be a silent lie. */
export function substituteWebhookInput(
  input: unknown,
  ctx: { webhook: string; eventId: string; eventType: string; payload: Record<string, unknown> },
): unknown {
  if (typeof input === "string") {
    return input.replace(/\{\{([^}]*)\}\}/g, (_all, key: string) => {
      if (key === "webhook") return ctx.webhook;
      if (key === "eventId") return ctx.eventId;
      if (key === "eventType") return ctx.eventType;
      const v = payloadAt(ctx.payload, key.slice("payload.".length));
      if (v === undefined) {
        refuse(`input placeholder {{${key}}} has no value in the payload`);
      }
      return typeof v === "string" ? v : JSON.stringify(v);
    });
  }
  if (Array.isArray(input)) return input.map((v) => substituteWebhookInput(v, ctx));
  if (input !== null && typeof input === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
      out[k] = substituteWebhookInput(v, ctx);
    }
    return out;
  }
  return input;
}

/** Canonical JSON (sorted keys) for payload hashing: the same
 * event re-delivered with reordered keys is the same payload. */
export function canonicalWebhookJson(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
  if (Array.isArray(v)) return `[${v.map(canonicalWebhookJson).join(",")}]`;
  const entries = Object.entries(v as Record<string, unknown>)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, val]) => `${JSON.stringify(k)}:${canonicalWebhookJson(val)}`);
  return `{${entries.join(",")}}`;
}

export function webhookPayloadHash(payload: unknown): string {
  return crypto.createHash("sha256").update(canonicalWebhookJson(payload)).digest("hex");
}

/** Deterministic triggered runId: webhook + event identity.
 * A duplicate delivery always names the same run. */
export function webhookRunId(
  webhook: string,
  eventId: string,
  namespace: string = DEFAULT_NAMESPACE,
): string {
  const hash = crypto
    .createHash("sha256")
    .update(JSON.stringify(namespace === DEFAULT_NAMESPACE
      ? [webhook, eventId]
      : [namespace, webhook, eventId]))
    .digest("hex")
    .slice(0, 12);
  const readable = (namespace === DEFAULT_NAMESPACE
    ? `hook-${webhook}-${eventId}`
    : `hook-${namespace}-${webhook}-${eventId}`).replace(/[^A-Za-z0-9_-]+/g, "-").slice(0, 96);
  return `${readable}-${hash}`;
}

function fieldTypeOk(v: unknown, t: WebhookFieldType): boolean {
  switch (t) {
    case "string": return typeof v === "string";
    case "number": return typeof v === "number" && Number.isFinite(v);
    case "boolean": return typeof v === "boolean";
    case "object": return v !== null && typeof v === "object" && !Array.isArray(v);
    case "array": return Array.isArray(v);
    case "string[]": return Array.isArray(v) && v.every((x) => typeof x === "string");
    case "number[]": return Array.isArray(v) && v.every((x) => typeof x === "number" && Number.isFinite(x));
  }
}

/** Validate one delivered payload against the webhook's
 * declared shape. Returns the payload object + event type.
 * Every failure refuses named, nothing started. */
export function validateWebhookPayload(
  webhook: Webhook,
  raw: string,
): { payload: Record<string, unknown>; eventType: string } {
  if (Buffer.byteLength(raw, "utf8") > MAX_WEBHOOK_PAYLOAD_BYTES) {
    refuse(
      `payload for webhook ${JSON.stringify(webhook.name)} is ${Buffer.byteLength(raw, "utf8")} bytes (max ${MAX_WEBHOOK_PAYLOAD_BYTES})`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    refuse(`payload for webhook ${JSON.stringify(webhook.name)} is not valid JSON (${e instanceof Error ? e.message : String(e)})`);
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    refuse(`payload for webhook ${JSON.stringify(webhook.name)} must be a JSON object (got ${Array.isArray(parsed) ? "array" : typeof parsed})`);
  }
  const payload = parsed as Record<string, unknown>;
  const eventType = typeof payload.type === "string" ? payload.type : "";
  if (webhook.eventType !== undefined && eventType !== webhook.eventType) {
    refuse(
      `payload type ${JSON.stringify(payload.type ?? null)} does not match webhook ${JSON.stringify(webhook.name)} event type ${JSON.stringify(webhook.eventType)}`,
    );
  }
  for (const [field, type] of Object.entries(webhook.require ?? {})) {
    const v = payloadAt(payload, field);
    if (v === undefined) {
      refuse(`payload for webhook ${JSON.stringify(webhook.name)} is missing required field ${JSON.stringify(field)} (${type})`);
    }
    if (!fieldTypeOk(v, type)) {
      refuse(
        `payload field ${JSON.stringify(field)} for webhook ${JSON.stringify(webhook.name)} must be ${type} (got ${Array.isArray(v) ? "array" : typeof v})`,
      );
    }
  }
  return { payload, eventType };
}

/** Resolve the event id: explicit, else payload id fields,
 * else the payload hash (identical re-delivery dedupes;
 * any change is a new event). Garbage ids refuse named. */
export function webhookEventId(
  explicit: string | undefined,
  payload: Record<string, unknown>,
  payloadHash: string,
): string {
  let id: unknown = explicit;
  if (id === undefined) {
    for (const key of ["id", "eventId", "idempotencyKey"]) {
      if (payload[key] !== undefined) { id = payload[key]; break; }
    }
  }
  if (id === undefined) return `sha256-${payloadHash.slice(0, 32)}`;
  if (typeof id === "number" && Number.isFinite(id)) id = String(id);
  if (
    typeof id !== "string" || id.trim().length === 0 ||
    id.length > MAX_WEBHOOK_EVENT_ID_CHARS || /[\u0000-\u001f\u007f]/.test(id)
  ) {
    refuse(
      `event id ${JSON.stringify(id)} must be a non-empty string of at most ${MAX_WEBHOOK_EVENT_ID_CHARS} chars without control characters`,
    );
  }
  return id;
}

/** Verify an HMAC-SHA256 hex signature over the raw payload.
 * The secret is read from the named host env var at delivery
 * time and never stored or journaled. */
export function verifyWebhookSignature(
  webhook: Webhook,
  raw: string,
  signature: string | undefined,
): void {
  if (!webhook.secretEnv) return;
  const secret = process.env[webhook.secretEnv];
  if (!secret) {
    refuse(
      `webhook ${JSON.stringify(webhook.name)} requires a signature but host env var ${webhook.secretEnv} is not set — delivery cannot be verified`,
    );
  }
  if (!signature) {
    refuse(`webhook ${JSON.stringify(webhook.name)} requires an HMAC-SHA256 signature (--signature / X-AgentTS-Signature)`);
  }
  const expected = crypto.createHmac("sha256", secret!).update(raw, "utf8").digest("hex");
  const given = signature!.trim().toLowerCase().replace(/^sha256=/, "");
  const a = Buffer.from(given, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    refuse(`signature for webhook ${JSON.stringify(webhook.name)} does not verify (HMAC-SHA256 over the raw payload, secret from $${webhook.secretEnv})`);
  }
}

export function validateWebhook(input: {
  name: string;
  workflowPath: string;
  eventType?: string;
  require?: Record<string, WebhookFieldType>;
  input?: unknown;
  secretEnv?: string;
  adapter?: string;
  owner?: string;
  keep?: boolean;
}): Omit<Webhook, "enabled" | "createdAt" | "fireCount" | "namespace"> {
  const name = validateWebhookName(input.name);
  if (typeof input.workflowPath !== "string" || input.workflowPath.trim().length === 0) {
    refuse(`--run needs the workflow path the webhook starts`);
  }
  const workflowPath = path.resolve(input.workflowPath);
  if (!fs.existsSync(workflowPath) || !fs.statSync(workflowPath).isFile()) {
    refuse(`--run workflow ${input.workflowPath} does not exist (resolved ${workflowPath})`);
  }
  if (input.eventType !== undefined &&
    (typeof input.eventType !== "string" || input.eventType.trim().length === 0 ||
      input.eventType.length > 128 || /[\u0000-\u001f\u007f]/.test(input.eventType))) {
    refuse(`--event-type must be a non-empty string of at most 128 chars without control characters`);
  }
  if (input.secretEnv !== undefined &&
    (typeof input.secretEnv !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(input.secretEnv))) {
    refuse(
      `--secret-env ${JSON.stringify(input.secretEnv)} must be a host env var NAME (e.g. CI_WEBHOOK_SECRET) — secret values are never accepted or stored`,
    );
  }
  for (const [flag, value] of [["--adapter", input.adapter], ["--owner", input.owner]] as const) {
    if (value !== undefined &&
      (typeof value !== "string" || value.trim().length === 0 || /[\u0000-\u001f\u007f]/.test(value))) {
      refuse(`${flag} must be a non-empty string without control characters (got ${JSON.stringify(value)})`);
    }
  }
  if (input.input !== undefined) {
    try {
      JSON.stringify(input.input);
    } catch {
      refuse(`--input is not JSON-clean`);
    }
    validateWebhookInput(input.input);
  }
  return {
    name,
    workflowPath,
    ...(input.eventType !== undefined ? { eventType: input.eventType } : {}),
    ...(input.require && Object.keys(input.require).length ? { require: input.require } : {}),
    ...(input.input !== undefined ? { input: input.input } : {}),
    ...(input.secretEnv !== undefined ? { secretEnv: input.secretEnv } : {}),
    ...(input.adapter !== undefined ? { adapter: input.adapter } : {}),
    ...(input.owner !== undefined ? { owner: input.owner } : {}),
    ...(input.keep ? { keep: true } : {}),
  };
}

export function readWebhooks(stateDir: string): Webhook[] {
  const p = webhooksPath(stateDir);
  if (!fs.existsSync(p)) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(p, "utf8"));
  } catch (e) {
    throw new WebhookRefusal(
      `webhook store ${p} is corrupt (${e instanceof Error ? e.message : String(e)}) — fix or remove it by hand; refusing to treat it as empty or overwrite it`,
    );
  }
  const webhooks = (parsed as { webhooks?: unknown })?.webhooks;
  if (!Array.isArray(webhooks)) {
    throw new WebhookRefusal(
      `webhook store ${p} is malformed (expected {"webhooks":[...]}) — fix or remove it by hand; refusing to treat it as empty or overwrite it`,
    );
  }
  for (const w of webhooks as Webhook[]) {
    if (!w || typeof w !== "object" || typeof w.name !== "string" ||
      typeof w.workflowPath !== "string" || typeof w.enabled !== "boolean") {
      throw new WebhookRefusal(
        `webhook store ${p} holds a malformed webhook (${JSON.stringify(w)?.slice(0, 160)}) — fix or remove it by hand; refusing to deliver or overwrite it`,
      );
    }
    if (typeof w.fireCount !== "number") w.fireCount = 0;
  }
  return webhooks as Webhook[];
}

export function writeWebhooks(stateDir: string, webhooks: Webhook[]): void {
  fs.mkdirSync(stateDir, { recursive: true });
  atomicWriteFile(webhooksPath(stateDir), JSON.stringify({ webhooks }, null, 2) + "\n");
}
