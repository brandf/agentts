// welford trap test workflow (PM
// 2026-12-23s slice 2). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  welford,
  type WelfordResult,
  type WelfordSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface WelfordInput { mode: string; label: string }
export interface WelfordOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: WelfordResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:aggregate=${r.aggregate.join(";") || "-"}:summaries=${r.summaries.join(";") || "-"}`;
}

export default function run(
  input: WelfordInput,
): WelfordOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(welford({ name: "latency", op: "observe", value: 2 })));
    lines.push(describe(welford({ name: "latency", op: "observe", value: 4 })));
    lines.push(describe(welford({ name: "latency", op: "observe", value: 4 })));
    lines.push(describe(welford({ name: "latency", op: "observe", value: 4 })));
    lines.push(describe(welford({ name: "latency", op: "observe", value: 5 })));
    lines.push(describe(welford({ name: "latency", op: "observe", value: 5 })));
    lines.push(describe(welford({ name: "latency", op: "observe", value: 7 })));
    lines.push(describe(welford({ name: "latency", op: "observe", value: 9 })));
    lines.push(describe(welford({ name: "latency", op: "stats" })));
    lines.push(describe(welford({ name: "latency", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(welford({ name: "latency", op: "observe", value: 10 })));
    lines.push(attempt("bad-op", () => welford({ name: "latency", op: "peek" } as unknown as WelfordSpec)));
    lines.push(attempt("non-finite", () => welford({ name: "latency", op: "observe", value: "NaN" } as unknown as WelfordSpec)));
    lines.push(attempt("out-of-range", () => welford({ name: "latency", op: "observe", value: 2000000000 })));
    lines.push(attempt("stats-empty", () => welford({ name: "fresh", op: "stats" })));
    lines.push(attempt("value-on-stats", () => welford({ name: "latency", op: "stats", value: 1 })));
    lines.push(attempt("secret-name", () => welford({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => welford({ name: "latency", op: "status", password: "x" } as unknown as WelfordSpec)));
    lines.push(attempt("unknown-field", () => welford({ name: "latency", op: "status", retries: 3 } as unknown as WelfordSpec)));
    lines.push(describe(welford({ name: "latency", op: "observe", value: 20 })));
    lines.push(`clean ${describe(welford({ name: "latency", op: "stats" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(welford({ name: "latency", op: "observe", value: 3 })));
    lines.push(attempt("direct-garbage", () =>
      trap<WelfordSpec, WelfordResult>("welford", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<WelfordSpec, WelfordResult>("welford", { name: "latency", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-value-garbage", () =>
      trap<WelfordSpec, WelfordResult>("welford", { name: "latency", op: "observe", value: "fast" })));
    lines.push(`clean ${describe(welford({ name: "latency", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(welford({ name: "latency", op: "observe", value: 2 })));
    lines.push(describe(welford({ name: "latency", op: "observe", value: 4 })));
    const g = gate({ question: "finish welford?" });
    const status = welford({ name: "latency", op: "stats" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
