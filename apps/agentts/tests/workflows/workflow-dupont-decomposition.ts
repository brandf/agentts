// dupont-decomposition trap test workflow (sequence 2026-12-25ai slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  dupontDecomposition,
  type DupontDecompositionResult,
  type DupontDecompositionSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DupontDecompositionInput { mode: string; label: string }
export interface DupontDecompositionOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DupontDecompositionResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DupontDecompositionInput,
): DupontDecompositionOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(dupontDecomposition({ name: "main", op: "configure", dupontfigures: [0.15, 1.5, 2] })));
    lines.push(describe(dupontDecomposition({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(dupontDecomposition({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(dupontDecomposition({ name: "main", op: "configure", dupontfigures: [0.15, 1.5, 2] })));
    lines.push(attempt("bad-op", () => dupontDecomposition({ name: "main", op: "peek" } as unknown as DupontDecompositionSpec)));
    lines.push(attempt("reconfigure", () => dupontDecomposition({ name: "main", op: "configure", dupontfigures: [0.15, 1.5, 2] })));
    lines.push(attempt("query-before-configure", () => dupontDecomposition({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-dupontfigures", () => dupontDecomposition({ name: "other", op: "configure", dupontfigures: [] } as unknown as DupontDecompositionSpec)));
    lines.push(attempt("bad-probe", () => dupontDecomposition({ name: "main", op: "query", probe: 0 } as unknown as DupontDecompositionSpec)));
    lines.push(attempt("dupontfigures-on-query", () => dupontDecomposition({ name: "main", op: "query", dupontfigures: [0.15, 1.5, 2], probe: 1 } as unknown as DupontDecompositionSpec)));
    lines.push(attempt("secret-name", () => dupontDecomposition({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => dupontDecomposition({ name: "main", op: "status", password: "x" } as unknown as DupontDecompositionSpec)));
    lines.push(attempt("unknown-field", () => dupontDecomposition({ name: "main", op: "status", retries: 3 } as unknown as DupontDecompositionSpec)));
    lines.push(`clean ${describe(dupontDecomposition({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(dupontDecomposition({ name: "main", op: "configure", dupontfigures: [0.15, 1.5, 2] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DupontDecompositionSpec, DupontDecompositionResult>("dupontDecomposition", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DupontDecompositionSpec, DupontDecompositionResult>("dupontDecomposition", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-dupontfigures", () =>
      trap<DupontDecompositionSpec, DupontDecompositionResult>("dupontDecomposition", { name: "other", op: "configure", dupontfigures: [] })));
    lines.push(`clean ${describe(dupontDecomposition({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(dupontDecomposition({ name: "main", op: "configure", dupontfigures: [0.15, 1.5, 2] })));
    const g = gate({ question: "finish dupont-decomposition?" });
    const status = dupontDecomposition({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
