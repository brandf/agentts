// nelder-mead trap test workflow (PM
// 2026-12-24o slice 5). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  nelderMead,
  type NelderMeadResult,
  type NelderMeadSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface NelderMeadInput { mode: string; label: string }
export interface NelderMeadOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: NelderMeadResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: NelderMeadInput,
): NelderMeadOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(nelderMead({ name: "main", op: "configure", start: [-1, 1], step: 0.5, coefficients: [1, 2, 0.5, 0.5], iterations: 40 })));
    lines.push(describe(nelderMead({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(nelderMead({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(nelderMead({ name: "main", op: "configure", start: [-1, 1], step: 0.5, coefficients: [1, 2, 0.5, 0.5], iterations: 40 })));
    lines.push(attempt("bad-op", () => nelderMead({ name: "main", op: "peek" } as unknown as NelderMeadSpec)));
    lines.push(attempt("reconfigure", () => nelderMead({ name: "main", op: "configure", start: [-1, 1], step: 0.5, coefficients: [1, 2, 0.5, 0.5], iterations: 40 })));
    lines.push(attempt("query-before-configure", () => nelderMead({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-start", () => nelderMead({ name: "other", op: "configure", start: [1], step: 0.5, coefficients: [1, 2, 0.5, 0.5], iterations: 40 } as unknown as NelderMeadSpec)));
    lines.push(attempt("bad-step", () => nelderMead({ name: "other", op: "configure", start: [-1, 1], step: 0, coefficients: [1, 2, 0.5, 0.5], iterations: 40 } as unknown as NelderMeadSpec)));
    lines.push(attempt("bad-probe", () => nelderMead({ name: "main", op: "query", probe: 0 } as unknown as NelderMeadSpec)));
    lines.push(attempt("start-on-query", () => nelderMead({ name: "main", op: "query", start: [-1, 1], probe: 1 } as unknown as NelderMeadSpec)));
    lines.push(attempt("secret-name", () => nelderMead({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => nelderMead({ name: "main", op: "status", password: "x" } as unknown as NelderMeadSpec)));
    lines.push(attempt("unknown-field", () => nelderMead({ name: "main", op: "status", retries: 3 } as unknown as NelderMeadSpec)));
    lines.push(`clean ${describe(nelderMead({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(nelderMead({ name: "main", op: "configure", start: [-1, 1], step: 0.5, coefficients: [1, 2, 0.5, 0.5], iterations: 40 })));
    lines.push(attempt("direct-garbage", () =>
      trap<NelderMeadSpec, NelderMeadResult>("nelderMead", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<NelderMeadSpec, NelderMeadResult>("nelderMead", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-iterations", () =>
      trap<NelderMeadSpec, NelderMeadResult>("nelderMead", { name: "other", op: "configure", start: [-1, 1], step: 0.5, coefficients: [1, 2, 0.5, 0.5], iterations: 0 })));
    lines.push(`clean ${describe(nelderMead({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(nelderMead({ name: "main", op: "configure", start: [-1, 1], step: 0.5, coefficients: [1, 2, 0.5, 0.5], iterations: 40 })));
    const g = gate({ question: "finish nelder-mead?" });
    const status = nelderMead({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
