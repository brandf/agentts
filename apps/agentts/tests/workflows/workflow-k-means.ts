// k-means trap test workflow (PM
// 2026-12-23p slice 5). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  kMeans,
  type KMeansResult,
  type KMeansSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface KMeansInput { mode: string; label: string }
export interface KMeansOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: KMeansResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:points=${r.points.join(";") || "-"}:clusters=${r.clusters.join(";") || "-"}`;
}

export default function run(
  input: KMeansInput,
): KMeansOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(kMeans({ name: "obs", op: "add-point", point: "a", x: 0, y: 0 })));
    lines.push(describe(kMeans({ name: "obs", op: "add-point", point: "b", x: 0, y: 1000 })));
    lines.push(describe(kMeans({ name: "obs", op: "add-point", point: "c", x: 10000, y: 10000 })));
    lines.push(describe(kMeans({ name: "obs", op: "add-point", point: "d", x: 10000, y: 11000 })));
    lines.push(describe(kMeans({ name: "obs", op: "cluster", k: 2 })));
    lines.push(describe(kMeans({ name: "obs", op: "status", point: "c" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(kMeans({ name: "obs", op: "add-point", point: "a", x: 0, y: 0 })));
    lines.push(attempt("bad-op", () => kMeans({ name: "obs", op: "peek" } as unknown as KMeansSpec)));
    lines.push(attempt("duplicate-point", () => kMeans({ name: "obs", op: "add-point", point: "a", x: 5, y: 5 })));
    lines.push(attempt("k-too-large", () => kMeans({ name: "obs", op: "cluster", k: 2 })));
    lines.push(attempt("cluster-empty", () => kMeans({ name: "emptyobs", op: "cluster", k: 1 })));
    lines.push(attempt("unknown-point", () => kMeans({ name: "obs", op: "status", point: "ghost" })));
    lines.push(attempt("x-on-cluster", () => kMeans({ name: "obs", op: "cluster", k: 1, x: 3 })));
    lines.push(attempt("coord-out-of-range", () => kMeans({ name: "obs", op: "add-point", point: "z", x: 100001, y: 0 })));
    lines.push(attempt("secret-name", () => kMeans({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => kMeans({ name: "obs", op: "status", password: "x" } as unknown as KMeansSpec)));
    lines.push(attempt("unknown-field", () => kMeans({ name: "obs", op: "status", retries: 3 } as unknown as KMeansSpec)));
    lines.push(describe(kMeans({ name: "obs", op: "add-point", point: "b", x: 0, y: 1000 })));
    lines.push(`clean ${describe(kMeans({ name: "obs", op: "cluster", k: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(kMeans({ name: "obs", op: "add-point", point: "a", x: 0, y: 0 })));
    lines.push(attempt("direct-garbage", () =>
      trap<KMeansSpec, KMeansResult>("kMeans", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<KMeansSpec, KMeansResult>("kMeans", { name: "obs", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-x-garbage", () =>
      trap<KMeansSpec, KMeansResult>("kMeans", { name: "obs", op: "add-point", point: "b", x: "no", y: 0 })));
    lines.push(`clean ${describe(kMeans({ name: "obs", op: "status", point: "a" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(kMeans({ name: "obs", op: "add-point", point: "a", x: 0, y: 0 })));
    const g = gate({ question: "finish k-means?" });
    lines.push(describe(kMeans({ name: "obs", op: "add-point", point: "c", x: 10000, y: 10000 })));
    const status = kMeans({ name: "obs", op: "cluster", k: 2 });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
