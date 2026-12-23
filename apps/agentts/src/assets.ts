// assets — asset-triggered runs + backfill (backlog slice 12).
//
// An asset says: this data file is an input the agent pipeline
// depends on; when its content changes, start this workflow.
// The change is detected by content hash (sha256), not mtime —
// a touch that rewrites identical bytes is not a data change,
// and a change made while no process was running is still a
// change: the baseline hash persists in <stateDir>/assets.json,
// so the next check (explicit `agentts asset check`, or the
// check runQueue performs before driving) sees it cross-shift
// and starts the run exactly once. Exactly-once is keyed on
// the change sequence: the triggered runId is deterministic
// (asset + sequence + new hash), so a check that crashes after
// submitting but before advancing the stored hash re-derives
// the same runId, finds the existing run, and starts nothing
// twice; flipping the data back and forth is a new change each
// time (new sequence), never swallowed by an old hash.
//
// An asset may also carry a partition interval (--every 1h):
// time is cut into epoch-aligned intervals [start, end), each
// interval is one materialization, and intervals that complete
// while nobody checks are MISSED — the next check backfills
// them, one run per interval, named by interval. An explicit
// `agentts asset backfill <name> --from ISO --to ISO` fills a
// named range the same way (the Dagster backfill verb): every
// interval in the range gets its deterministic runId, intervals
// already materialized are skipped named, and re-running the
// same backfill starts nothing twice.
//
// This module owns the asset shape, validation, hashing,
// interval math, and the store; Host owns checking/backfilling
// (it has submit + the queue). Validation refusals are
// AssetRefusal, loud and named, before anything is written —
// an asset watching a missing file or with a garbage interval
// would silently never trigger, the exact failure this slice
// exists to remove.
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { atomicWriteFile } from "./corruption";
import { DEFAULT_NAMESPACE } from "./namespaces";

/** Max assets per state dir — a guard against a runaway asset
 * creator, far above hand-authored use. */
export const MAX_ASSETS = 256;

/** Max intervals one backfill (explicit or missed-interval
 * catch-up) starts. A range past the cap refuses named before
 * anything starts (explicit) or backfills the oldest cap
 * intervals and names the remainder for the next check
 * (catch-up) — never an unbounded submit storm. */
export const MAX_BACKFILL_INTERVALS = 256;

/** Partition interval bounds: at least a second (sub-second
 * partitions are a submit storm, not data), at most 31 days. */
export const MIN_INTERVAL_MS = 1000;
export const MAX_INTERVAL_MS = 31 * 24 * 60 * 60 * 1000;

export class AssetRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AssetRefusal";
  }
}

/** One persisted asset definition + its trigger state. */
export interface Asset {
  /** Unique asset name within its namespace (the handle
   * list/check/backfill use). */
  name: string;
  /** Owning namespace (slice 20): only that namespace's
   * checks fire it and the triggered run lands in it.
   * Absent = default (pre-slice-20 assets). */
  namespace?: string;
  /** The watched data file (resolved absolute path). */
  watchPath: string;
  /** The workflow a change / interval starts (resolved). */
  workflowPath: string;
  /** Input for triggered runs, with {{asset}} / {{watchPath}} /
   * {{hash}} / {{previousHash}} / {{kind}} / {{intervalStart}} /
   * {{intervalEnd}} placeholders substituted in string values
   * at fire time. */
  input?: unknown;
  /** Adapter for triggered runs. Absent = the checking host's
   * adapter. */
  adapter?: string;
  /** Owner recorded on triggered runs (the lead who drives
   * them). Absent = none recorded. */
  owner?: string;
  /** Keep triggered runs past GC. */
  keep?: boolean;
  /** Partition interval in ms (--every). Absent = change-only
   * asset, no intervals, backfill refused named. */
  intervalMs?: number;
  enabled: boolean;
  createdAt: string;
  /** sha256 of the watched file as of the last check that
   * accounted for it (the baseline at creation). A check whose
   * hash differs is a data change. Advanced ONLY after the
   * change's run exists, so a failed firing retries. */
  lastHash: string;
  lastSize: number;
  lastCheckedAt?: string;
  lastChangedAt?: string;
  /** Changes accounted for so far — the sequence the next
   * change's deterministic runId carries (changeCount + 1). */
  changeCount: number;
  /** Runs started (change + backfill; a duplicate/skipped
   * interval is not a start). */
  fireCount: number;
  lastFiredAt?: string;
  lastTriggeredRunId?: string;
  /** Intervals are covered up to this instant (exclusive end of
   * the last covered interval). Present exactly when
   * intervalMs is. Starts at the creation interval's start:
   * earlier intervals are explicit-backfill territory, never
   * retro-fired by a check. */
  coveredThrough?: string;
  /** The most recent check/backfill failure, named. Cleared on
   * a clean check. A failure never advances lastHash or
   * coveredThrough past the failed item — it retries. */
  lastError?: string;
}

