// expected-tail-loss trap test workflow (sequence 2026-12-29h slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  expectedTailLoss,
  type ExpectedTailLossResult,
  type ExpectedTailLossSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ExpectedTailLossInput { mode: string; label: string }
export interface ExpectedTailLossOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ExpectedTailLossResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ExpectedTailLossInput,
): ExpectedTailLossOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(expectedTailLoss({ name: "main", op: "configure", etlfigures: [0.36, 3] })));
    lines.push(describe(expectedTailLoss({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(expectedTailLoss({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(expectedTailLoss({ name: "main", op: "configure", etlfigures: [0.36, 3] })));
    lines.push(attempt("bad-op", () => expectedTailLoss({ name: "main", op: "peek" } as unknown as ExpectedTailLossSpec)));
    lines.push(attempt("reconfigure", () => expectedTailLoss({ name: "main", op: "configure", etlfigures: [0.36, 3] })));
    lines.push(attempt("query-before-configure", () => expectedTailLoss({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-etlfigures", () => expectedTailLoss({ name: "other", op: "configure", etlfigures: [] } as unknown as ExpectedTailLossSpec)));
    lines.push(attempt("bad-probe", () => expectedTailLoss({ name: "main", op: "query", probe: 0 } as unknown as ExpectedTailLossSpec)));
    lines.push(attempt("etlfigures-on-query", () => expectedTailLoss({ name: "main", op: "query", etlfigures: [0.36, 3], probe: 1 } as unknown as ExpectedTailLossSpec)));
    lines.push(attempt("secret-name", () => expectedTailLoss({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => expectedTailLoss({ name: "main", op: "status", password: "x" } as unknown as ExpectedTailLossSpec)));
    lines.push(attempt("unknown-field", () => expectedTailLoss({ name: "main", op: "status", retries: 3 } as unknown as ExpectedTailLossSpec)));
    lines.push(`clean ${describe(expectedTailLoss({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(expectedTailLoss({ name: "main", op: "configure", etlfigures: [0.36, 3] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ExpectedTailLossSpec, ExpectedTailLossResult>("expectedTailLoss", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ExpectedTailLossSpec, ExpectedTailLossResult>("expectedTailLoss", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-etlfigures", () =>
      trap<ExpectedTailLossSpec, ExpectedTailLossResult>("expectedTailLoss", { name: "other", op: "configure", etlfigures: [] })));
    lines.push(`clean ${describe(expectedTailLoss({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(expectedTailLoss({ name: "main", op: "configure", etlfigures: [0.36, 3] })));
    const g = gate({ question: "finish expected-tail-loss?" });
    const status = expectedTailLoss({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
