// half-kelly trap test workflow (sequence 2026-12-29f slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  halfKelly,
  type HalfKellyResult,
  type HalfKellySpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface HalfKellyInput { mode: string; label: string }
export interface HalfKellyOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: HalfKellyResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: HalfKellyInput,
): HalfKellyOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(halfKelly({ name: "main", op: "configure", halfkellyfigures: [0.4, 0.08] })));
    lines.push(describe(halfKelly({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(halfKelly({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(halfKelly({ name: "main", op: "configure", halfkellyfigures: [0.4, 0.08] })));
    lines.push(attempt("bad-op", () => halfKelly({ name: "main", op: "peek" } as unknown as HalfKellySpec)));
    lines.push(attempt("reconfigure", () => halfKelly({ name: "main", op: "configure", halfkellyfigures: [0.4, 0.08] })));
    lines.push(attempt("query-before-configure", () => halfKelly({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-halfkellyfigures", () => halfKelly({ name: "other", op: "configure", halfkellyfigures: [] } as unknown as HalfKellySpec)));
    lines.push(attempt("bad-probe", () => halfKelly({ name: "main", op: "query", probe: 0 } as unknown as HalfKellySpec)));
    lines.push(attempt("halfkellyfigures-on-query", () => halfKelly({ name: "main", op: "query", halfkellyfigures: [0.4, 0.08], probe: 1 } as unknown as HalfKellySpec)));
    lines.push(attempt("secret-name", () => halfKelly({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => halfKelly({ name: "main", op: "status", password: "x" } as unknown as HalfKellySpec)));
    lines.push(attempt("unknown-field", () => halfKelly({ name: "main", op: "status", retries: 3 } as unknown as HalfKellySpec)));
    lines.push(`clean ${describe(halfKelly({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(halfKelly({ name: "main", op: "configure", halfkellyfigures: [0.4, 0.08] })));
    lines.push(attempt("direct-garbage", () =>
      trap<HalfKellySpec, HalfKellyResult>("halfKelly", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<HalfKellySpec, HalfKellyResult>("halfKelly", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-halfkellyfigures", () =>
      trap<HalfKellySpec, HalfKellyResult>("halfKelly", { name: "other", op: "configure", halfkellyfigures: [] })));
    lines.push(`clean ${describe(halfKelly({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(halfKelly({ name: "main", op: "configure", halfkellyfigures: [0.4, 0.08] })));
    const g = gate({ question: "finish half-kelly?" });
    const status = halfKelly({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
