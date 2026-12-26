// controllability-ratio trap test workflow (sequence 2026-12-25bd slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  controllabilityRatio,
  type ControllabilityRatioResult,
  type ControllabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ControllabilityRatioInput { mode: string; label: string }
export interface ControllabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ControllabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ControllabilityRatioInput,
): ControllabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(controllabilityRatio({ name: "main", op: "configure", controllabilityfigures: [810, 1000, 660] })));
    lines.push(describe(controllabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(controllabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(controllabilityRatio({ name: "main", op: "configure", controllabilityfigures: [810, 1000, 660] })));
    lines.push(attempt("bad-op", () => controllabilityRatio({ name: "main", op: "peek" } as unknown as ControllabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => controllabilityRatio({ name: "main", op: "configure", controllabilityfigures: [810, 1000, 660] })));
    lines.push(attempt("query-before-configure", () => controllabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-controllabilityfigures", () => controllabilityRatio({ name: "other", op: "configure", controllabilityfigures: [] } as unknown as ControllabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => controllabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ControllabilityRatioSpec)));
    lines.push(attempt("controllabilityfigures-on-query", () => controllabilityRatio({ name: "main", op: "query", controllabilityfigures: [810, 1000, 660], probe: 1 } as unknown as ControllabilityRatioSpec)));
    lines.push(attempt("secret-name", () => controllabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => controllabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ControllabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => controllabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ControllabilityRatioSpec)));
    lines.push(`clean ${describe(controllabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(controllabilityRatio({ name: "main", op: "configure", controllabilityfigures: [810, 1000, 660] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ControllabilityRatioSpec, ControllabilityRatioResult>("controllabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ControllabilityRatioSpec, ControllabilityRatioResult>("controllabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-controllabilityfigures", () =>
      trap<ControllabilityRatioSpec, ControllabilityRatioResult>("controllabilityRatio", { name: "other", op: "configure", controllabilityfigures: [] })));
    lines.push(`clean ${describe(controllabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(controllabilityRatio({ name: "main", op: "configure", controllabilityfigures: [810, 1000, 660] })));
    const g = gate({ question: "finish controllability-ratio?" });
    const status = controllabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
