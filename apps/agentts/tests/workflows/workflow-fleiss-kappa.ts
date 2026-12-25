// fleiss-kappa trap test workflow (PM 2026-12-25a slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  fleissKappa,
  type FleissKappaResult,
  type FleissKappaSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface FleissKappaInput { mode: string; label: string }
export interface FleissKappaOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: FleissKappaResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: FleissKappaInput,
): FleissKappaOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(fleissKappa({ name: "main", op: "configure", ratings: [[3, 0], [2, 1], [1, 2], [0, 3]] })));
    lines.push(describe(fleissKappa({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(fleissKappa({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(fleissKappa({ name: "main", op: "configure", ratings: [[3, 0], [2, 1], [1, 2], [0, 3]] })));
    lines.push(attempt("bad-op", () => fleissKappa({ name: "main", op: "peek" } as unknown as FleissKappaSpec)));
    lines.push(attempt("reconfigure", () => fleissKappa({ name: "main", op: "configure", ratings: [[3, 0], [2, 1], [1, 2], [0, 3]] })));
    lines.push(attempt("query-before-configure", () => fleissKappa({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-ratings", () => fleissKappa({ name: "other", op: "configure", ratings: [[1, 2]] } as unknown as FleissKappaSpec)));
    lines.push(attempt("bad-probe", () => fleissKappa({ name: "main", op: "query", probe: 0 } as unknown as FleissKappaSpec)));
    lines.push(attempt("ratings-on-query", () => fleissKappa({ name: "main", op: "query", ratings: [[3, 0], [2, 1], [1, 2], [0, 3]], probe: 1 } as unknown as FleissKappaSpec)));
    lines.push(attempt("secret-name", () => fleissKappa({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => fleissKappa({ name: "main", op: "status", password: "x" } as unknown as FleissKappaSpec)));
    lines.push(attempt("unknown-field", () => fleissKappa({ name: "main", op: "status", retries: 3 } as unknown as FleissKappaSpec)));
    lines.push(`clean ${describe(fleissKappa({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(fleissKappa({ name: "main", op: "configure", ratings: [[3, 0], [2, 1], [1, 2], [0, 3]] })));
    lines.push(attempt("direct-garbage", () =>
      trap<FleissKappaSpec, FleissKappaResult>("fleissKappa", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<FleissKappaSpec, FleissKappaResult>("fleissKappa", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-ratings", () =>
      trap<FleissKappaSpec, FleissKappaResult>("fleissKappa", { name: "other", op: "configure", ratings: [[1, 2]] })));
    lines.push(`clean ${describe(fleissKappa({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(fleissKappa({ name: "main", op: "configure", ratings: [[3, 0], [2, 1], [1, 2], [0, 3]] })));
    const g = gate({ question: "finish fleiss-kappa?" });
    const status = fleissKappa({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
