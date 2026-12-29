// kappa-3-ratio trap test workflow (sequence 2026-12-29c slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  kappa3Ratio,
  type Kappa3RatioResult,
  type Kappa3RatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface Kappa3RatioInput { mode: string; label: string }
export interface Kappa3RatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: Kappa3RatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: Kappa3RatioInput,
): Kappa3RatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(kappa3Ratio({ name: "main", op: "configure", kappa3figures: [0.08, 0.000064] })));
    lines.push(describe(kappa3Ratio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(kappa3Ratio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(kappa3Ratio({ name: "main", op: "configure", kappa3figures: [0.08, 0.000064] })));
    lines.push(attempt("bad-op", () => kappa3Ratio({ name: "main", op: "peek" } as unknown as Kappa3RatioSpec)));
    lines.push(attempt("reconfigure", () => kappa3Ratio({ name: "main", op: "configure", kappa3figures: [0.08, 0.000064] })));
    lines.push(attempt("query-before-configure", () => kappa3Ratio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-kappa3figures", () => kappa3Ratio({ name: "other", op: "configure", kappa3figures: [] } as unknown as Kappa3RatioSpec)));
    lines.push(attempt("bad-probe", () => kappa3Ratio({ name: "main", op: "query", probe: 0 } as unknown as Kappa3RatioSpec)));
    lines.push(attempt("kappa3figures-on-query", () => kappa3Ratio({ name: "main", op: "query", kappa3figures: [0.08, 0.000064], probe: 1 } as unknown as Kappa3RatioSpec)));
    lines.push(attempt("secret-name", () => kappa3Ratio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => kappa3Ratio({ name: "main", op: "status", password: "x" } as unknown as Kappa3RatioSpec)));
    lines.push(attempt("unknown-field", () => kappa3Ratio({ name: "main", op: "status", retries: 3 } as unknown as Kappa3RatioSpec)));
    lines.push(`clean ${describe(kappa3Ratio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(kappa3Ratio({ name: "main", op: "configure", kappa3figures: [0.08, 0.000064] })));
    lines.push(attempt("direct-garbage", () =>
      trap<Kappa3RatioSpec, Kappa3RatioResult>("kappa3Ratio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<Kappa3RatioSpec, Kappa3RatioResult>("kappa3Ratio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-kappa3figures", () =>
      trap<Kappa3RatioSpec, Kappa3RatioResult>("kappa3Ratio", { name: "other", op: "configure", kappa3figures: [] })));
    lines.push(`clean ${describe(kappa3Ratio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(kappa3Ratio({ name: "main", op: "configure", kappa3figures: [0.08, 0.000064] })));
    const g = gate({ question: "finish kappa-3-ratio?" });
    const status = kappa3Ratio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
