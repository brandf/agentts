// Cache trap test workflow (PM 2026-12-23h
// slice 1). Modes: basic/mock (set, hit, TTL
// expiry boundary, re-set new version, invalidate
// exact, miss, status), hostile (bad key/op, set
// without value, bad ttl/version, stale version,
// fields on get, invalidate-missing, secret
// name/key/field/value, unknown field refusals
// caught by name around a clean entry),
// direct-hostile, kill (set, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, caches on).
import {
  cache,
  gate,
  sleep,
  type CacheResult,
  type CacheSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CacheInput { mode: string; label: string }
export interface CacheOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CacheResult): string {
  return `${r.name}:${r.key}:${r.op}:${r.status}:v=${r.version}` +
    `:value=${JSON.stringify(r.value)}`;
}

export default function run(input: CacheInput): CacheOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(cache(
      { name: "cache", key: "user-1", op: "set",
        value: { plan: "pro" }, ttlMs: 1000, version: 1 })));
    lines.push(describe(cache(
      { name: "cache", key: "user-1", op: "get" })));
    sleep({ ms: 1000 });
    const expired = cache({ name: "cache", key: "user-1", op: "get" });
    lines.push(describe(expired));
    lines.push(describe(cache(
      { name: "cache", key: "user-1", op: "set",
        value: { plan: "team" }, ttlMs: 60_000, version: 2 })));
    lines.push(describe(cache(
      { name: "cache", key: "user-1", op: "get" })));
    lines.push(describe(cache(
      { name: "cache", key: "user-1", op: "invalidate" })));
    lines.push(describe(cache(
      { name: "cache", key: "user-1", op: "get" })));
    lines.push(describe(cache(
      { name: "cache", key: "user-1", op: "status" })));
    return { value: `${input.mode}:${describe(expired)}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(cache(
      { name: "cache", key: "user-1", op: "set",
        value: { plan: "pro" }, ttlMs: 60_000, version: 1 })));
    lines.push(attempt("bad-key", () => cache(
      { name: "cache", key: "../x", op: "get" })));
    lines.push(attempt("bad-op", () => cache(
      { name: "cache", key: "user-1", op: "peek" } as unknown as CacheSpec)));
    lines.push(attempt("set-no-value", () => cache(
      { name: "cache", key: "user-2", op: "set" })));
    lines.push(attempt("ttl-zero", () => cache(
      { name: "cache", key: "user-1", op: "set", value: 1, ttlMs: 0 })));
    lines.push(attempt("ttl-oversized", () => cache(
      { name: "cache", key: "user-1", op: "set", value: 1,
        ttlMs: 86_400_001 })));
    lines.push(attempt("stale-version", () => cache(
      { name: "cache", key: "user-1", op: "set", value: 1, version: 1 })));
    lines.push(attempt("version-zero", () => cache(
      { name: "cache", key: "user-1", op: "set", value: 1, version: 0 })));
    lines.push(attempt("get-with-value", () => cache(
      { name: "cache", key: "user-1", op: "get", value: 1 })));
    lines.push(attempt("invalidate-missing", () => cache(
      { name: "cache", key: "user-9", op: "invalidate" })));
    lines.push(attempt("secret-key", () => cache(
      { name: "cache", key: "apiKey", op: "get" })));
    lines.push(attempt("secret-name", () => cache(
      { name: "apiKey", key: "user-1", op: "get" })));
    lines.push(attempt("secret-field", () => cache(
      { name: "cache", key: "user-1", op: "get",
        password: "y" } as unknown as CacheSpec)));
    lines.push(attempt("secret-in-value", () => cache(
      { name: "cache", key: "user-2", op: "set",
        value: { apiToken: "y" } })));
    lines.push(attempt("unknown-field", () => cache(
      { name: "cache", key: "user-1", op: "get",
        retries: 3 } as unknown as CacheSpec)));
    lines.push(`clean ${describe(cache(
      { name: "cache", key: "user-1", op: "get" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(cache(
      { name: "cache", key: "user-1", op: "set",
        value: { plan: "pro" }, version: 1 })));
    lines.push(attempt("direct-garbage", () =>
      trap<CacheSpec, CacheResult>("cache", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CacheSpec, CacheResult>("cache", {
        name: "cache", key: "user-1", op: "get", apiToken: "y",
      })));
    lines.push(attempt("direct-stale", () =>
      trap<CacheSpec, CacheResult>("cache", {
        name: "cache", key: "user-1", op: "set", value: 1, version: 1,
      })));
    lines.push(`clean ${describe(cache(
      { name: "cache", key: "user-1", op: "invalidate" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(cache(
      { name: "cache", key: "user-1", op: "set",
        value: { plan: "pro" }, ttlMs: 60_000, version: 1 })));
    const g = gate({ question: "finish cache?" });
    lines.push(describe(cache(
      { name: "cache", key: "user-1", op: "get" })));
    lines.push(describe(cache(
      { name: "cache", key: "user-1", op: "set",
        value: { plan: "team" }, ttlMs: 60_000, version: 2 })));
    const next = cache({ name: "cache", key: "user-1", op: "get" });
    lines.push(describe(next));
    return { value: `kill:${g.answer}:${describe(next)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
