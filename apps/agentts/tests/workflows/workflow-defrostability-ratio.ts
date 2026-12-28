// defrostability-ratio trap test workflow (sequence 2026-12-25db slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  defrostabilityRatio,
  type DefrostabilityRatioResult,
  type DefrostabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DefrostabilityRatioInput { mode: string; label: string }
export interface DefrostabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DefrostabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DefrostabilityRatioInput,
): DefrostabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(defrostabilityRatio({ name: "main", op: "configure", defrostabilityfigures: [580, 1000, 220] })));
    lines.push(describe(defrostabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(defrostabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(defrostabilityRatio({ name: "main", op: "configure", defrostabilityfigures: [580, 1000, 220] })));
    lines.push(attempt("bad-op", () => defrostabilityRatio({ name: "main", op: "peek" } as unknown as DefrostabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => defrostabilityRatio({ name: "main", op: "configure", defrostabilityfigures: [580, 1000, 220] })));
    lines.push(attempt("query-before-configure", () => defrostabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-defrostabilityfigures", () => defrostabilityRatio({ name: "other", op: "configure", defrostabilityfigures: [] } as unknown as DefrostabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => defrostabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as DefrostabilityRatioSpec)));
    lines.push(attempt("defrostabilityfigures-on-query", () => defrostabilityRatio({ name: "main", op: "query", defrostabilityfigures: [580, 1000, 220], probe: 1 } as unknown as DefrostabilityRatioSpec)));
    lines.push(attempt("secret-name", () => defrostabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => defrostabilityRatio({ name: "main", op: "status", password: "x" } as unknown as DefrostabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => defrostabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as DefrostabilityRatioSpec)));
    lines.push(`clean ${describe(defrostabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(defrostabilityRatio({ name: "main", op: "configure", defrostabilityfigures: [580, 1000, 220] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DefrostabilityRatioSpec, DefrostabilityRatioResult>("defrostabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DefrostabilityRatioSpec, DefrostabilityRatioResult>("defrostabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-defrostabilityfigures", () =>
      trap<DefrostabilityRatioSpec, DefrostabilityRatioResult>("defrostabilityRatio", { name: "other", op: "configure", defrostabilityfigures: [] })));
    lines.push(`clean ${describe(defrostabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(defrostabilityRatio({ name: "main", op: "configure", defrostabilityfigures: [580, 1000, 220] })));
    const g = gate({ question: "finish defrostability-ratio?" });
    const status = defrostabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
