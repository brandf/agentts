// expectancy-ratio trap test workflow (sequence 2026-12-29e slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  expectancyRatio,
  type ExpectancyRatioResult,
  type ExpectancyRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ExpectancyRatioInput { mode: string; label: string }
export interface ExpectancyRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ExpectancyRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ExpectancyRatioInput,
): ExpectancyRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(expectancyRatio({ name: "main", op: "configure", expectancyfigures: [0.06, 0.03] })));
    lines.push(describe(expectancyRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(expectancyRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(expectancyRatio({ name: "main", op: "configure", expectancyfigures: [0.06, 0.03] })));
    lines.push(attempt("bad-op", () => expectancyRatio({ name: "main", op: "peek" } as unknown as ExpectancyRatioSpec)));
    lines.push(attempt("reconfigure", () => expectancyRatio({ name: "main", op: "configure", expectancyfigures: [0.06, 0.03] })));
    lines.push(attempt("query-before-configure", () => expectancyRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-expectancyfigures", () => expectancyRatio({ name: "other", op: "configure", expectancyfigures: [] } as unknown as ExpectancyRatioSpec)));
    lines.push(attempt("bad-probe", () => expectancyRatio({ name: "main", op: "query", probe: 0 } as unknown as ExpectancyRatioSpec)));
    lines.push(attempt("expectancyfigures-on-query", () => expectancyRatio({ name: "main", op: "query", expectancyfigures: [0.06, 0.03], probe: 1 } as unknown as ExpectancyRatioSpec)));
    lines.push(attempt("secret-name", () => expectancyRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => expectancyRatio({ name: "main", op: "status", password: "x" } as unknown as ExpectancyRatioSpec)));
    lines.push(attempt("unknown-field", () => expectancyRatio({ name: "main", op: "status", retries: 3 } as unknown as ExpectancyRatioSpec)));
    lines.push(`clean ${describe(expectancyRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(expectancyRatio({ name: "main", op: "configure", expectancyfigures: [0.06, 0.03] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ExpectancyRatioSpec, ExpectancyRatioResult>("expectancyRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ExpectancyRatioSpec, ExpectancyRatioResult>("expectancyRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-expectancyfigures", () =>
      trap<ExpectancyRatioSpec, ExpectancyRatioResult>("expectancyRatio", { name: "other", op: "configure", expectancyfigures: [] })));
    lines.push(`clean ${describe(expectancyRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(expectancyRatio({ name: "main", op: "configure", expectancyfigures: [0.06, 0.03] })));
    const g = gate({ question: "finish expectancy-ratio?" });
    const status = expectancyRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
