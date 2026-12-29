// kappa-ratio trap test workflow (sequence 2026-12-29 slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  kappaRatio,
  type KappaRatioResult,
  type KappaRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface KappaRatioInput { mode: string; label: string }
export interface KappaRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: KappaRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: KappaRatioInput,
): KappaRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(kappaRatio({ name: "main", op: "configure", kappafigures: [0.12, 0.02, 0.0016, 2] })));
    lines.push(describe(kappaRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(kappaRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(kappaRatio({ name: "main", op: "configure", kappafigures: [0.12, 0.02, 0.0016, 2] })));
    lines.push(attempt("bad-op", () => kappaRatio({ name: "main", op: "peek" } as unknown as KappaRatioSpec)));
    lines.push(attempt("reconfigure", () => kappaRatio({ name: "main", op: "configure", kappafigures: [0.12, 0.02, 0.0016, 2] })));
    lines.push(attempt("query-before-configure", () => kappaRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-kappafigures", () => kappaRatio({ name: "other", op: "configure", kappafigures: [] } as unknown as KappaRatioSpec)));
    lines.push(attempt("bad-probe", () => kappaRatio({ name: "main", op: "query", probe: 0 } as unknown as KappaRatioSpec)));
    lines.push(attempt("kappafigures-on-query", () => kappaRatio({ name: "main", op: "query", kappafigures: [0.12, 0.02, 0.0016, 2], probe: 1 } as unknown as KappaRatioSpec)));
    lines.push(attempt("secret-name", () => kappaRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => kappaRatio({ name: "main", op: "status", password: "x" } as unknown as KappaRatioSpec)));
    lines.push(attempt("unknown-field", () => kappaRatio({ name: "main", op: "status", retries: 3 } as unknown as KappaRatioSpec)));
    lines.push(`clean ${describe(kappaRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(kappaRatio({ name: "main", op: "configure", kappafigures: [0.12, 0.02, 0.0016, 2] })));
    lines.push(attempt("direct-garbage", () =>
      trap<KappaRatioSpec, KappaRatioResult>("kappaRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<KappaRatioSpec, KappaRatioResult>("kappaRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-kappafigures", () =>
      trap<KappaRatioSpec, KappaRatioResult>("kappaRatio", { name: "other", op: "configure", kappafigures: [] })));
    lines.push(`clean ${describe(kappaRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(kappaRatio({ name: "main", op: "configure", kappafigures: [0.12, 0.02, 0.0016, 2] })));
    const g = gate({ question: "finish kappa-ratio?" });
    const status = kappaRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
