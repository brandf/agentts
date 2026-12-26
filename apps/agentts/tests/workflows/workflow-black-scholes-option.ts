// black-scholes-option trap test workflow (sequence 2026-12-25aa slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  blackScholesOption,
  type BlackScholesOptionResult,
  type BlackScholesOptionSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BlackScholesOptionInput { mode: string; label: string }
export interface BlackScholesOptionOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BlackScholesOptionResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: BlackScholesOptionInput,
): BlackScholesOptionOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(blackScholesOption({ name: "main", op: "configure", option: [100, 100, 0.05, 0.2, 1] })));
    lines.push(describe(blackScholesOption({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(blackScholesOption({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(blackScholesOption({ name: "main", op: "configure", option: [100, 100, 0.05, 0.2, 1] })));
    lines.push(attempt("bad-op", () => blackScholesOption({ name: "main", op: "peek" } as unknown as BlackScholesOptionSpec)));
    lines.push(attempt("reconfigure", () => blackScholesOption({ name: "main", op: "configure", option: [100, 100, 0.05, 0.2, 1] })));
    lines.push(attempt("query-before-configure", () => blackScholesOption({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-option", () => blackScholesOption({ name: "other", op: "configure", option: [] } as unknown as BlackScholesOptionSpec)));
    lines.push(attempt("bad-probe", () => blackScholesOption({ name: "main", op: "query", probe: 0 } as unknown as BlackScholesOptionSpec)));
    lines.push(attempt("option-on-query", () => blackScholesOption({ name: "main", op: "query", option: [100, 100, 0.05, 0.2, 1], probe: 1 } as unknown as BlackScholesOptionSpec)));
    lines.push(attempt("secret-name", () => blackScholesOption({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => blackScholesOption({ name: "main", op: "status", password: "x" } as unknown as BlackScholesOptionSpec)));
    lines.push(attempt("unknown-field", () => blackScholesOption({ name: "main", op: "status", retries: 3 } as unknown as BlackScholesOptionSpec)));
    lines.push(`clean ${describe(blackScholesOption({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(blackScholesOption({ name: "main", op: "configure", option: [100, 100, 0.05, 0.2, 1] })));
    lines.push(attempt("direct-garbage", () =>
      trap<BlackScholesOptionSpec, BlackScholesOptionResult>("blackScholesOption", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BlackScholesOptionSpec, BlackScholesOptionResult>("blackScholesOption", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-option", () =>
      trap<BlackScholesOptionSpec, BlackScholesOptionResult>("blackScholesOption", { name: "other", op: "configure", option: [] })));
    lines.push(`clean ${describe(blackScholesOption({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(blackScholesOption({ name: "main", op: "configure", option: [100, 100, 0.05, 0.2, 1] })));
    const g = gate({ question: "finish black-scholes-option?" });
    const status = blackScholesOption({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