/** Provenance recorded on an asset-triggered queue entry. */
export interface AssetProvenance {
  asset: string;
  /** "change" = the data changed; "backfill" = one partition
   * interval materialized (missed-interval catch-up or an
   * explicit backfill range — `missed` tells them apart). */
  kind: "change" | "backfill";
  /** Content hash that triggered a change run; for a backfill,
   * the hash observed when the interval was materialized. */
  hash: string;
  /** Change only: the hash before the change. */
  previousHash?: string;
  /** Change only: the change sequence (1-based). */
  seq?: number;
  /** Backfill only: the partition interval [start, end), ISO. */
  intervalStart?: string;
  intervalEnd?: string;
  /** Backfill only: true when a check's missed-interval
   * catch-up started it, false for an explicit backfill. */
  missed?: boolean;
}

export function assetsPath(stateDir: string): string {
  return path.join(stateDir, "assets.json");
}

const NAME_RE = /^[A-Za-z][A-Za-z0-9_-]*$/;
const PLACEHOLDERS = [
  "asset",
  "watchPath",
  "hash",
  "previousHash",
  "kind",
  "intervalStart",
  "intervalEnd",
] as const;

function refuse(msg: string): never {
  throw new AssetRefusal(`asset refused: ${msg} — nothing written`);
}

/** Parse a --every duration: <n>s|m|h|d (e.g. 30s, 15m, 1h,
 * 1d). Anything else refuses named — a garbage interval must
 * never become partitions nobody can name. */
export function parseAssetInterval(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const m = /^([0-9]+)(s|m|h|d)$/.exec(raw.trim());
  if (!m) {
    refuse(`--every ${JSON.stringify(raw)} is not a duration like 30s, 15m, 1h, 1d`);
  }
  const mult = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[m![2] as "s" | "m" | "h" | "d"];
  const ms = Number(m![1]) * mult;
  if (!Number.isSafeInteger(ms) || ms < MIN_INTERVAL_MS || ms > MAX_INTERVAL_MS) {
    refuse(
      `--every ${JSON.stringify(raw)} is ${ms}ms — partitions must be between ${MIN_INTERVAL_MS}ms and ${MAX_INTERVAL_MS}ms (31d)`,
    );
  }
  return ms;
}

/** The epoch-aligned interval start at or before `ms`. */
export function intervalStartMs(ms: number, intervalMs: number): number {
  return Math.floor(ms / intervalMs) * intervalMs;
}

/** Validate a backfill range against an asset's interval and
 * return its interval starts (epoch-aligned, [from, to)).
 * Unaligned bounds, an empty/backwards range, unparseable
 * instants, and a range over the cap all refuse named before
 * anything starts — a backfill that silently rounds its range
 * materializes partitions nobody asked for. */
export function backfillIntervals(
  assetName: string,
  intervalMs: number,
  fromRaw: string,
  toRaw: string,
): number[] {
  const from = Date.parse(fromRaw);
  const to = Date.parse(toRaw);
  if (!Number.isFinite(from)) {
    refuse(`backfill --from ${JSON.stringify(fromRaw)} is not an ISO instant`);
  }
  if (!Number.isFinite(to)) {
    refuse(`backfill --to ${JSON.stringify(toRaw)} is not an ISO instant`);
  }
  if (from >= to) {
    refuse(
      `backfill range ${new Date(from).toISOString()}..${new Date(to).toISOString()} is empty or backwards — --from must be before --to`,
    );
  }
  for (const [flag, t] of [["--from", from], ["--to", to]] as const) {
    if (t % intervalMs !== 0) {
      refuse(
        `backfill ${flag} ${new Date(t).toISOString()} is not aligned to asset ${JSON.stringify(assetName)}'s ${intervalMs}ms partition interval ` +
          `(boundaries are epoch-aligned; nearest at-or-before is ${new Date(intervalStartMs(t, intervalMs)).toISOString()})`,
      );
    }
  }
  const count = (to - from) / intervalMs;
  if (count > MAX_BACKFILL_INTERVALS) {
    refuse(
      `backfill of ${count} intervals exceeds the cap of ${MAX_BACKFILL_INTERVALS} — narrow the range; nothing started`,
    );
  }
  const starts: number[] = [];
  for (let t = from; t < to; t += intervalMs) starts.push(t);
  return starts;
}

