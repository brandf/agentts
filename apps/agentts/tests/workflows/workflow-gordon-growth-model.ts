// gordon-growth-model trap test workflow (sequence 2026-12-25z slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  gordonGrowthModel,
  type GordonGrowthModelResult,
  type GordonGrowthModelSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface GordonGrowthModelInput { mode: string; label: string }
export interface GordonGrowthModelOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: GordonGrowthModelResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: GordonGrowthModelInput,
): GordonGrowthModelOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(gordonGrowthModel({ name: "main", op: "configure", dividend: [4, 0.12, 0.04] })));
    lines.push(describe(gordonGrowthModel({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(gordonGrowthModel({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(gordonGrowthModel({ name: "main", op: "configure", dividend: [4, 0.12, 0.04] })));
    lines.push(attempt("bad-op", () => gordonGrowthModel({ name: "main", op: "peek" } as unknown as GordonGrowthModelSpec)));
    lines.push(attempt("reconfigure", () => gordonGrowthModel({ name: "main", op: "configure", dividend: [4, 0.12, 0.04] })));
    lines.push(attempt("query-before-configure", () => gordonGrowthModel({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-dividend", () => gordonGrowthModel({ name: "other", op: "configure", dividend: [] } as unknown as GordonGrowthModelSpec)));
    lines.push(attempt("bad-probe", () => gordonGrowthModel({ name: "main", op: "query", probe: 0 } as unknown as GordonGrowthModelSpec)));
    lines.push(attempt("dividend-on-query", () => gordonGrowthModel({ name: "main", op: "query", dividend: [4, 0.12, 0.04], probe: 1 } as unknown as GordonGrowthModelSpec)));
    lines.push(attempt("secret-name", () => gordonGrowthModel({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => gordonGrowthModel({ name: "main", op: "status", password: "x" } as unknown as GordonGrowthModelSpec)));
    lines.push(attempt("unknown-field", () => gordonGrowthModel({ name: "main", op: "status", retries: 3 } as unknown as GordonGrowthModelSpec)));
    lines.push(`clean ${describe(gordonGrowthModel({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(gordonGrowthModel({ name: "main", op: "configure", dividend: [4, 0.12, 0.04] })));
    lines.push(attempt("direct-garbage", () =>
      trap<GordonGrowthModelSpec, GordonGrowthModelResult>("gordonGrowthModel", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<GordonGrowthModelSpec, GordonGrowthModelResult>("gordonGrowthModel", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-dividend", () =>
      trap<GordonGrowthModelSpec, GordonGrowthModelResult>("gordonGrowthModel", { name: "other", op: "configure", dividend: [] })));
    lines.push(`clean ${describe(gordonGrowthModel({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(gordonGrowthModel({ name: "main", op: "configure", dividend: [4, 0.12, 0.04] })));
    const g = gate({ question: "finish gordon-growth-model?" });
    const status = gordonGrowthModel({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
