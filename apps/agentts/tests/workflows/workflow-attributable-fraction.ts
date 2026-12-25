// attributable-fraction trap test workflow (PM 2026-12-25e slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  attributableFraction,
  type AttributableFractionResult,
  type AttributableFractionSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface AttributableFractionInput { mode: string; label: string }
export interface AttributableFractionOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: AttributableFractionResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: AttributableFractionInput,
): AttributableFractionOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(attributableFraction({ name: "main", op: "configure", exposedevents: 30, exposedtotal: 100, unexposedevents: 15, unexposedtotal: 100 })));
    lines.push(describe(attributableFraction({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(attributableFraction({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(attributableFraction({ name: "main", op: "configure", exposedevents: 30, exposedtotal: 100, unexposedevents: 15, unexposedtotal: 100 })));
    lines.push(attempt("bad-op", () => attributableFraction({ name: "main", op: "peek" } as unknown as AttributableFractionSpec)));
    lines.push(attempt("reconfigure", () => attributableFraction({ name: "main", op: "configure", exposedevents: 30, exposedtotal: 100, unexposedevents: 15, unexposedtotal: 100 })));
    lines.push(attempt("query-before-configure", () => attributableFraction({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-exposedevents", () => attributableFraction({ name: "other", op: "configure", exposedevents: -1, exposedtotal: 100, unexposedevents: 15, unexposedtotal: 100 } as unknown as AttributableFractionSpec)));
    lines.push(attempt("bad-exposedtotal", () => attributableFraction({ name: "other", op: "configure", exposedevents: 30, exposedtotal: 0, unexposedevents: 15, unexposedtotal: 100 } as unknown as AttributableFractionSpec)));
    lines.push(attempt("bad-unexposedevents", () => attributableFraction({ name: "other", op: "configure", exposedevents: 30, exposedtotal: 100, unexposedevents: -1, unexposedtotal: 100 } as unknown as AttributableFractionSpec)));
    lines.push(attempt("bad-unexposedtotal", () => attributableFraction({ name: "other", op: "configure", exposedevents: 30, exposedtotal: 100, unexposedevents: 15, unexposedtotal: 0 } as unknown as AttributableFractionSpec)));
    lines.push(attempt("bad-probe", () => attributableFraction({ name: "main", op: "query", probe: 0 } as unknown as AttributableFractionSpec)));
    lines.push(attempt("exposedevents-on-query", () => attributableFraction({ name: "main", op: "query", exposedevents: 30, probe: 1 } as unknown as AttributableFractionSpec)));
    lines.push(attempt("secret-name", () => attributableFraction({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => attributableFraction({ name: "main", op: "status", password: "x" } as unknown as AttributableFractionSpec)));
    lines.push(attempt("unknown-field", () => attributableFraction({ name: "main", op: "status", retries: 3 } as unknown as AttributableFractionSpec)));
    lines.push(`clean ${describe(attributableFraction({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(attributableFraction({ name: "main", op: "configure", exposedevents: 30, exposedtotal: 100, unexposedevents: 15, unexposedtotal: 100 })));
    lines.push(attempt("direct-garbage", () =>
      trap<AttributableFractionSpec, AttributableFractionResult>("attributableFraction", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<AttributableFractionSpec, AttributableFractionResult>("attributableFraction", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-unexposedtotal", () =>
      trap<AttributableFractionSpec, AttributableFractionResult>("attributableFraction", { name: "other", op: "configure", exposedevents: 30, exposedtotal: 100, unexposedevents: 15, unexposedtotal: 0 })));
    lines.push(`clean ${describe(attributableFraction({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(attributableFraction({ name: "main", op: "configure", exposedevents: 30, exposedtotal: 100, unexposedevents: 15, unexposedtotal: 100 })));
    const g = gate({ question: "finish attributable-fraction?" });
    const status = attributableFraction({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
