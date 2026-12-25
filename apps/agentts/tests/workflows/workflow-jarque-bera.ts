// jarque-bera trap test workflow (PM 2026-12-24w slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  jarqueBera,
  type JarqueBeraResult,
  type JarqueBeraSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface JarqueBeraInput { mode: string; label: string }
export interface JarqueBeraOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: JarqueBeraResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: JarqueBeraInput,
): JarqueBeraOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(jarqueBera({ name: "main", op: "configure", values: [1, 2, 2, 3, 3, 3, 4, 4, 5, 9], alpha: 0.05 })));
    lines.push(describe(jarqueBera({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(jarqueBera({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(jarqueBera({ name: "main", op: "configure", values: [1, 2, 2, 3, 3, 3, 4, 4, 5, 9], alpha: 0.05 })));
    lines.push(attempt("bad-op", () => jarqueBera({ name: "main", op: "peek" } as unknown as JarqueBeraSpec)));
    lines.push(attempt("reconfigure", () => jarqueBera({ name: "main", op: "configure", values: [1, 2, 2, 3, 3, 3, 4, 4, 5, 9], alpha: 0.05 })));
    lines.push(attempt("query-before-configure", () => jarqueBera({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-values", () => jarqueBera({ name: "other", op: "configure", values: [1, 2, 2], alpha: 0.05 } as unknown as JarqueBeraSpec)));
    lines.push(attempt("bad-alpha", () => jarqueBera({ name: "other", op: "configure", values: [1, 2, 2, 3, 3, 3, 4, 4, 5, 9], alpha: 0 } as unknown as JarqueBeraSpec)));
    lines.push(attempt("bad-probe", () => jarqueBera({ name: "main", op: "query", probe: 0 } as unknown as JarqueBeraSpec)));
    lines.push(attempt("values-on-query", () => jarqueBera({ name: "main", op: "query", values: [1, 2, 2, 3, 3, 3, 4, 4, 5, 9], probe: 1 } as unknown as JarqueBeraSpec)));
    lines.push(attempt("secret-name", () => jarqueBera({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => jarqueBera({ name: "main", op: "status", password: "x" } as unknown as JarqueBeraSpec)));
    lines.push(attempt("unknown-field", () => jarqueBera({ name: "main", op: "status", retries: 3 } as unknown as JarqueBeraSpec)));
    lines.push(`clean ${describe(jarqueBera({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(jarqueBera({ name: "main", op: "configure", values: [1, 2, 2, 3, 3, 3, 4, 4, 5, 9], alpha: 0.05 })));
    lines.push(attempt("direct-garbage", () =>
      trap<JarqueBeraSpec, JarqueBeraResult>("jarqueBera", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<JarqueBeraSpec, JarqueBeraResult>("jarqueBera", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-alpha", () =>
      trap<JarqueBeraSpec, JarqueBeraResult>("jarqueBera", { name: "other", op: "configure", values: [1, 2, 2, 3, 3, 3, 4, 4, 5, 9], alpha: 0 })));
    lines.push(`clean ${describe(jarqueBera({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(jarqueBera({ name: "main", op: "configure", values: [1, 2, 2, 3, 3, 3, 4, 4, 5, 9], alpha: 0.05 })));
    const g = gate({ question: "finish jarque-bera?" });
    const status = jarqueBera({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
