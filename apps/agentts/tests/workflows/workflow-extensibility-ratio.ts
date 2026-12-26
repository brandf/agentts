// extensibility-ratio trap test workflow (sequence 2026-12-25ba slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  extensibilityRatio,
  type ExtensibilityRatioResult,
  type ExtensibilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ExtensibilityRatioInput { mode: string; label: string }
export interface ExtensibilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ExtensibilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ExtensibilityRatioInput,
): ExtensibilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(extensibilityRatio({ name: "main", op: "configure", extensibilityfigures: [790, 1000, 660] })));
    lines.push(describe(extensibilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(extensibilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(extensibilityRatio({ name: "main", op: "configure", extensibilityfigures: [790, 1000, 660] })));
    lines.push(attempt("bad-op", () => extensibilityRatio({ name: "main", op: "peek" } as unknown as ExtensibilityRatioSpec)));
    lines.push(attempt("reconfigure", () => extensibilityRatio({ name: "main", op: "configure", extensibilityfigures: [790, 1000, 660] })));
    lines.push(attempt("query-before-configure", () => extensibilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-extensibilityfigures", () => extensibilityRatio({ name: "other", op: "configure", extensibilityfigures: [] } as unknown as ExtensibilityRatioSpec)));
    lines.push(attempt("bad-probe", () => extensibilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ExtensibilityRatioSpec)));
    lines.push(attempt("extensibilityfigures-on-query", () => extensibilityRatio({ name: "main", op: "query", extensibilityfigures: [790, 1000, 660], probe: 1 } as unknown as ExtensibilityRatioSpec)));
    lines.push(attempt("secret-name", () => extensibilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => extensibilityRatio({ name: "main", op: "status", password: "x" } as unknown as ExtensibilityRatioSpec)));
    lines.push(attempt("unknown-field", () => extensibilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ExtensibilityRatioSpec)));
    lines.push(`clean ${describe(extensibilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(extensibilityRatio({ name: "main", op: "configure", extensibilityfigures: [790, 1000, 660] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ExtensibilityRatioSpec, ExtensibilityRatioResult>("extensibilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ExtensibilityRatioSpec, ExtensibilityRatioResult>("extensibilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-extensibilityfigures", () =>
      trap<ExtensibilityRatioSpec, ExtensibilityRatioResult>("extensibilityRatio", { name: "other", op: "configure", extensibilityfigures: [] })));
    lines.push(`clean ${describe(extensibilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(extensibilityRatio({ name: "main", op: "configure", extensibilityfigures: [790, 1000, 660] })));
    const g = gate({ question: "finish extensibility-ratio?" });
    const status = extensibilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
