// searability-ratio trap test workflow (sequence 2026-12-25dd slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  searabilityRatio,
  type SearabilityRatioResult,
  type SearabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SearabilityRatioInput { mode: string; label: string }
export interface SearabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SearabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SearabilityRatioInput,
): SearabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(searabilityRatio({ name: "main", op: "configure", searabilityfigures: [840, 1000, 480] })));
    lines.push(describe(searabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(searabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(searabilityRatio({ name: "main", op: "configure", searabilityfigures: [840, 1000, 480] })));
    lines.push(attempt("bad-op", () => searabilityRatio({ name: "main", op: "peek" } as unknown as SearabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => searabilityRatio({ name: "main", op: "configure", searabilityfigures: [840, 1000, 480] })));
    lines.push(attempt("query-before-configure", () => searabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-searabilityfigures", () => searabilityRatio({ name: "other", op: "configure", searabilityfigures: [] } as unknown as SearabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => searabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as SearabilityRatioSpec)));
    lines.push(attempt("searabilityfigures-on-query", () => searabilityRatio({ name: "main", op: "query", searabilityfigures: [840, 1000, 480], probe: 1 } as unknown as SearabilityRatioSpec)));
    lines.push(attempt("secret-name", () => searabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => searabilityRatio({ name: "main", op: "status", password: "x" } as unknown as SearabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => searabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as SearabilityRatioSpec)));
    lines.push(`clean ${describe(searabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(searabilityRatio({ name: "main", op: "configure", searabilityfigures: [840, 1000, 480] })));
    lines.push(attempt("direct-garbage", () =>
      trap<SearabilityRatioSpec, SearabilityRatioResult>("searabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SearabilityRatioSpec, SearabilityRatioResult>("searabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-searabilityfigures", () =>
      trap<SearabilityRatioSpec, SearabilityRatioResult>("searabilityRatio", { name: "other", op: "configure", searabilityfigures: [] })));
    lines.push(`clean ${describe(searabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(searabilityRatio({ name: "main", op: "configure", searabilityfigures: [840, 1000, 480] })));
    const g = gate({ question: "finish searability-ratio?" });
    const status = searabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
