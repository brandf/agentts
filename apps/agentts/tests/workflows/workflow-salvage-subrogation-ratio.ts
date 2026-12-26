// salvage-subrogation-ratio trap test workflow (sequence 2026-12-25ar slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  salvageSubrogationRatio,
  type SalvageSubrogationRatioResult,
  type SalvageSubrogationRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SalvageSubrogationRatioInput { mode: string; label: string }
export interface SalvageSubrogationRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SalvageSubrogationRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SalvageSubrogationRatioInput,
): SalvageSubrogationRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(salvageSubrogationRatio({ name: "main", op: "configure", salvagesubrogationfigures: [60, 1000, 25] })));
    lines.push(describe(salvageSubrogationRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(salvageSubrogationRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(salvageSubrogationRatio({ name: "main", op: "configure", salvagesubrogationfigures: [60, 1000, 25] })));
    lines.push(attempt("bad-op", () => salvageSubrogationRatio({ name: "main", op: "peek" } as unknown as SalvageSubrogationRatioSpec)));
    lines.push(attempt("reconfigure", () => salvageSubrogationRatio({ name: "main", op: "configure", salvagesubrogationfigures: [60, 1000, 25] })));
    lines.push(attempt("query-before-configure", () => salvageSubrogationRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-salvagesubrogationfigures", () => salvageSubrogationRatio({ name: "other", op: "configure", salvagesubrogationfigures: [] } as unknown as SalvageSubrogationRatioSpec)));
    lines.push(attempt("bad-probe", () => salvageSubrogationRatio({ name: "main", op: "query", probe: 0 } as unknown as SalvageSubrogationRatioSpec)));
    lines.push(attempt("salvagesubrogationfigures-on-query", () => salvageSubrogationRatio({ name: "main", op: "query", salvagesubrogationfigures: [60, 1000, 25], probe: 1 } as unknown as SalvageSubrogationRatioSpec)));
    lines.push(attempt("secret-name", () => salvageSubrogationRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => salvageSubrogationRatio({ name: "main", op: "status", password: "x" } as unknown as SalvageSubrogationRatioSpec)));
    lines.push(attempt("unknown-field", () => salvageSubrogationRatio({ name: "main", op: "status", retries: 3 } as unknown as SalvageSubrogationRatioSpec)));
    lines.push(`clean ${describe(salvageSubrogationRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(salvageSubrogationRatio({ name: "main", op: "configure", salvagesubrogationfigures: [60, 1000, 25] })));
    lines.push(attempt("direct-garbage", () =>
      trap<SalvageSubrogationRatioSpec, SalvageSubrogationRatioResult>("salvageSubrogationRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SalvageSubrogationRatioSpec, SalvageSubrogationRatioResult>("salvageSubrogationRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-salvagesubrogationfigures", () =>
      trap<SalvageSubrogationRatioSpec, SalvageSubrogationRatioResult>("salvageSubrogationRatio", { name: "other", op: "configure", salvagesubrogationfigures: [] })));
    lines.push(`clean ${describe(salvageSubrogationRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(salvageSubrogationRatio({ name: "main", op: "configure", salvagesubrogationfigures: [60, 1000, 25] })));
    const g = gate({ question: "finish salvage-subrogation-ratio?" });
    const status = salvageSubrogationRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
