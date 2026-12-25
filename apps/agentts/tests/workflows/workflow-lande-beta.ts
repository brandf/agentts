// lande-beta trap test workflow (PM 2026-12-25s slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  landeBeta,
  type LandeBetaResult,
  type LandeBetaSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface LandeBetaInput { mode: string; label: string }
export interface LandeBetaOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: LandeBetaResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: LandeBetaInput,
): LandeBetaOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(landeBeta({ name: "main", op: "configure", groupA: [10, 20, 30, 0, 0], groupB: [40, 0, 0, 10, 20] })));
    lines.push(describe(landeBeta({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(landeBeta({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(landeBeta({ name: "main", op: "configure", groupA: [10, 20, 30, 0, 0], groupB: [40, 0, 0, 10, 20] })));
    lines.push(attempt("bad-op", () => landeBeta({ name: "main", op: "peek" } as unknown as LandeBetaSpec)));
    lines.push(attempt("reconfigure", () => landeBeta({ name: "main", op: "configure", groupA: [10, 20, 30, 0, 0], groupB: [40, 0, 0, 10, 20] })));
    lines.push(attempt("query-before-configure", () => landeBeta({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-groupA", () => landeBeta({ name: "other", op: "configure", groupA: [], groupB: [40, 0, 0, 10, 20] } as unknown as LandeBetaSpec)));
    lines.push(attempt("bad-groupB", () => landeBeta({ name: "other", op: "configure", groupA: [10, 20, 30, 0, 0], groupB: [] } as unknown as LandeBetaSpec)));
    lines.push(attempt("bad-probe", () => landeBeta({ name: "main", op: "query", probe: 0 } as unknown as LandeBetaSpec)));
    lines.push(attempt("groupA-on-query", () => landeBeta({ name: "main", op: "query", groupA: [10, 20, 30, 0, 0], probe: 1 } as unknown as LandeBetaSpec)));
    lines.push(attempt("secret-name", () => landeBeta({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => landeBeta({ name: "main", op: "status", password: "x" } as unknown as LandeBetaSpec)));
    lines.push(attempt("unknown-field", () => landeBeta({ name: "main", op: "status", retries: 3 } as unknown as LandeBetaSpec)));
    lines.push(`clean ${describe(landeBeta({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(landeBeta({ name: "main", op: "configure", groupA: [10, 20, 30, 0, 0], groupB: [40, 0, 0, 10, 20] })));
    lines.push(attempt("direct-garbage", () =>
      trap<LandeBetaSpec, LandeBetaResult>("landeBeta", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<LandeBetaSpec, LandeBetaResult>("landeBeta", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-groupB", () =>
      trap<LandeBetaSpec, LandeBetaResult>("landeBeta", { name: "other", op: "configure", groupA: [10, 20, 30, 0, 0], groupB: [] })));
    lines.push(`clean ${describe(landeBeta({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(landeBeta({ name: "main", op: "configure", groupA: [10, 20, 30, 0, 0], groupB: [40, 0, 0, 10, 20] })));
    const g = gate({ question: "finish lande-beta?" });
    const status = landeBeta({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
