// michaelis-menten-kinetics trap test workflow (sequence 2026-12-25y slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  michaelisMentenKinetics,
  type MichaelisMentenKineticsResult,
  type MichaelisMentenKineticsSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface MichaelisMentenKineticsInput { mode: string; label: string }
export interface MichaelisMentenKineticsOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: MichaelisMentenKineticsResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: MichaelisMentenKineticsInput,
): MichaelisMentenKineticsOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(michaelisMentenKinetics({ name: "main", op: "configure", enzyme: [100, 10, 30] })));
    lines.push(describe(michaelisMentenKinetics({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(michaelisMentenKinetics({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(michaelisMentenKinetics({ name: "main", op: "configure", enzyme: [100, 10, 30] })));
    lines.push(attempt("bad-op", () => michaelisMentenKinetics({ name: "main", op: "peek" } as unknown as MichaelisMentenKineticsSpec)));
    lines.push(attempt("reconfigure", () => michaelisMentenKinetics({ name: "main", op: "configure", enzyme: [100, 10, 30] })));
    lines.push(attempt("query-before-configure", () => michaelisMentenKinetics({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-enzyme", () => michaelisMentenKinetics({ name: "other", op: "configure", enzyme: [] } as unknown as MichaelisMentenKineticsSpec)));
    lines.push(attempt("bad-probe", () => michaelisMentenKinetics({ name: "main", op: "query", probe: 0 } as unknown as MichaelisMentenKineticsSpec)));
    lines.push(attempt("enzyme-on-query", () => michaelisMentenKinetics({ name: "main", op: "query", enzyme: [100, 10, 30], probe: 1 } as unknown as MichaelisMentenKineticsSpec)));
    lines.push(attempt("secret-name", () => michaelisMentenKinetics({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => michaelisMentenKinetics({ name: "main", op: "status", password: "x" } as unknown as MichaelisMentenKineticsSpec)));
    lines.push(attempt("unknown-field", () => michaelisMentenKinetics({ name: "main", op: "status", retries: 3 } as unknown as MichaelisMentenKineticsSpec)));
    lines.push(`clean ${describe(michaelisMentenKinetics({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(michaelisMentenKinetics({ name: "main", op: "configure", enzyme: [100, 10, 30] })));
    lines.push(attempt("direct-garbage", () =>
      trap<MichaelisMentenKineticsSpec, MichaelisMentenKineticsResult>("michaelisMentenKinetics", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<MichaelisMentenKineticsSpec, MichaelisMentenKineticsResult>("michaelisMentenKinetics", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-enzyme", () =>
      trap<MichaelisMentenKineticsSpec, MichaelisMentenKineticsResult>("michaelisMentenKinetics", { name: "other", op: "configure", enzyme: [] })));
    lines.push(`clean ${describe(michaelisMentenKinetics({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(michaelisMentenKinetics({ name: "main", op: "configure", enzyme: [100, 10, 30] })));
    const g = gate({ question: "finish michaelis-menten-kinetics?" });
    const status = michaelisMentenKinetics({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
