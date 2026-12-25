// hosmer-lemeshow trap test workflow (PM 2026-12-25c slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  hosmerLemeshow,
  type HosmerLemeshowResult,
  type HosmerLemeshowSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface HosmerLemeshowInput { mode: string; label: string }
export interface HosmerLemeshowOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: HosmerLemeshowResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: HosmerLemeshowInput,
): HosmerLemeshowOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(hosmerLemeshow({ name: "main", op: "configure", sizes: [10, 10, 10, 10], observed: [1, 3, 6, 9], expected: [1.2, 3.5, 5.8, 8.5] })));
    lines.push(describe(hosmerLemeshow({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(hosmerLemeshow({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(hosmerLemeshow({ name: "main", op: "configure", sizes: [10, 10, 10, 10], observed: [1, 3, 6, 9], expected: [1.2, 3.5, 5.8, 8.5] })));
    lines.push(attempt("bad-op", () => hosmerLemeshow({ name: "main", op: "peek" } as unknown as HosmerLemeshowSpec)));
    lines.push(attempt("reconfigure", () => hosmerLemeshow({ name: "main", op: "configure", sizes: [10, 10, 10, 10], observed: [1, 3, 6, 9], expected: [1.2, 3.5, 5.8, 8.5] })));
    lines.push(attempt("query-before-configure", () => hosmerLemeshow({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-sizes", () => hosmerLemeshow({ name: "other", op: "configure", sizes: [10, 10], observed: [1, 3, 6, 9], expected: [1.2, 3.5, 5.8, 8.5] } as unknown as HosmerLemeshowSpec)));
    lines.push(attempt("bad-observed", () => hosmerLemeshow({ name: "other", op: "configure", sizes: [10, 10, 10, 10], observed: [1, 3], expected: [1.2, 3.5, 5.8, 8.5] } as unknown as HosmerLemeshowSpec)));
    lines.push(attempt("bad-expected", () => hosmerLemeshow({ name: "other", op: "configure", sizes: [10, 10, 10, 10], observed: [1, 3, 6, 9], expected: [1.2, 3.5] } as unknown as HosmerLemeshowSpec)));
    lines.push(attempt("bad-probe", () => hosmerLemeshow({ name: "main", op: "query", probe: 0 } as unknown as HosmerLemeshowSpec)));
    lines.push(attempt("sizes-on-query", () => hosmerLemeshow({ name: "main", op: "query", sizes: [10, 10, 10, 10], probe: 1 } as unknown as HosmerLemeshowSpec)));
    lines.push(attempt("secret-name", () => hosmerLemeshow({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => hosmerLemeshow({ name: "main", op: "status", password: "x" } as unknown as HosmerLemeshowSpec)));
    lines.push(attempt("unknown-field", () => hosmerLemeshow({ name: "main", op: "status", retries: 3 } as unknown as HosmerLemeshowSpec)));
    lines.push(`clean ${describe(hosmerLemeshow({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(hosmerLemeshow({ name: "main", op: "configure", sizes: [10, 10, 10, 10], observed: [1, 3, 6, 9], expected: [1.2, 3.5, 5.8, 8.5] })));
    lines.push(attempt("direct-garbage", () =>
      trap<HosmerLemeshowSpec, HosmerLemeshowResult>("hosmerLemeshow", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<HosmerLemeshowSpec, HosmerLemeshowResult>("hosmerLemeshow", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-expected", () =>
      trap<HosmerLemeshowSpec, HosmerLemeshowResult>("hosmerLemeshow", { name: "other", op: "configure", sizes: [10, 10, 10, 10], observed: [1, 3, 6, 9], expected: [1.2, 3.5] })));
    lines.push(`clean ${describe(hosmerLemeshow({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(hosmerLemeshow({ name: "main", op: "configure", sizes: [10, 10, 10, 10], observed: [1, 3, 6, 9], expected: [1.2, 3.5, 5.8, 8.5] })));
    const g = gate({ question: "finish hosmer-lemeshow?" });
    const status = hosmerLemeshow({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
