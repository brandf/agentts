// cody-beta trap test workflow (PM 2026-12-25s slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  codyBeta,
  type CodyBetaResult,
  type CodyBetaSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CodyBetaInput { mode: string; label: string }
export interface CodyBetaOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CodyBetaResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CodyBetaInput,
): CodyBetaOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(codyBeta({ name: "main", op: "configure", groupA: [10, 20, 30, 0], groupB: [40, 30, 10, 10] })));
    lines.push(describe(codyBeta({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(codyBeta({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(codyBeta({ name: "main", op: "configure", groupA: [10, 20, 30, 0], groupB: [40, 30, 10, 10] })));
    lines.push(attempt("bad-op", () => codyBeta({ name: "main", op: "peek" } as unknown as CodyBetaSpec)));
    lines.push(attempt("reconfigure", () => codyBeta({ name: "main", op: "configure", groupA: [10, 20, 30, 0], groupB: [40, 30, 10, 10] })));
    lines.push(attempt("query-before-configure", () => codyBeta({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-groupA", () => codyBeta({ name: "other", op: "configure", groupA: [], groupB: [40, 30, 10, 10] } as unknown as CodyBetaSpec)));
    lines.push(attempt("bad-groupB", () => codyBeta({ name: "other", op: "configure", groupA: [10, 20, 30, 0], groupB: [] } as unknown as CodyBetaSpec)));
    lines.push(attempt("bad-probe", () => codyBeta({ name: "main", op: "query", probe: 0 } as unknown as CodyBetaSpec)));
    lines.push(attempt("groupA-on-query", () => codyBeta({ name: "main", op: "query", groupA: [10, 20, 30, 0], probe: 1 } as unknown as CodyBetaSpec)));
    lines.push(attempt("secret-name", () => codyBeta({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => codyBeta({ name: "main", op: "status", password: "x" } as unknown as CodyBetaSpec)));
    lines.push(attempt("unknown-field", () => codyBeta({ name: "main", op: "status", retries: 3 } as unknown as CodyBetaSpec)));
    lines.push(`clean ${describe(codyBeta({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(codyBeta({ name: "main", op: "configure", groupA: [10, 20, 30, 0], groupB: [40, 30, 10, 10] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CodyBetaSpec, CodyBetaResult>("codyBeta", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CodyBetaSpec, CodyBetaResult>("codyBeta", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-groupB", () =>
      trap<CodyBetaSpec, CodyBetaResult>("codyBeta", { name: "other", op: "configure", groupA: [10, 20, 30, 0], groupB: [] })));
    lines.push(`clean ${describe(codyBeta({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(codyBeta({ name: "main", op: "configure", groupA: [10, 20, 30, 0], groupB: [40, 30, 10, 10] })));
    const g = gate({ question: "finish cody-beta?" });
    const status = codyBeta({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
