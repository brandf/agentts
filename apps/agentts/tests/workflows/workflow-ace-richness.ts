// ace-richness trap test workflow (PM 2026-12-25s slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  aceRichness,
  type AceRichnessResult,
  type AceRichnessSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface AceRichnessInput { mode: string; label: string }
export interface AceRichnessOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: AceRichnessResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: AceRichnessInput,
): AceRichnessOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(aceRichness({ name: "main", op: "configure", counts: [1, 1, 2, 3, 20, 30] })));
    lines.push(describe(aceRichness({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(aceRichness({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(aceRichness({ name: "main", op: "configure", counts: [1, 1, 2, 3, 20, 30] })));
    lines.push(attempt("bad-op", () => aceRichness({ name: "main", op: "peek" } as unknown as AceRichnessSpec)));
    lines.push(attempt("reconfigure", () => aceRichness({ name: "main", op: "configure", counts: [1, 1, 2, 3, 20, 30] })));
    lines.push(attempt("query-before-configure", () => aceRichness({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-counts", () => aceRichness({ name: "other", op: "configure", counts: [] } as unknown as AceRichnessSpec)));
    lines.push(attempt("bad-probe", () => aceRichness({ name: "main", op: "query", probe: 0 } as unknown as AceRichnessSpec)));
    lines.push(attempt("counts-on-query", () => aceRichness({ name: "main", op: "query", counts: [1, 1, 2, 3, 20, 30], probe: 1 } as unknown as AceRichnessSpec)));
    lines.push(attempt("secret-name", () => aceRichness({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => aceRichness({ name: "main", op: "status", password: "x" } as unknown as AceRichnessSpec)));
    lines.push(attempt("unknown-field", () => aceRichness({ name: "main", op: "status", retries: 3 } as unknown as AceRichnessSpec)));
    lines.push(`clean ${describe(aceRichness({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(aceRichness({ name: "main", op: "configure", counts: [1, 1, 2, 3, 20, 30] })));
    lines.push(attempt("direct-garbage", () =>
      trap<AceRichnessSpec, AceRichnessResult>("aceRichness", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<AceRichnessSpec, AceRichnessResult>("aceRichness", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-counts", () =>
      trap<AceRichnessSpec, AceRichnessResult>("aceRichness", { name: "other", op: "configure", counts: [] })));
    lines.push(`clean ${describe(aceRichness({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(aceRichness({ name: "main", op: "configure", counts: [1, 1, 2, 3, 20, 30] })));
    const g = gate({ question: "finish ace-richness?" });
    const status = aceRichness({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
