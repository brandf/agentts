// kd-tree trap test workflow (PM
// 2026-12-24c slice 3). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  kdTree,
  type KdTreeResult,
  type KdTreeSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface KdTreeInput { mode: string; label: string }
export interface KdTreeOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: KdTreeResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: KdTreeInput,
): KdTreeOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(kdTree({ name: "main", op: "configure", points: ["a:2,3", "b:5,4", "c:9,6", "d:4,7", "e:8,1", "f:7,2", "g:1,5"] })));
    lines.push(describe(kdTree({ name: "main", op: "query", x: 6, y: 5 })));
    lines.push(describe(kdTree({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(kdTree({ name: "main", op: "configure", points: ["a:2,3", "b:5,4", "c:9,6", "d:4,7", "e:8,1", "f:7,2", "g:1,5"] })));
    lines.push(attempt("bad-op", () => kdTree({ name: "main", op: "peek" } as unknown as KdTreeSpec)));
    lines.push(attempt("reconfigure", () => kdTree({ name: "main", op: "configure", points: ["x:0,0"] })));
    lines.push(attempt("query-before-configure", () => kdTree({ name: "fresh", op: "query", x: 0, y: 0 })));
    lines.push(attempt("duplicate-label", () => kdTree({ name: "other", op: "configure", points: ["a:1,1", "a:2,2"] })));
    lines.push(attempt("duplicate-point", () => kdTree({ name: "other", op: "configure", points: ["a:1,1", "b:1,1"] })));
    lines.push(attempt("bad-point", () => kdTree({ name: "other", op: "configure", points: ["a:1"] })));
    lines.push(attempt("empty-points", () => kdTree({ name: "other", op: "configure", points: [] })));
    lines.push(attempt("bad-query", () => kdTree({ name: "main", op: "query", x: "6", y: 5 } as unknown as KdTreeSpec)));
    lines.push(attempt("points-on-query", () => kdTree({ name: "main", op: "query", x: 6, y: 5, points: ["a:1,1"] })));
    lines.push(attempt("secret-name", () => kdTree({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => kdTree({ name: "main", op: "status", password: "x" } as unknown as KdTreeSpec)));
    lines.push(attempt("unknown-field", () => kdTree({ name: "main", op: "status", retries: 3 } as unknown as KdTreeSpec)));
    lines.push(`clean ${describe(kdTree({ name: "main", op: "query", x: 6, y: 5 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(kdTree({ name: "main", op: "configure", points: ["a:2,3", "b:5,4", "c:9,6", "d:4,7", "e:8,1", "f:7,2", "g:1,5"] })));
    lines.push(attempt("direct-garbage", () =>
      trap<KdTreeSpec, KdTreeResult>("kdTree", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<KdTreeSpec, KdTreeResult>("kdTree", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-duplicate", () =>
      trap<KdTreeSpec, KdTreeResult>("kdTree", { name: "other", op: "configure", points: ["a:1,1", "b:1,1"] })));
    lines.push(`clean ${describe(kdTree({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(kdTree({ name: "main", op: "configure", points: ["a:2,3", "b:5,4", "c:9,6", "d:4,7", "e:8,1", "f:7,2", "g:1,5"] })));
    const g = gate({ question: "finish kd-tree?" });
    const status = kdTree({ name: "main", op: "query", x: 6, y: 5 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
