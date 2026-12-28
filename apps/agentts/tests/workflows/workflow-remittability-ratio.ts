// remittability-ratio trap test workflow (sequence 2026-12-25cl slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  remittabilityRatio,
  type RemittabilityRatioResult,
  type RemittabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RemittabilityRatioInput { mode: string; label: string }
export interface RemittabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RemittabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RemittabilityRatioInput,
): RemittabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(remittabilityRatio({ name: "main", op: "configure", remittabilityfigures: [680, 1000, 410] })));
    lines.push(describe(remittabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(remittabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(remittabilityRatio({ name: "main", op: "configure", remittabilityfigures: [680, 1000, 410] })));
    lines.push(attempt("bad-op", () => remittabilityRatio({ name: "main", op: "peek" } as unknown as RemittabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => remittabilityRatio({ name: "main", op: "configure", remittabilityfigures: [680, 1000, 410] })));
    lines.push(attempt("query-before-configure", () => remittabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-remittabilityfigures", () => remittabilityRatio({ name: "other", op: "configure", remittabilityfigures: [] } as unknown as RemittabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => remittabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as RemittabilityRatioSpec)));
    lines.push(attempt("remittabilityfigures-on-query", () => remittabilityRatio({ name: "main", op: "query", remittabilityfigures: [680, 1000, 410], probe: 1 } as unknown as RemittabilityRatioSpec)));
    lines.push(attempt("secret-name", () => remittabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => remittabilityRatio({ name: "main", op: "status", password: "x" } as unknown as RemittabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => remittabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as RemittabilityRatioSpec)));
    lines.push(`clean ${describe(remittabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(remittabilityRatio({ name: "main", op: "configure", remittabilityfigures: [680, 1000, 410] })));
    lines.push(attempt("direct-garbage", () =>
      trap<RemittabilityRatioSpec, RemittabilityRatioResult>("remittabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RemittabilityRatioSpec, RemittabilityRatioResult>("remittabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-remittabilityfigures", () =>
      trap<RemittabilityRatioSpec, RemittabilityRatioResult>("remittabilityRatio", { name: "other", op: "configure", remittabilityfigures: [] })));
    lines.push(`clean ${describe(remittabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(remittabilityRatio({ name: "main", op: "configure", remittabilityfigures: [680, 1000, 410] })));
    const g = gate({ question: "finish remittability-ratio?" });
    const status = remittabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
