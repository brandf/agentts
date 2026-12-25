// nash-equilibrium trap test workflow (PM
// 2026-12-24m slice 2). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  nashEquilibrium,
  type NashEquilibriumResult,
  type NashEquilibriumSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface NashEquilibriumInput { mode: string; label: string }
export interface NashEquilibriumOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: NashEquilibriumResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: NashEquilibriumInput,
): NashEquilibriumOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(nashEquilibrium({ name: "main", op: "configure", rowPayoffs: [[3, 0], [0, 2]], colPayoffs: [[2, 0], [0, 3]] })));
    lines.push(describe(nashEquilibrium({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(nashEquilibrium({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(nashEquilibrium({ name: "main", op: "configure", rowPayoffs: [[3, 0], [0, 2]], colPayoffs: [[2, 0], [0, 3]] })));
    lines.push(attempt("bad-op", () => nashEquilibrium({ name: "main", op: "peek" } as unknown as NashEquilibriumSpec)));
    lines.push(attempt("reconfigure", () => nashEquilibrium({ name: "main", op: "configure", rowPayoffs: [[3, 0], [0, 2]], colPayoffs: [[2, 0], [0, 3]] })));
    lines.push(attempt("query-before-configure", () => nashEquilibrium({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-rowPayoffs", () => nashEquilibrium({ name: "other", op: "configure", rowPayoffs: [[3, 0]], colPayoffs: [[2, 0], [0, 3]] } as unknown as NashEquilibriumSpec)));
    lines.push(attempt("bad-colPayoffs", () => nashEquilibrium({ name: "other", op: "configure", rowPayoffs: [[3, 0], [0, 2]], colPayoffs: [[2, 0], [0, "x"]] } as unknown as NashEquilibriumSpec)));
    lines.push(attempt("no-interior", () => nashEquilibrium({ name: "other", op: "configure", rowPayoffs: [[2, 1], [3, 0]], colPayoffs: [[2, 1], [3, 0]] } as unknown as NashEquilibriumSpec)));
    lines.push(attempt("bad-probe", () => nashEquilibrium({ name: "main", op: "query", probe: 0 } as unknown as NashEquilibriumSpec)));
    lines.push(attempt("rowPayoffs-on-query", () => nashEquilibrium({ name: "main", op: "query", rowPayoffs: [[3, 0], [0, 2]], probe: 1 } as unknown as NashEquilibriumSpec)));
    lines.push(attempt("secret-name", () => nashEquilibrium({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => nashEquilibrium({ name: "main", op: "status", password: "x" } as unknown as NashEquilibriumSpec)));
    lines.push(attempt("unknown-field", () => nashEquilibrium({ name: "main", op: "status", retries: 3 } as unknown as NashEquilibriumSpec)));
    lines.push(`clean ${describe(nashEquilibrium({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(nashEquilibrium({ name: "main", op: "configure", rowPayoffs: [[3, 0], [0, 2]], colPayoffs: [[2, 0], [0, 3]] })));
    lines.push(attempt("direct-garbage", () =>
      trap<NashEquilibriumSpec, NashEquilibriumResult>("nashEquilibrium", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<NashEquilibriumSpec, NashEquilibriumResult>("nashEquilibrium", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-colPayoffs", () =>
      trap<NashEquilibriumSpec, NashEquilibriumResult>("nashEquilibrium", { name: "other", op: "configure", rowPayoffs: [[3, 0], [0, 2]], colPayoffs: [[2, 0]] })));
    lines.push(`clean ${describe(nashEquilibrium({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(nashEquilibrium({ name: "main", op: "configure", rowPayoffs: [[3, 0], [0, 2]], colPayoffs: [[2, 0], [0, 3]] })));
    const g = gate({ question: "finish nash-equilibrium?" });
    const status = nashEquilibrium({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
