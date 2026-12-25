// smith-wilson-evenness trap test workflow (PM 2026-12-25r slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  smithWilsonEvenness,
  type SmithWilsonEvennessResult,
  type SmithWilsonEvennessSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SmithWilsonEvennessInput { mode: string; label: string }
export interface SmithWilsonEvennessOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SmithWilsonEvennessResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SmithWilsonEvennessInput,
): SmithWilsonEvennessOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(smithWilsonEvenness({ name: "main", op: "configure", counts: [10, 20, 30, 40] })));
    lines.push(describe(smithWilsonEvenness({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(smithWilsonEvenness({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(smithWilsonEvenness({ name: "main", op: "configure", counts: [10, 20, 30, 40] })));
    lines.push(attempt("bad-op", () => smithWilsonEvenness({ name: "main", op: "peek" } as unknown as SmithWilsonEvennessSpec)));
    lines.push(attempt("reconfigure", () => smithWilsonEvenness({ name: "main", op: "configure", counts: [10, 20, 30, 40] })));
    lines.push(attempt("query-before-configure", () => smithWilsonEvenness({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-counts", () => smithWilsonEvenness({ name: "other", op: "configure", counts: [] } as unknown as SmithWilsonEvennessSpec)));
    lines.push(attempt("bad-probe", () => smithWilsonEvenness({ name: "main", op: "query", probe: 0 } as unknown as SmithWilsonEvennessSpec)));
    lines.push(attempt("counts-on-query", () => smithWilsonEvenness({ name: "main", op: "query", counts: [10, 20, 30, 40], probe: 1 } as unknown as SmithWilsonEvennessSpec)));
    lines.push(attempt("secret-name", () => smithWilsonEvenness({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => smithWilsonEvenness({ name: "main", op: "status", password: "x" } as unknown as SmithWilsonEvennessSpec)));
    lines.push(attempt("unknown-field", () => smithWilsonEvenness({ name: "main", op: "status", retries: 3 } as unknown as SmithWilsonEvennessSpec)));
    lines.push(`clean ${describe(smithWilsonEvenness({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(smithWilsonEvenness({ name: "main", op: "configure", counts: [10, 20, 30, 40] })));
    lines.push(attempt("direct-garbage", () =>
      trap<SmithWilsonEvennessSpec, SmithWilsonEvennessResult>("smithWilsonEvenness", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SmithWilsonEvennessSpec, SmithWilsonEvennessResult>("smithWilsonEvenness", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-counts", () =>
      trap<SmithWilsonEvennessSpec, SmithWilsonEvennessResult>("smithWilsonEvenness", { name: "other", op: "configure", counts: [] })));
    lines.push(`clean ${describe(smithWilsonEvenness({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(smithWilsonEvenness({ name: "main", op: "configure", counts: [10, 20, 30, 40] })));
    const g = gate({ question: "finish smith-wilson-evenness?" });
    const status = smithWilsonEvenness({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
