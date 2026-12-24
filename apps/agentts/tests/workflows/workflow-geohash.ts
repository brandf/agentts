// geohash trap test workflow (PM
// 2026-12-24c slice 6). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  geohash,
  type GeohashResult,
  type GeohashSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface GeohashInput { mode: string; label: string }
export interface GeohashOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: GeohashResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: GeohashInput,
): GeohashOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(geohash({ name: "main", op: "configure", lat: 42.605, lon: -5.603, precision: 5 })));
    lines.push(describe(geohash({ name: "main", op: "query", direction: "north" })));
    lines.push(describe(geohash({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(geohash({ name: "main", op: "configure", lat: 42.605, lon: -5.603, precision: 5 })));
    lines.push(attempt("bad-op", () => geohash({ name: "main", op: "peek" } as unknown as GeohashSpec)));
    lines.push(attempt("reconfigure", () => geohash({ name: "main", op: "configure", lat: 0, lon: 0, precision: 5 })));
    lines.push(attempt("query-before-configure", () => geohash({ name: "fresh", op: "query", direction: "north" })));
    lines.push(attempt("bad-lat", () => geohash({ name: "other", op: "configure", lat: 91, lon: 0, precision: 5 })));
    lines.push(attempt("bad-lon", () => geohash({ name: "other", op: "configure", lat: 0, lon: 181, precision: 5 })));
    lines.push(attempt("bad-precision", () => geohash({ name: "other", op: "configure", lat: 0, lon: 0, precision: 0 })));
    lines.push(attempt("precision-too-big", () => geohash({ name: "other", op: "configure", lat: 0, lon: 0, precision: 13 })));
    lines.push(attempt("bad-direction", () => geohash({ name: "main", op: "query", direction: "up" })));
    lines.push(attempt("lat-on-query", () => geohash({ name: "main", op: "query", direction: "north", lat: 1 })));
    lines.push(attempt("secret-name", () => geohash({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => geohash({ name: "main", op: "status", password: "x" } as unknown as GeohashSpec)));
    lines.push(attempt("unknown-field", () => geohash({ name: "main", op: "status", retries: 3 } as unknown as GeohashSpec)));
    lines.push(`clean ${describe(geohash({ name: "main", op: "query", direction: "north" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(geohash({ name: "main", op: "configure", lat: 42.605, lon: -5.603, precision: 5 })));
    lines.push(attempt("direct-garbage", () =>
      trap<GeohashSpec, GeohashResult>("geohash", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<GeohashSpec, GeohashResult>("geohash", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-lat", () =>
      trap<GeohashSpec, GeohashResult>("geohash", { name: "other", op: "configure", lat: 91, lon: 0, precision: 5 })));
    lines.push(`clean ${describe(geohash({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(geohash({ name: "main", op: "configure", lat: 42.605, lon: -5.603, precision: 5 })));
    const g = gate({ question: "finish geohash?" });
    const status = geohash({ name: "main", op: "query", direction: "north" });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
