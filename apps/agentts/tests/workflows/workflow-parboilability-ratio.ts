// parboilability-ratio trap test workflow (sequence 2026-12-25de slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  parboilabilityRatio,
  type ParboilabilityRatioResult,
  type ParboilabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ParboilabilityRatioInput { mode: string; label: string }
export interface ParboilabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ParboilabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ParboilabilityRatioInput,
): ParboilabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(parboilabilityRatio({ name: "main", op: "configure", parboilabilityfigures: [640, 1000, 280] })));
    lines.push(describe(parboilabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(parboilabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(parboilabilityRatio({ name: "main", op: "configure", parboilabilityfigures: [640, 1000, 280] })));
    lines.push(attempt("bad-op", () => parboilabilityRatio({ name: "main", op: "peek" } as unknown as ParboilabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => parboilabilityRatio({ name: "main", op: "configure", parboilabilityfigures: [640, 1000, 280] })));
    lines.push(attempt("query-before-configure", () => parboilabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-parboilabilityfigures", () => parboilabilityRatio({ name: "other", op: "configure", parboilabilityfigures: [] } as unknown as ParboilabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => parboilabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ParboilabilityRatioSpec)));
    lines.push(attempt("parboilabilityfigures-on-query", () => parboilabilityRatio({ name: "main", op: "query", parboilabilityfigures: [640, 1000, 280], probe: 1 } as unknown as ParboilabilityRatioSpec)));
    lines.push(attempt("secret-name", () => parboilabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => parboilabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ParboilabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => parboilabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ParboilabilityRatioSpec)));
    lines.push(`clean ${describe(parboilabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(parboilabilityRatio({ name: "main", op: "configure", parboilabilityfigures: [640, 1000, 280] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ParboilabilityRatioSpec, ParboilabilityRatioResult>("parboilabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ParboilabilityRatioSpec, ParboilabilityRatioResult>("parboilabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-parboilabilityfigures", () =>
      trap<ParboilabilityRatioSpec, ParboilabilityRatioResult>("parboilabilityRatio", { name: "other", op: "configure", parboilabilityfigures: [] })));
    lines.push(`clean ${describe(parboilabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(parboilabilityRatio({ name: "main", op: "configure", parboilabilityfigures: [640, 1000, 280] })));
    const g = gate({ question: "finish parboilability-ratio?" });
    const status = parboilabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
