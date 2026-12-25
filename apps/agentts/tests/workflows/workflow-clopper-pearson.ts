// clopper-pearson trap test workflow (PM 2026-12-25h slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  clopperPearson,
  type ClopperPearsonResult,
  type ClopperPearsonSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ClopperPearsonInput { mode: string; label: string }
export interface ClopperPearsonOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ClopperPearsonResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ClopperPearsonInput,
): ClopperPearsonOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(clopperPearson({ name: "main", op: "configure", successes: 60, trials: 100, alpha: 0.05 })));
    lines.push(describe(clopperPearson({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(clopperPearson({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(clopperPearson({ name: "main", op: "configure", successes: 60, trials: 100, alpha: 0.05 })));
    lines.push(attempt("bad-op", () => clopperPearson({ name: "main", op: "peek" } as unknown as ClopperPearsonSpec)));
    lines.push(attempt("reconfigure", () => clopperPearson({ name: "main", op: "configure", successes: 60, trials: 100, alpha: 0.05 })));
    lines.push(attempt("query-before-configure", () => clopperPearson({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-successes", () => clopperPearson({ name: "other", op: "configure", successes: -1, trials: 100, alpha: 0.05 } as unknown as ClopperPearsonSpec)));
    lines.push(attempt("bad-trials", () => clopperPearson({ name: "other", op: "configure", successes: 60, trials: 0, alpha: 0.05 } as unknown as ClopperPearsonSpec)));
    lines.push(attempt("bad-alpha", () => clopperPearson({ name: "other", op: "configure", successes: 60, trials: 100, alpha: 2 } as unknown as ClopperPearsonSpec)));
    lines.push(attempt("bad-probe", () => clopperPearson({ name: "main", op: "query", probe: 0 } as unknown as ClopperPearsonSpec)));
    lines.push(attempt("successes-on-query", () => clopperPearson({ name: "main", op: "query", successes: 60, probe: 1 } as unknown as ClopperPearsonSpec)));
    lines.push(attempt("secret-name", () => clopperPearson({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => clopperPearson({ name: "main", op: "status", password: "x" } as unknown as ClopperPearsonSpec)));
    lines.push(attempt("unknown-field", () => clopperPearson({ name: "main", op: "status", retries: 3 } as unknown as ClopperPearsonSpec)));
    lines.push(`clean ${describe(clopperPearson({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(clopperPearson({ name: "main", op: "configure", successes: 60, trials: 100, alpha: 0.05 })));
    lines.push(attempt("direct-garbage", () =>
      trap<ClopperPearsonSpec, ClopperPearsonResult>("clopperPearson", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ClopperPearsonSpec, ClopperPearsonResult>("clopperPearson", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-alpha", () =>
      trap<ClopperPearsonSpec, ClopperPearsonResult>("clopperPearson", { name: "other", op: "configure", successes: 60, trials: 100, alpha: 2 })));
    lines.push(`clean ${describe(clopperPearson({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(clopperPearson({ name: "main", op: "configure", successes: 60, trials: 100, alpha: 0.05 })));
    const g = gate({ question: "finish clopper-pearson?" });
    const status = clopperPearson({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
