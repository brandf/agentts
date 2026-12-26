// adoption-ratio trap test workflow (sequence 2026-12-25ay slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  adoptionRatio,
  type AdoptionRatioResult,
  type AdoptionRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface AdoptionRatioInput { mode: string; label: string }
export interface AdoptionRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: AdoptionRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: AdoptionRatioInput,
): AdoptionRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(adoptionRatio({ name: "main", op: "configure", adoptionfigures: [530, 1000, 410] })));
    lines.push(describe(adoptionRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(adoptionRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(adoptionRatio({ name: "main", op: "configure", adoptionfigures: [530, 1000, 410] })));
    lines.push(attempt("bad-op", () => adoptionRatio({ name: "main", op: "peek" } as unknown as AdoptionRatioSpec)));
    lines.push(attempt("reconfigure", () => adoptionRatio({ name: "main", op: "configure", adoptionfigures: [530, 1000, 410] })));
    lines.push(attempt("query-before-configure", () => adoptionRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-adoptionfigures", () => adoptionRatio({ name: "other", op: "configure", adoptionfigures: [] } as unknown as AdoptionRatioSpec)));
    lines.push(attempt("bad-probe", () => adoptionRatio({ name: "main", op: "query", probe: 0 } as unknown as AdoptionRatioSpec)));
    lines.push(attempt("adoptionfigures-on-query", () => adoptionRatio({ name: "main", op: "query", adoptionfigures: [530, 1000, 410], probe: 1 } as unknown as AdoptionRatioSpec)));
    lines.push(attempt("secret-name", () => adoptionRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => adoptionRatio({ name: "main", op: "status", password: "x" } as unknown as AdoptionRatioSpec)));
    lines.push(attempt("unknown-field", () => adoptionRatio({ name: "main", op: "status", retries: 3 } as unknown as AdoptionRatioSpec)));
    lines.push(`clean ${describe(adoptionRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(adoptionRatio({ name: "main", op: "configure", adoptionfigures: [530, 1000, 410] })));
    lines.push(attempt("direct-garbage", () =>
      trap<AdoptionRatioSpec, AdoptionRatioResult>("adoptionRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<AdoptionRatioSpec, AdoptionRatioResult>("adoptionRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-adoptionfigures", () =>
      trap<AdoptionRatioSpec, AdoptionRatioResult>("adoptionRatio", { name: "other", op: "configure", adoptionfigures: [] })));
    lines.push(`clean ${describe(adoptionRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(adoptionRatio({ name: "main", op: "configure", adoptionfigures: [530, 1000, 410] })));
    const g = gate({ question: "finish adoption-ratio?" });
    const status = adoptionRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
