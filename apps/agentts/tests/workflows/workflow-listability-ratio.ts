// listability-ratio trap test workflow (sequence 2026-12-25cs slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  listabilityRatio,
  type ListabilityRatioResult,
  type ListabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ListabilityRatioInput { mode: string; label: string }
export interface ListabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ListabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ListabilityRatioInput,
): ListabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(listabilityRatio({ name: "main", op: "configure", listabilityfigures: [950, 1000, 700] })));
    lines.push(describe(listabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(listabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(listabilityRatio({ name: "main", op: "configure", listabilityfigures: [950, 1000, 700] })));
    lines.push(attempt("bad-op", () => listabilityRatio({ name: "main", op: "peek" } as unknown as ListabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => listabilityRatio({ name: "main", op: "configure", listabilityfigures: [950, 1000, 700] })));
    lines.push(attempt("query-before-configure", () => listabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-listabilityfigures", () => listabilityRatio({ name: "other", op: "configure", listabilityfigures: [] } as unknown as ListabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => listabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ListabilityRatioSpec)));
    lines.push(attempt("listabilityfigures-on-query", () => listabilityRatio({ name: "main", op: "query", listabilityfigures: [950, 1000, 700], probe: 1 } as unknown as ListabilityRatioSpec)));
    lines.push(attempt("secret-name", () => listabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => listabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ListabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => listabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ListabilityRatioSpec)));
    lines.push(`clean ${describe(listabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(listabilityRatio({ name: "main", op: "configure", listabilityfigures: [950, 1000, 700] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ListabilityRatioSpec, ListabilityRatioResult>("listabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ListabilityRatioSpec, ListabilityRatioResult>("listabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-listabilityfigures", () =>
      trap<ListabilityRatioSpec, ListabilityRatioResult>("listabilityRatio", { name: "other", op: "configure", listabilityfigures: [] })));
    lines.push(`clean ${describe(listabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(listabilityRatio({ name: "main", op: "configure", listabilityfigures: [950, 1000, 700] })));
    const g = gate({ question: "finish listability-ratio?" });
    const status = listabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
