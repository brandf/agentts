// eulerian-path trap test workflow (PM
// 2026-12-23y slice 5). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  eulerianPath,
  type EulerianPathResult,
  type EulerianPathSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface EulerianPathInput { mode: string; label: string }
export interface EulerianPathOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: EulerianPathResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: EulerianPathInput,
): EulerianPathOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(eulerianPath({ name: "main", op: "configure", edges: ["a-b", "b-c", "c-d", "d-a", "a-c"] })));
    lines.push(describe(eulerianPath({ name: "main", op: "compute" })));
    lines.push(describe(eulerianPath({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(eulerianPath({ name: "main", op: "configure", edges: ["a-b", "b-c", "c-d", "d-a", "a-c"] })));
    lines.push(attempt("bad-op", () => eulerianPath({ name: "main", op: "peek" } as unknown as EulerianPathSpec)));
    lines.push(attempt("reconfigure", () => eulerianPath({ name: "main", op: "configure", edges: ["a-b"] })));
    lines.push(attempt("compute-before-configure", () => eulerianPath({ name: "fresh", op: "compute" })));
    lines.push(describe(eulerianPath({ name: "odd", op: "configure", edges: ["a-b", "a-c", "a-d"] })));
    lines.push(attempt("odd-degree", () => eulerianPath({ name: "odd", op: "compute" })));
    lines.push(describe(eulerianPath({ name: "disc", op: "configure", edges: ["a-b", "b-c", "c-a", "d-e", "e-f", "f-d"] })));
    lines.push(attempt("disconnected", () => eulerianPath({ name: "disc", op: "compute" })));
    lines.push(attempt("bad-edge", () => eulerianPath({ name: "other", op: "configure", edges: ["a-a"] })));
    lines.push(attempt("edges-on-compute", () => eulerianPath({ name: "main", op: "compute", edges: ["a-b"] })));
    lines.push(attempt("secret-name", () => eulerianPath({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => eulerianPath({ name: "main", op: "status", password: "x" } as unknown as EulerianPathSpec)));
    lines.push(attempt("unknown-field", () => eulerianPath({ name: "main", op: "status", retries: 3 } as unknown as EulerianPathSpec)));
    lines.push(`clean ${describe(eulerianPath({ name: "main", op: "compute" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(eulerianPath({ name: "main", op: "configure", edges: ["a-b", "b-c", "c-d", "d-a", "a-c"] })));
    lines.push(attempt("direct-garbage", () =>
      trap<EulerianPathSpec, EulerianPathResult>("eulerianPath", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<EulerianPathSpec, EulerianPathResult>("eulerianPath", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-edge", () =>
      trap<EulerianPathSpec, EulerianPathResult>("eulerianPath", { name: "other", op: "configure", edges: ["ab"] })));
    lines.push(`clean ${describe(eulerianPath({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(eulerianPath({ name: "main", op: "configure", edges: ["a-b", "b-c", "c-d", "d-a", "a-c"] })));
    const g = gate({ question: "finish eulerian-path?" });
    const status = eulerianPath({ name: "main", op: "compute" });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
