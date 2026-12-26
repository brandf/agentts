// accessibility-ratio trap test workflow (sequence 2026-12-25bc slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  accessibilityRatio,
  type AccessibilityRatioResult,
  type AccessibilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface AccessibilityRatioInput { mode: string; label: string }
export interface AccessibilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: AccessibilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: AccessibilityRatioInput,
): AccessibilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(accessibilityRatio({ name: "main", op: "configure", accessibilityfigures: [790, 1000, 650] })));
    lines.push(describe(accessibilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(accessibilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(accessibilityRatio({ name: "main", op: "configure", accessibilityfigures: [790, 1000, 650] })));
    lines.push(attempt("bad-op", () => accessibilityRatio({ name: "main", op: "peek" } as unknown as AccessibilityRatioSpec)));
    lines.push(attempt("reconfigure", () => accessibilityRatio({ name: "main", op: "configure", accessibilityfigures: [790, 1000, 650] })));
    lines.push(attempt("query-before-configure", () => accessibilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-accessibilityfigures", () => accessibilityRatio({ name: "other", op: "configure", accessibilityfigures: [] } as unknown as AccessibilityRatioSpec)));
    lines.push(attempt("bad-probe", () => accessibilityRatio({ name: "main", op: "query", probe: 0 } as unknown as AccessibilityRatioSpec)));
    lines.push(attempt("accessibilityfigures-on-query", () => accessibilityRatio({ name: "main", op: "query", accessibilityfigures: [790, 1000, 650], probe: 1 } as unknown as AccessibilityRatioSpec)));
    lines.push(attempt("secret-name", () => accessibilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => accessibilityRatio({ name: "main", op: "status", password: "x" } as unknown as AccessibilityRatioSpec)));
    lines.push(attempt("unknown-field", () => accessibilityRatio({ name: "main", op: "status", retries: 3 } as unknown as AccessibilityRatioSpec)));
    lines.push(`clean ${describe(accessibilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(accessibilityRatio({ name: "main", op: "configure", accessibilityfigures: [790, 1000, 650] })));
    lines.push(attempt("direct-garbage", () =>
      trap<AccessibilityRatioSpec, AccessibilityRatioResult>("accessibilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<AccessibilityRatioSpec, AccessibilityRatioResult>("accessibilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-accessibilityfigures", () =>
      trap<AccessibilityRatioSpec, AccessibilityRatioResult>("accessibilityRatio", { name: "other", op: "configure", accessibilityfigures: [] })));
    lines.push(`clean ${describe(accessibilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(accessibilityRatio({ name: "main", op: "configure", accessibilityfigures: [790, 1000, 650] })));
    const g = gate({ question: "finish accessibility-ratio?" });
    const status = accessibilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
