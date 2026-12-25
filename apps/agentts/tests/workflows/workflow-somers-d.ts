// somers-d trap test workflow (PM 2026-12-24z slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  somersD,
  type SomersDResult,
  type SomersDSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SomersDInput { mode: string; label: string }
export interface SomersDOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SomersDResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SomersDInput,
): SomersDOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(somersD({ name: "main", op: "configure", x: [1, 2, 3, 4, 5], y: [2, 5, 3, 3, 6] })));
    lines.push(describe(somersD({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(somersD({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(somersD({ name: "main", op: "configure", x: [1, 2, 3, 4, 5], y: [2, 5, 3, 3, 6] })));
    lines.push(attempt("bad-op", () => somersD({ name: "main", op: "peek" } as unknown as SomersDSpec)));
    lines.push(attempt("reconfigure", () => somersD({ name: "main", op: "configure", x: [1, 2, 3, 4, 5], y: [2, 5, 3, 3, 6] })));
    lines.push(attempt("query-before-configure", () => somersD({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-x", () => somersD({ name: "other", op: "configure", x: [1, 2], y: [2, 5, 3, 3, 6] } as unknown as SomersDSpec)));
    lines.push(attempt("bad-y", () => somersD({ name: "other", op: "configure", x: [1, 2, 3, 4, 5], y: [2, 5] } as unknown as SomersDSpec)));
    lines.push(attempt("bad-probe", () => somersD({ name: "main", op: "query", probe: 0 } as unknown as SomersDSpec)));
    lines.push(attempt("x-on-query", () => somersD({ name: "main", op: "query", x: [1, 2, 3, 4, 5], probe: 1 } as unknown as SomersDSpec)));
    lines.push(attempt("secret-name", () => somersD({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => somersD({ name: "main", op: "status", password: "x" } as unknown as SomersDSpec)));
    lines.push(attempt("unknown-field", () => somersD({ name: "main", op: "status", retries: 3 } as unknown as SomersDSpec)));
    lines.push(`clean ${describe(somersD({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(somersD({ name: "main", op: "configure", x: [1, 2, 3, 4, 5], y: [2, 5, 3, 3, 6] })));
    lines.push(attempt("direct-garbage", () =>
      trap<SomersDSpec, SomersDResult>("somersD", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SomersDSpec, SomersDResult>("somersD", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-y", () =>
      trap<SomersDSpec, SomersDResult>("somersD", { name: "other", op: "configure", x: [1, 2, 3, 4, 5], y: [2, 5] })));
    lines.push(`clean ${describe(somersD({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(somersD({ name: "main", op: "configure", x: [1, 2, 3, 4, 5], y: [2, 5, 3, 3, 6] })));
    const g = gate({ question: "finish somers-d?" });
    const status = somersD({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
