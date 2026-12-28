// allocability-ratio trap test workflow (sequence 2026-12-25cl slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  allocabilityRatio,
  type AllocabilityRatioResult,
  type AllocabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface AllocabilityRatioInput { mode: string; label: string }
export interface AllocabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: AllocabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: AllocabilityRatioInput,
): AllocabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(allocabilityRatio({ name: "main", op: "configure", allocabilityfigures: [610, 1000, 350] })));
    lines.push(describe(allocabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(allocabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(allocabilityRatio({ name: "main", op: "configure", allocabilityfigures: [610, 1000, 350] })));
    lines.push(attempt("bad-op", () => allocabilityRatio({ name: "main", op: "peek" } as unknown as AllocabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => allocabilityRatio({ name: "main", op: "configure", allocabilityfigures: [610, 1000, 350] })));
    lines.push(attempt("query-before-configure", () => allocabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-allocabilityfigures", () => allocabilityRatio({ name: "other", op: "configure", allocabilityfigures: [] } as unknown as AllocabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => allocabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as AllocabilityRatioSpec)));
    lines.push(attempt("allocabilityfigures-on-query", () => allocabilityRatio({ name: "main", op: "query", allocabilityfigures: [610, 1000, 350], probe: 1 } as unknown as AllocabilityRatioSpec)));
    lines.push(attempt("secret-name", () => allocabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => allocabilityRatio({ name: "main", op: "status", password: "x" } as unknown as AllocabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => allocabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as AllocabilityRatioSpec)));
    lines.push(`clean ${describe(allocabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(allocabilityRatio({ name: "main", op: "configure", allocabilityfigures: [610, 1000, 350] })));
    lines.push(attempt("direct-garbage", () =>
      trap<AllocabilityRatioSpec, AllocabilityRatioResult>("allocabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<AllocabilityRatioSpec, AllocabilityRatioResult>("allocabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-allocabilityfigures", () =>
      trap<AllocabilityRatioSpec, AllocabilityRatioResult>("allocabilityRatio", { name: "other", op: "configure", allocabilityfigures: [] })));
    lines.push(`clean ${describe(allocabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(allocabilityRatio({ name: "main", op: "configure", allocabilityfigures: [610, 1000, 350] })));
    const g = gate({ question: "finish allocability-ratio?" });
    const status = allocabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
