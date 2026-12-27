// clonability-ratio trap test workflow (sequence 2026-12-25br slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  clonabilityRatio,
  type ClonabilityRatioResult,
  type ClonabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ClonabilityRatioInput { mode: string; label: string }
export interface ClonabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ClonabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ClonabilityRatioInput,
): ClonabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(clonabilityRatio({ name: "main", op: "configure", clonabilityfigures: [770, 1000, 460] })));
    lines.push(describe(clonabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(clonabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(clonabilityRatio({ name: "main", op: "configure", clonabilityfigures: [770, 1000, 460] })));
    lines.push(attempt("bad-op", () => clonabilityRatio({ name: "main", op: "peek" } as unknown as ClonabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => clonabilityRatio({ name: "main", op: "configure", clonabilityfigures: [770, 1000, 460] })));
    lines.push(attempt("query-before-configure", () => clonabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-clonabilityfigures", () => clonabilityRatio({ name: "other", op: "configure", clonabilityfigures: [] } as unknown as ClonabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => clonabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ClonabilityRatioSpec)));
    lines.push(attempt("clonabilityfigures-on-query", () => clonabilityRatio({ name: "main", op: "query", clonabilityfigures: [770, 1000, 460], probe: 1 } as unknown as ClonabilityRatioSpec)));
    lines.push(attempt("secret-name", () => clonabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => clonabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ClonabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => clonabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ClonabilityRatioSpec)));
    lines.push(`clean ${describe(clonabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(clonabilityRatio({ name: "main", op: "configure", clonabilityfigures: [770, 1000, 460] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ClonabilityRatioSpec, ClonabilityRatioResult>("clonabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ClonabilityRatioSpec, ClonabilityRatioResult>("clonabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-clonabilityfigures", () =>
      trap<ClonabilityRatioSpec, ClonabilityRatioResult>("clonabilityRatio", { name: "other", op: "configure", clonabilityfigures: [] })));
    lines.push(`clean ${describe(clonabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(clonabilityRatio({ name: "main", op: "configure", clonabilityfigures: [770, 1000, 460] })));
    const g = gate({ question: "finish clonability-ratio?" });
    const status = clonabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
