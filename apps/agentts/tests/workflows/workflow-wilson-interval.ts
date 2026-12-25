// wilson-interval trap test workflow (PM 2026-12-25g slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  wilsonInterval,
  type WilsonIntervalResult,
  type WilsonIntervalSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface WilsonIntervalInput { mode: string; label: string }
export interface WilsonIntervalOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: WilsonIntervalResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: WilsonIntervalInput,
): WilsonIntervalOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(wilsonInterval({ name: "main", op: "configure", successes: 60, trials: 100, zvalue: 1.96 })));
    lines.push(describe(wilsonInterval({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(wilsonInterval({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(wilsonInterval({ name: "main", op: "configure", successes: 60, trials: 100, zvalue: 1.96 })));
    lines.push(attempt("bad-op", () => wilsonInterval({ name: "main", op: "peek" } as unknown as WilsonIntervalSpec)));
    lines.push(attempt("reconfigure", () => wilsonInterval({ name: "main", op: "configure", successes: 60, trials: 100, zvalue: 1.96 })));
    lines.push(attempt("query-before-configure", () => wilsonInterval({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-successes", () => wilsonInterval({ name: "other", op: "configure", successes: -1, trials: 100, zvalue: 1.96 } as unknown as WilsonIntervalSpec)));
    lines.push(attempt("bad-trials", () => wilsonInterval({ name: "other", op: "configure", successes: 60, trials: 0, zvalue: 1.96 } as unknown as WilsonIntervalSpec)));
    lines.push(attempt("bad-zvalue", () => wilsonInterval({ name: "other", op: "configure", successes: 60, trials: 100, zvalue: 0 } as unknown as WilsonIntervalSpec)));
    lines.push(attempt("bad-probe", () => wilsonInterval({ name: "main", op: "query", probe: 0 } as unknown as WilsonIntervalSpec)));
    lines.push(attempt("successes-on-query", () => wilsonInterval({ name: "main", op: "query", successes: 60, probe: 1 } as unknown as WilsonIntervalSpec)));
    lines.push(attempt("secret-name", () => wilsonInterval({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => wilsonInterval({ name: "main", op: "status", password: "x" } as unknown as WilsonIntervalSpec)));
    lines.push(attempt("unknown-field", () => wilsonInterval({ name: "main", op: "status", retries: 3 } as unknown as WilsonIntervalSpec)));
    lines.push(`clean ${describe(wilsonInterval({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(wilsonInterval({ name: "main", op: "configure", successes: 60, trials: 100, zvalue: 1.96 })));
    lines.push(attempt("direct-garbage", () =>
      trap<WilsonIntervalSpec, WilsonIntervalResult>("wilsonInterval", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<WilsonIntervalSpec, WilsonIntervalResult>("wilsonInterval", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-zvalue", () =>
      trap<WilsonIntervalSpec, WilsonIntervalResult>("wilsonInterval", { name: "other", op: "configure", successes: 60, trials: 100, zvalue: 0 })));
    lines.push(`clean ${describe(wilsonInterval({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(wilsonInterval({ name: "main", op: "configure", successes: 60, trials: 100, zvalue: 1.96 })));
    const g = gate({ question: "finish wilson-interval?" });
    const status = wilsonInterval({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
