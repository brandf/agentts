// deletability-ratio trap test workflow (sequence 2026-12-25bq slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  deletabilityRatio,
  type DeletabilityRatioResult,
  type DeletabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DeletabilityRatioInput { mode: string; label: string }
export interface DeletabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DeletabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DeletabilityRatioInput,
): DeletabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(deletabilityRatio({ name: "main", op: "configure", deletabilityfigures: [890, 1000, 570] })));
    lines.push(describe(deletabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(deletabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(deletabilityRatio({ name: "main", op: "configure", deletabilityfigures: [890, 1000, 570] })));
    lines.push(attempt("bad-op", () => deletabilityRatio({ name: "main", op: "peek" } as unknown as DeletabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => deletabilityRatio({ name: "main", op: "configure", deletabilityfigures: [890, 1000, 570] })));
    lines.push(attempt("query-before-configure", () => deletabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-deletabilityfigures", () => deletabilityRatio({ name: "other", op: "configure", deletabilityfigures: [] } as unknown as DeletabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => deletabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as DeletabilityRatioSpec)));
    lines.push(attempt("deletabilityfigures-on-query", () => deletabilityRatio({ name: "main", op: "query", deletabilityfigures: [890, 1000, 570], probe: 1 } as unknown as DeletabilityRatioSpec)));
    lines.push(attempt("secret-name", () => deletabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => deletabilityRatio({ name: "main", op: "status", password: "x" } as unknown as DeletabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => deletabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as DeletabilityRatioSpec)));
    lines.push(`clean ${describe(deletabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(deletabilityRatio({ name: "main", op: "configure", deletabilityfigures: [890, 1000, 570] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DeletabilityRatioSpec, DeletabilityRatioResult>("deletabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DeletabilityRatioSpec, DeletabilityRatioResult>("deletabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-deletabilityfigures", () =>
      trap<DeletabilityRatioSpec, DeletabilityRatioResult>("deletabilityRatio", { name: "other", op: "configure", deletabilityfigures: [] })));
    lines.push(`clean ${describe(deletabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(deletabilityRatio({ name: "main", op: "configure", deletabilityfigures: [890, 1000, 570] })));
    const g = gate({ question: "finish deletability-ratio?" });
    const status = deletabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
