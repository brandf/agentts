// holling-functional-response trap test workflow (sequence 2026-12-25x slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  hollingFunctionalResponse,
  type HollingFunctionalResponseResult,
  type HollingFunctionalResponseSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface HollingFunctionalResponseInput { mode: string; label: string }
export interface HollingFunctionalResponseOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: HollingFunctionalResponseResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: HollingFunctionalResponseInput,
): HollingFunctionalResponseOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(hollingFunctionalResponse({ name: "main", op: "configure", foraging: [0.5, 0.1, 20] })));
    lines.push(describe(hollingFunctionalResponse({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(hollingFunctionalResponse({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(hollingFunctionalResponse({ name: "main", op: "configure", foraging: [0.5, 0.1, 20] })));
    lines.push(attempt("bad-op", () => hollingFunctionalResponse({ name: "main", op: "peek" } as unknown as HollingFunctionalResponseSpec)));
    lines.push(attempt("reconfigure", () => hollingFunctionalResponse({ name: "main", op: "configure", foraging: [0.5, 0.1, 20] })));
    lines.push(attempt("query-before-configure", () => hollingFunctionalResponse({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-foraging", () => hollingFunctionalResponse({ name: "other", op: "configure", foraging: [] } as unknown as HollingFunctionalResponseSpec)));
    lines.push(attempt("bad-probe", () => hollingFunctionalResponse({ name: "main", op: "query", probe: 0 } as unknown as HollingFunctionalResponseSpec)));
    lines.push(attempt("foraging-on-query", () => hollingFunctionalResponse({ name: "main", op: "query", foraging: [0.5, 0.1, 20], probe: 1 } as unknown as HollingFunctionalResponseSpec)));
    lines.push(attempt("secret-name", () => hollingFunctionalResponse({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => hollingFunctionalResponse({ name: "main", op: "status", password: "x" } as unknown as HollingFunctionalResponseSpec)));
    lines.push(attempt("unknown-field", () => hollingFunctionalResponse({ name: "main", op: "status", retries: 3 } as unknown as HollingFunctionalResponseSpec)));
    lines.push(`clean ${describe(hollingFunctionalResponse({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(hollingFunctionalResponse({ name: "main", op: "configure", foraging: [0.5, 0.1, 20] })));
    lines.push(attempt("direct-garbage", () =>
      trap<HollingFunctionalResponseSpec, HollingFunctionalResponseResult>("hollingFunctionalResponse", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<HollingFunctionalResponseSpec, HollingFunctionalResponseResult>("hollingFunctionalResponse", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-foraging", () =>
      trap<HollingFunctionalResponseSpec, HollingFunctionalResponseResult>("hollingFunctionalResponse", { name: "other", op: "configure", foraging: [] })));
    lines.push(`clean ${describe(hollingFunctionalResponse({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(hollingFunctionalResponse({ name: "main", op: "configure", foraging: [0.5, 0.1, 20] })));
    const g = gate({ question: "finish holling-functional-response?" });
    const status = hollingFunctionalResponse({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