/** Validate the placeholders in an asset input: only the named
 * seven, so a typo'd {{hsh}} refuses at creation instead of
 * reaching the triggered workflow as literal text. */
export function validateAssetInput(input: unknown): void {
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

/** Substitute asset placeholders in an input (deep copy; the
 * stored input is never mutated). */
export function substituteAssetInput(
  input: unknown,
  ctx: {
    asset: string;
    watchPath: string;
    hash: string;
    previousHash: string;
    kind: string;
    intervalStart: string;
    intervalEnd: string;
  },
): unknown {
  if (typeof input === "string") {
    return input
      .replaceAll("{{asset}}", ctx.asset)
      .replaceAll("{{watchPath}}", ctx.watchPath)
      .replaceAll("{{hash}}", ctx.hash)
      .replaceAll("{{previousHash}}", ctx.previousHash)
      .replaceAll("{{kind}}", ctx.kind)
      .replaceAll("{{intervalStart}}", ctx.intervalStart)
      .replaceAll("{{intervalEnd}}", ctx.intervalEnd);
  }
  if (Array.isArray(input)) return input.map((v) => substituteAssetInput(v, ctx));
  if (input !== null && typeof input === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
      out[k] = substituteAssetInput(v, ctx);
    }
    return out;
  }
  return input;
}

/** Hash the watched file. A missing file, a directory, or an
 * unreadable file throws AssetRefusal named — a check must
 * never read "gone" as "unchanged" (or as a change to empty). */
export function hashAssetFile(watchPath: string): { hash: string; size: number } {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(watchPath);
  } catch (e) {
    throw new AssetRefusal(
      `asset data file ${watchPath} cannot be read (${e instanceof Error ? e.message : String(e)}) — nothing started, baseline unchanged`,
    );
  }
  if (!stat.isFile()) {
    throw new AssetRefusal(
      `asset data file ${watchPath} is not a regular file — nothing started, baseline unchanged`,
    );
  }
  const bytes = fs.readFileSync(watchPath);
  return {
    hash: crypto.createHash("sha256").update(bytes).digest("hex"),
    size: bytes.length,
  };
}

/** The deterministic runId for one data change: asset + change
 * sequence + new hash. The same unaccounted change re-derived
 * after a crash names the same run (exactly-once); the next
 * change — even back to a previous hash — carries the next
 * sequence and is a fresh run. */
export function assetChangeRunId(
  name: string,
  seq: number,
  hash: string,
  namespace: string = DEFAULT_NAMESPACE,
): string {
  // Slice 20: non-default namespaces join the identity;
  // default keeps the pre-slice-20 id byte-identical.
  return namespace === DEFAULT_NAMESPACE
    ? `asset-${name}-change-${seq}-${hash.slice(0, 12)}`
    : `asset-${namespace}-${name}-change-${seq}-${hash.slice(0, 12)}`;
}

/** The deterministic runId for one backfilled interval: asset
 * + interval start (readable) + a hash of the full interval
 * identity, so re-running a backfill over the same interval
 * names the existing run and starts nothing twice. */
export function assetBackfillRunId(
  name: string,
  intervalStart: string,
  intervalEnd: string,
  namespace: string = DEFAULT_NAMESPACE,
): string {
  const hash = crypto
    .createHash("sha256")
    .update(JSON.stringify(namespace === DEFAULT_NAMESPACE
      ? [name, intervalStart, intervalEnd]
      : [namespace, name, intervalStart, intervalEnd]))
    .digest("hex")
    .slice(0, 12);
  const readable = intervalStart.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return namespace === DEFAULT_NAMESPACE
    ? `asset-${name}-bf-${readable}-${hash}`
    : `asset-${namespace}-${name}-bf-${readable}-${hash}`;
}

/** Validate a new asset's fields (everything except name
 * uniqueness, which needs the store, and the baseline hash,
 * which Host reads). The watched file and the workflow must
 * exist at creation: an asset on a missing file would fail
 * every check, and one pointing at a missing workflow would
 * fail every firing. */
