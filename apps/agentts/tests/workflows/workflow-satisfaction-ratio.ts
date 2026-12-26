// satisfaction-ratio trap test workflow (sequence 2026-12-25ay slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  satisfactionRatio,
  type SatisfactionRatioResult,
  type SatisfactionRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SatisfactionRatioInput { mode: string; label: string }
export interface SatisfactionRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SatisfactionRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SatisfactionRatioInput,
): SatisfactionRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(satisfactionRatio({ name: "main", op: "configure", satisfactionfigures: [880, 1000, 790] })));
    lines.push(describe(satisfactionRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(satisfactionRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(satisfactionRatio({ name: "main", op: "configure", satisfactionfigures: [880, 1000, 790] })));
    lines.push(attempt("bad-op", () => satisfactionRatio({ name: "main", op: "peek" } as unknown as SatisfactionRatioSpec)));
    lines.push(attempt("reconfigure", () => satisfactionRatio({ name: "main", op: "configure", satisfactionfigures: [880, 1000, 790] })));
    lines.push(attempt("query-before-configure", () => satisfactionRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-satisfactionfigures", () => satisfactionRatio({ name: "other", op: "configure", satisfactionfigures: [] } as unknown as SatisfactionRatioSpec)));
    lines.push(attempt("bad-probe", () => satisfactionRatio({ name: "main", op: "query", probe: 0 } as unknown as SatisfactionRatioSpec)));
    lines.push(attempt("satisfactionfigures-on-query", () => satisfactionRatio({ name: "main", op: "query", satisfactionfigures: [880, 1000, 790], probe: 1 } as unknown as SatisfactionRatioSpec)));
    lines.push(attempt("secret-name", () => satisfactionRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => satisfactionRatio({ name: "main", op: "status", password: "x" } as unknown as SatisfactionRatioSpec)));
    lines.push(attempt("unknown-field", () => satisfactionRatio({ name: "main", op: "status", retries: 3 } as unknown as SatisfactionRatioSpec)));
    lines.push(`clean ${describe(satisfactionRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(satisfactionRatio({ name: "main", op: "configure", satisfactionfigures: [880, 1000, 790] })));
    lines.push(attempt("direct-garbage", () =>
      trap<SatisfactionRatioSpec, SatisfactionRatioResult>("satisfactionRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SatisfactionRatioSpec, SatisfactionRatioResult>("satisfactionRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-satisfactionfigures", () =>
      trap<SatisfactionRatioSpec, SatisfactionRatioResult>("satisfactionRatio", { name: "other", op: "configure", satisfactionfigures: [] })));
    lines.push(`clean ${describe(satisfactionRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(satisfactionRatio({ name: "main", op: "configure", satisfactionfigures: [880, 1000, 790] })));
    const g = gate({ question: "finish satisfaction-ratio?" });
    const status = satisfactionRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
