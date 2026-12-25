// fisher-exact trap test workflow (PM 2026-12-24t slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  fisherExact,
  type FisherExactResult,
  type FisherExactSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface FisherExactInput { mode: string; label: string }
export interface FisherExactOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: FisherExactResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: FisherExactInput,
): FisherExactOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(fisherExact({ name: "main", op: "configure", a: 8, b: 2, c: 1, d: 9 })));
    lines.push(describe(fisherExact({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(fisherExact({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(fisherExact({ name: "main", op: "configure", a: 8, b: 2, c: 1, d: 9 })));
    lines.push(attempt("bad-op", () => fisherExact({ name: "main", op: "peek" } as unknown as FisherExactSpec)));
    lines.push(attempt("reconfigure", () => fisherExact({ name: "main", op: "configure", a: 8, b: 2, c: 1, d: 9 })));
    lines.push(attempt("query-before-configure", () => fisherExact({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-a", () => fisherExact({ name: "other", op: "configure", a: 0, b: 2, c: 1, d: 9 } as unknown as FisherExactSpec)));
    lines.push(attempt("bad-b", () => fisherExact({ name: "other", op: "configure", a: 8, b: 0, c: 1, d: 9 } as unknown as FisherExactSpec)));
    lines.push(attempt("bad-c", () => fisherExact({ name: "other", op: "configure", a: 8, b: 2, c: 0, d: 9 } as unknown as FisherExactSpec)));
    lines.push(attempt("bad-d", () => fisherExact({ name: "other", op: "configure", a: 8, b: 2, c: 1, d: 0 } as unknown as FisherExactSpec)));
    lines.push(attempt("bad-probe", () => fisherExact({ name: "main", op: "query", probe: 0 } as unknown as FisherExactSpec)));
    lines.push(attempt("a-on-query", () => fisherExact({ name: "main", op: "query", a: 8, probe: 1 } as unknown as FisherExactSpec)));
    lines.push(attempt("secret-name", () => fisherExact({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => fisherExact({ name: "main", op: "status", password: "x" } as unknown as FisherExactSpec)));
    lines.push(attempt("unknown-field", () => fisherExact({ name: "main", op: "status", retries: 3 } as unknown as FisherExactSpec)));
    lines.push(`clean ${describe(fisherExact({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(fisherExact({ name: "main", op: "configure", a: 8, b: 2, c: 1, d: 9 })));
    lines.push(attempt("direct-garbage", () =>
      trap<FisherExactSpec, FisherExactResult>("fisherExact", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<FisherExactSpec, FisherExactResult>("fisherExact", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-d", () =>
      trap<FisherExactSpec, FisherExactResult>("fisherExact", { name: "other", op: "configure", a: 8, b: 2, c: 1, d: 0 })));
    lines.push(`clean ${describe(fisherExact({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(fisherExact({ name: "main", op: "configure", a: 8, b: 2, c: 1, d: 9 })));
    const g = gate({ question: "finish fisher-exact?" });
    const status = fisherExact({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
