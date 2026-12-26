// interoperability-ratio trap test workflow (sequence 2026-12-25az slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  interoperabilityRatio,
  type InteroperabilityRatioResult,
  type InteroperabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface InteroperabilityRatioInput { mode: string; label: string }
export interface InteroperabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: InteroperabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: InteroperabilityRatioInput,
): InteroperabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(interoperabilityRatio({ name: "main", op: "configure", interoperabilityfigures: [720, 1000, 610] })));
    lines.push(describe(interoperabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(interoperabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(interoperabilityRatio({ name: "main", op: "configure", interoperabilityfigures: [720, 1000, 610] })));
    lines.push(attempt("bad-op", () => interoperabilityRatio({ name: "main", op: "peek" } as unknown as InteroperabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => interoperabilityRatio({ name: "main", op: "configure", interoperabilityfigures: [720, 1000, 610] })));
    lines.push(attempt("query-before-configure", () => interoperabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-interoperabilityfigures", () => interoperabilityRatio({ name: "other", op: "configure", interoperabilityfigures: [] } as unknown as InteroperabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => interoperabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as InteroperabilityRatioSpec)));
    lines.push(attempt("interoperabilityfigures-on-query", () => interoperabilityRatio({ name: "main", op: "query", interoperabilityfigures: [720, 1000, 610], probe: 1 } as unknown as InteroperabilityRatioSpec)));
    lines.push(attempt("secret-name", () => interoperabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => interoperabilityRatio({ name: "main", op: "status", password: "x" } as unknown as InteroperabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => interoperabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as InteroperabilityRatioSpec)));
    lines.push(`clean ${describe(interoperabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(interoperabilityRatio({ name: "main", op: "configure", interoperabilityfigures: [720, 1000, 610] })));
    lines.push(attempt("direct-garbage", () =>
      trap<InteroperabilityRatioSpec, InteroperabilityRatioResult>("interoperabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<InteroperabilityRatioSpec, InteroperabilityRatioResult>("interoperabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-interoperabilityfigures", () =>
      trap<InteroperabilityRatioSpec, InteroperabilityRatioResult>("interoperabilityRatio", { name: "other", op: "configure", interoperabilityfigures: [] })));
    lines.push(`clean ${describe(interoperabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(interoperabilityRatio({ name: "main", op: "configure", interoperabilityfigures: [720, 1000, 610] })));
    const g = gate({ question: "finish interoperability-ratio?" });
    const status = interoperabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