export function validateAsset(input: {
  name: string;
  watchPath: string;
  workflowPath: string;
  input?: unknown;
  adapter?: string;
  owner?: string;
  keep?: boolean;
  every?: string;
}): Omit<
  Asset,
  "enabled" | "createdAt" | "lastHash" | "lastSize" | "changeCount" | "fireCount" | "coveredThrough"
> {
  if (typeof input.name !== "string" || !NAME_RE.test(input.name) || input.name.length > 64) {
    refuse(`asset name ${JSON.stringify(input.name)} must match ${NAME_RE} and be at most 64 chars`);
  }
  if (typeof input.watchPath !== "string" || input.watchPath.trim().length === 0) {
    refuse(`--watch needs the data file path whose change starts the run`);
  }
  const watchPath = path.resolve(input.watchPath);
  if (!fs.existsSync(watchPath) || !fs.statSync(watchPath).isFile()) {
    refuse(`--watch data file ${input.watchPath} does not exist as a regular file (resolved ${watchPath})`);
  }
  if (typeof input.workflowPath !== "string" || input.workflowPath.trim().length === 0) {
    refuse(`--run needs the workflow path a change starts`);
  }
  const workflowPath = path.resolve(input.workflowPath);
  if (!fs.existsSync(workflowPath) || !fs.statSync(workflowPath).isFile()) {
    refuse(`--run workflow ${input.workflowPath} does not exist (resolved ${workflowPath})`);
  }
  for (const [flag, value] of [
    ["--adapter", input.adapter],
    ["--owner", input.owner],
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
    validateAssetInput(input.input);
  }
  const intervalMs = parseAssetInterval(input.every);
  return {
    name: input.name,
    watchPath,
    workflowPath,
    ...(input.input !== undefined ? { input: input.input } : {}),
    ...(input.adapter !== undefined ? { adapter: input.adapter } : {}),
    ...(input.owner !== undefined ? { owner: input.owner } : {}),
    ...(input.keep ? { keep: true } : {}),
    ...(intervalMs !== undefined ? { intervalMs } : {}),
  };
}

/** Read the asset store. Missing file = no assets. A corrupt
 * or malformed store refuses named (fail closed): silently
 * treating it as empty would drop every asset and its
 * baseline, and overwriting it on the next add would destroy
 * the record. The drive-time check catches this so a corrupt
 * store never breaks queue driving itself. */
export function readAssets(stateDir: string): Asset[] {
  const p = assetsPath(stateDir);
  if (!fs.existsSync(p)) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(p, "utf8"));
  } catch (e) {
    throw new AssetRefusal(
      `asset store ${p} is corrupt (${e instanceof Error ? e.message : String(e)}) — fix or remove it by hand; refusing to treat it as empty or overwrite it`,
    );
  }
  const assets = (parsed as { assets?: unknown })?.assets;
  if (!Array.isArray(assets)) {
    throw new AssetRefusal(
      `asset store ${p} is malformed (expected {"assets":[...]}) — fix or remove it by hand; refusing to treat it as empty or overwrite it`,
    );
  }
  for (const a of assets as Asset[]) {
    if (
      !a || typeof a !== "object" || typeof a.name !== "string" ||
      typeof a.watchPath !== "string" || typeof a.workflowPath !== "string" ||
      typeof a.lastHash !== "string" || typeof a.enabled !== "boolean" ||
      (a.intervalMs !== undefined &&
        (typeof a.intervalMs !== "number" || a.intervalMs < MIN_INTERVAL_MS || a.intervalMs > MAX_INTERVAL_MS)) ||
      (a.intervalMs !== undefined && typeof a.coveredThrough !== "string")
    ) {
      throw new AssetRefusal(
        `asset store ${p} holds a malformed asset (${JSON.stringify(a)?.slice(0, 160)}) — fix or remove it by hand; refusing to check or overwrite it`,
      );
    }
    if (typeof a.changeCount !== "number") a.changeCount = 0;
    if (typeof a.fireCount !== "number") a.fireCount = 0;
    if (typeof a.lastSize !== "number") a.lastSize = 0;
  }
  return assets as Asset[];
}

export function writeAssets(stateDir: string, assets: Asset[]): void {
  fs.mkdirSync(stateDir, { recursive: true });
  atomicWriteFile(assetsPath(stateDir), JSON.stringify({ assets }, null, 2) + "\n");
}
