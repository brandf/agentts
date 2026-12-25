// kolmogorov-smirnov trap test workflow (PM
// 2026-12-24s slice 6). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  kolmogorovSmirnov,
  type KolmogorovSmirnovResult,
  type KolmogorovSmirnovSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface KolmogorovSmirnovInput { mode: string; label: string }
export interface KolmogorovSmirnovOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: KolmogorovSmirnovResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: KolmogorovSmirnovInput,
): KolmogorovSmirnovOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(kolmogorovSmirnov({ name: "main", op: "configure", sampleA: [1.2, 2.3, 1.8, 2.9, 3.1, 2.2, 1.5, 2.7], sampleB: [2.8, 3.4, 3.0, 3.9, 2.6, 3.3, 4.1, 3.6, 3.2] })));
    lines.push(describe(kolmogorovSmirnov({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(kolmogorovSmirnov({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(kolmogorovSmirnov({ name: "main", op: "configure", sampleA: [1.2, 2.3, 1.8, 2.9, 3.1, 2.2, 1.5, 2.7], sampleB: [2.8, 3.4, 3.0, 3.9, 2.6, 3.3, 4.1, 3.6, 3.2] })));
    lines.push(attempt("bad-op", () => kolmogorovSmirnov({ name: "main", op: "peek" } as unknown as KolmogorovSmirnovSpec)));
    lines.push(attempt("reconfigure", () => kolmogorovSmirnov({ name: "main", op: "configure", sampleA: [1.2, 2.3, 1.8, 2.9, 3.1, 2.2, 1.5, 2.7], sampleB: [2.8, 3.4, 3.0, 3.9, 2.6, 3.3, 4.1, 3.6, 3.2] })));
    lines.push(attempt("query-before-configure", () => kolmogorovSmirnov({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-sampleA", () => kolmogorovSmirnov({ name: "other", op: "configure", sampleA: [1.2], sampleB: [2.8, 3.4, 3.0, 3.9, 2.6, 3.3, 4.1, 3.6, 3.2] } as unknown as KolmogorovSmirnovSpec)));
    lines.push(attempt("bad-sampleB", () => kolmogorovSmirnov({ name: "other", op: "configure", sampleA: [1.2, 2.3, 1.8, 2.9, 3.1, 2.2, 1.5, 2.7], sampleB: [] } as unknown as KolmogorovSmirnovSpec)));
    lines.push(attempt("bad-probe", () => kolmogorovSmirnov({ name: "main", op: "query", probe: 0 } as unknown as KolmogorovSmirnovSpec)));
    lines.push(attempt("sampleA-on-query", () => kolmogorovSmirnov({ name: "main", op: "query", sampleA: [1.2, 2.3, 1.8, 2.9, 3.1, 2.2, 1.5, 2.7], probe: 1 } as unknown as KolmogorovSmirnovSpec)));
    lines.push(attempt("secret-name", () => kolmogorovSmirnov({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => kolmogorovSmirnov({ name: "main", op: "status", password: "x" } as unknown as KolmogorovSmirnovSpec)));
    lines.push(attempt("unknown-field", () => kolmogorovSmirnov({ name: "main", op: "status", retries: 3 } as unknown as KolmogorovSmirnovSpec)));
    lines.push(`clean ${describe(kolmogorovSmirnov({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(kolmogorovSmirnov({ name: "main", op: "configure", sampleA: [1.2, 2.3, 1.8, 2.9, 3.1, 2.2, 1.5, 2.7], sampleB: [2.8, 3.4, 3.0, 3.9, 2.6, 3.3, 4.1, 3.6, 3.2] })));
    lines.push(attempt("direct-garbage", () =>
      trap<KolmogorovSmirnovSpec, KolmogorovSmirnovResult>("kolmogorovSmirnov", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<KolmogorovSmirnovSpec, KolmogorovSmirnovResult>("kolmogorovSmirnov", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-sampleB", () =>
      trap<KolmogorovSmirnovSpec, KolmogorovSmirnovResult>("kolmogorovSmirnov", { name: "other", op: "configure", sampleA: [1.2, 2.3, 1.8, 2.9, 3.1, 2.2, 1.5, 2.7], sampleB: [] })));
    lines.push(`clean ${describe(kolmogorovSmirnov({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(kolmogorovSmirnov({ name: "main", op: "configure", sampleA: [1.2, 2.3, 1.8, 2.9, 3.1, 2.2, 1.5, 2.7], sampleB: [2.8, 3.4, 3.0, 3.9, 2.6, 3.3, 4.1, 3.6, 3.2] })));
    const g = gate({ question: "finish kolmogorov-smirnov?" });
    const status = kolmogorovSmirnov({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
