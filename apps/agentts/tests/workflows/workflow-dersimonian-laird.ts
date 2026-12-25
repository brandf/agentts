// dersimonian-laird trap test workflow (PM 2026-12-25g slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  dersimonianLaird,
  type DersimonianLairdResult,
  type DersimonianLairdSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DersimonianLairdInput { mode: string; label: string }
export interface DersimonianLairdOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DersimonianLairdResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DersimonianLairdInput,
): DersimonianLairdOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(dersimonianLaird({ name: "main", op: "configure", effects: [0.1, 0.6, 1.1, 0.3], variances: [0.04, 0.09, 0.16, 0.01] })));
    lines.push(describe(dersimonianLaird({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(dersimonianLaird({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(dersimonianLaird({ name: "main", op: "configure", effects: [0.1, 0.6, 1.1, 0.3], variances: [0.04, 0.09, 0.16, 0.01] })));
    lines.push(attempt("bad-op", () => dersimonianLaird({ name: "main", op: "peek" } as unknown as DersimonianLairdSpec)));
    lines.push(attempt("reconfigure", () => dersimonianLaird({ name: "main", op: "configure", effects: [0.1, 0.6, 1.1, 0.3], variances: [0.04, 0.09, 0.16, 0.01] })));
    lines.push(attempt("query-before-configure", () => dersimonianLaird({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-effects", () => dersimonianLaird({ name: "other", op: "configure", effects: [0.1], variances: [0.04, 0.09, 0.16, 0.01] } as unknown as DersimonianLairdSpec)));
    lines.push(attempt("bad-variances", () => dersimonianLaird({ name: "other", op: "configure", effects: [0.1, 0.6, 1.1, 0.3], variances: [0.04] } as unknown as DersimonianLairdSpec)));
    lines.push(attempt("bad-probe", () => dersimonianLaird({ name: "main", op: "query", probe: 0 } as unknown as DersimonianLairdSpec)));
    lines.push(attempt("effects-on-query", () => dersimonianLaird({ name: "main", op: "query", effects: [0.1, 0.6, 1.1, 0.3], probe: 1 } as unknown as DersimonianLairdSpec)));
    lines.push(attempt("secret-name", () => dersimonianLaird({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => dersimonianLaird({ name: "main", op: "status", password: "x" } as unknown as DersimonianLairdSpec)));
    lines.push(attempt("unknown-field", () => dersimonianLaird({ name: "main", op: "status", retries: 3 } as unknown as DersimonianLairdSpec)));
    lines.push(`clean ${describe(dersimonianLaird({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(dersimonianLaird({ name: "main", op: "configure", effects: [0.1, 0.6, 1.1, 0.3], variances: [0.04, 0.09, 0.16, 0.01] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DersimonianLairdSpec, DersimonianLairdResult>("dersimonianLaird", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DersimonianLairdSpec, DersimonianLairdResult>("dersimonianLaird", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-variances", () =>
      trap<DersimonianLairdSpec, DersimonianLairdResult>("dersimonianLaird", { name: "other", op: "configure", effects: [0.1, 0.6, 1.1, 0.3], variances: [0.04] })));
    lines.push(`clean ${describe(dersimonianLaird({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(dersimonianLaird({ name: "main", op: "configure", effects: [0.1, 0.6, 1.1, 0.3], variances: [0.04, 0.09, 0.16, 0.01] })));
    const g = gate({ question: "finish dersimonian-laird?" });
    const status = dersimonianLaird({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
