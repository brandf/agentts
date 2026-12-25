// alatalo-evenness trap test workflow (PM 2026-12-25r slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  alataloEvenness,
  type AlataloEvennessResult,
  type AlataloEvennessSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface AlataloEvennessInput { mode: string; label: string }
export interface AlataloEvennessOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: AlataloEvennessResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: AlataloEvennessInput,
): AlataloEvennessOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(alataloEvenness({ name: "main", op: "configure", counts: [10, 20, 30, 40] })));
    lines.push(describe(alataloEvenness({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(alataloEvenness({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(alataloEvenness({ name: "main", op: "configure", counts: [10, 20, 30, 40] })));
    lines.push(attempt("bad-op", () => alataloEvenness({ name: "main", op: "peek" } as unknown as AlataloEvennessSpec)));
    lines.push(attempt("reconfigure", () => alataloEvenness({ name: "main", op: "configure", counts: [10, 20, 30, 40] })));
    lines.push(attempt("query-before-configure", () => alataloEvenness({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-counts", () => alataloEvenness({ name: "other", op: "configure", counts: [] } as unknown as AlataloEvennessSpec)));
    lines.push(attempt("bad-probe", () => alataloEvenness({ name: "main", op: "query", probe: 0 } as unknown as AlataloEvennessSpec)));
    lines.push(attempt("counts-on-query", () => alataloEvenness({ name: "main", op: "query", counts: [10, 20, 30, 40], probe: 1 } as unknown as AlataloEvennessSpec)));
    lines.push(attempt("secret-name", () => alataloEvenness({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => alataloEvenness({ name: "main", op: "status", password: "x" } as unknown as AlataloEvennessSpec)));
    lines.push(attempt("unknown-field", () => alataloEvenness({ name: "main", op: "status", retries: 3 } as unknown as AlataloEvennessSpec)));
    lines.push(`clean ${describe(alataloEvenness({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(alataloEvenness({ name: "main", op: "configure", counts: [10, 20, 30, 40] })));
    lines.push(attempt("direct-garbage", () =>
      trap<AlataloEvennessSpec, AlataloEvennessResult>("alataloEvenness", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<AlataloEvennessSpec, AlataloEvennessResult>("alataloEvenness", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-counts", () =>
      trap<AlataloEvennessSpec, AlataloEvennessResult>("alataloEvenness", { name: "other", op: "configure", counts: [] })));
    lines.push(`clean ${describe(alataloEvenness({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(alataloEvenness({ name: "main", op: "configure", counts: [10, 20, 30, 40] })));
    const g = gate({ question: "finish alatalo-evenness?" });
    const status = alataloEvenness({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
