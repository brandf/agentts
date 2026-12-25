// spearman-brown trap test workflow (PM 2026-12-25e slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  spearmanBrown,
  type SpearmanBrownResult,
  type SpearmanBrownSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SpearmanBrownInput { mode: string; label: string }
export interface SpearmanBrownOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SpearmanBrownResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SpearmanBrownInput,
): SpearmanBrownOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(spearmanBrown({ name: "main", op: "configure", correlation: 0.8, lengthfactor: 2 })));
    lines.push(describe(spearmanBrown({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(spearmanBrown({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(spearmanBrown({ name: "main", op: "configure", correlation: 0.8, lengthfactor: 2 })));
    lines.push(attempt("bad-op", () => spearmanBrown({ name: "main", op: "peek" } as unknown as SpearmanBrownSpec)));
    lines.push(attempt("reconfigure", () => spearmanBrown({ name: "main", op: "configure", correlation: 0.8, lengthfactor: 2 })));
    lines.push(attempt("query-before-configure", () => spearmanBrown({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-correlation", () => spearmanBrown({ name: "other", op: "configure", correlation: 2, lengthfactor: 2 } as unknown as SpearmanBrownSpec)));
    lines.push(attempt("bad-lengthfactor", () => spearmanBrown({ name: "other", op: "configure", correlation: 0.8, lengthfactor: 0 } as unknown as SpearmanBrownSpec)));
    lines.push(attempt("bad-probe", () => spearmanBrown({ name: "main", op: "query", probe: 0 } as unknown as SpearmanBrownSpec)));
    lines.push(attempt("correlation-on-query", () => spearmanBrown({ name: "main", op: "query", correlation: 0.8, probe: 1 } as unknown as SpearmanBrownSpec)));
    lines.push(attempt("secret-name", () => spearmanBrown({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => spearmanBrown({ name: "main", op: "status", password: "x" } as unknown as SpearmanBrownSpec)));
    lines.push(attempt("unknown-field", () => spearmanBrown({ name: "main", op: "status", retries: 3 } as unknown as SpearmanBrownSpec)));
    lines.push(`clean ${describe(spearmanBrown({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(spearmanBrown({ name: "main", op: "configure", correlation: 0.8, lengthfactor: 2 })));
    lines.push(attempt("direct-garbage", () =>
      trap<SpearmanBrownSpec, SpearmanBrownResult>("spearmanBrown", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SpearmanBrownSpec, SpearmanBrownResult>("spearmanBrown", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-lengthfactor", () =>
      trap<SpearmanBrownSpec, SpearmanBrownResult>("spearmanBrown", { name: "other", op: "configure", correlation: 0.8, lengthfactor: 0 })));
    lines.push(`clean ${describe(spearmanBrown({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(spearmanBrown({ name: "main", op: "configure", correlation: 0.8, lengthfactor: 2 })));
    const g = gate({ question: "finish spearman-brown?" });
    const status = spearmanBrown({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
