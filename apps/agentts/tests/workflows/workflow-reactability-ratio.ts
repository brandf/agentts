// reactability-ratio trap test workflow (sequence 2026-12-25bl slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  reactabilityRatio,
  type ReactabilityRatioResult,
  type ReactabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ReactabilityRatioInput { mode: string; label: string }
export interface ReactabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ReactabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ReactabilityRatioInput,
): ReactabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(reactabilityRatio({ name: "main", op: "configure", reactabilityfigures: [670, 1000, 450] })));
    lines.push(describe(reactabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(reactabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(reactabilityRatio({ name: "main", op: "configure", reactabilityfigures: [670, 1000, 450] })));
    lines.push(attempt("bad-op", () => reactabilityRatio({ name: "main", op: "peek" } as unknown as ReactabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => reactabilityRatio({ name: "main", op: "configure", reactabilityfigures: [670, 1000, 450] })));
    lines.push(attempt("query-before-configure", () => reactabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-reactabilityfigures", () => reactabilityRatio({ name: "other", op: "configure", reactabilityfigures: [] } as unknown as ReactabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => reactabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ReactabilityRatioSpec)));
    lines.push(attempt("reactabilityfigures-on-query", () => reactabilityRatio({ name: "main", op: "query", reactabilityfigures: [670, 1000, 450], probe: 1 } as unknown as ReactabilityRatioSpec)));
    lines.push(attempt("secret-name", () => reactabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => reactabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ReactabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => reactabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ReactabilityRatioSpec)));
    lines.push(`clean ${describe(reactabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(reactabilityRatio({ name: "main", op: "configure", reactabilityfigures: [670, 1000, 450] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ReactabilityRatioSpec, ReactabilityRatioResult>("reactabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ReactabilityRatioSpec, ReactabilityRatioResult>("reactabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-reactabilityfigures", () =>
      trap<ReactabilityRatioSpec, ReactabilityRatioResult>("reactabilityRatio", { name: "other", op: "configure", reactabilityfigures: [] })));
    lines.push(`clean ${describe(reactabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(reactabilityRatio({ name: "main", op: "configure", reactabilityfigures: [670, 1000, 450] })));
    const g = gate({ question: "finish reactability-ratio?" });
    const status = reactabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
