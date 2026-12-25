// hartung-knapp trap test workflow (PM 2026-12-25h slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  hartungKnapp,
  type HartungKnappResult,
  type HartungKnappSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface HartungKnappInput { mode: string; label: string }
export interface HartungKnappOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: HartungKnappResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: HartungKnappInput,
): HartungKnappOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(hartungKnapp({ name: "main", op: "configure", effects: [0.1, 0.6, 1.1, 0.3], variances: [0.04, 0.09, 0.16, 0.01] })));
    lines.push(describe(hartungKnapp({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(hartungKnapp({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(hartungKnapp({ name: "main", op: "configure", effects: [0.1, 0.6, 1.1, 0.3], variances: [0.04, 0.09, 0.16, 0.01] })));
    lines.push(attempt("bad-op", () => hartungKnapp({ name: "main", op: "peek" } as unknown as HartungKnappSpec)));
    lines.push(attempt("reconfigure", () => hartungKnapp({ name: "main", op: "configure", effects: [0.1, 0.6, 1.1, 0.3], variances: [0.04, 0.09, 0.16, 0.01] })));
    lines.push(attempt("query-before-configure", () => hartungKnapp({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-effects", () => hartungKnapp({ name: "other", op: "configure", effects: [0.1], variances: [0.04, 0.09, 0.16, 0.01] } as unknown as HartungKnappSpec)));
    lines.push(attempt("bad-variances", () => hartungKnapp({ name: "other", op: "configure", effects: [0.1, 0.6, 1.1, 0.3], variances: [0.04] } as unknown as HartungKnappSpec)));
    lines.push(attempt("bad-probe", () => hartungKnapp({ name: "main", op: "query", probe: 0 } as unknown as HartungKnappSpec)));
    lines.push(attempt("effects-on-query", () => hartungKnapp({ name: "main", op: "query", effects: [0.1, 0.6, 1.1, 0.3], probe: 1 } as unknown as HartungKnappSpec)));
    lines.push(attempt("secret-name", () => hartungKnapp({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => hartungKnapp({ name: "main", op: "status", password: "x" } as unknown as HartungKnappSpec)));
    lines.push(attempt("unknown-field", () => hartungKnapp({ name: "main", op: "status", retries: 3 } as unknown as HartungKnappSpec)));
    lines.push(`clean ${describe(hartungKnapp({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(hartungKnapp({ name: "main", op: "configure", effects: [0.1, 0.6, 1.1, 0.3], variances: [0.04, 0.09, 0.16, 0.01] })));
    lines.push(attempt("direct-garbage", () =>
      trap<HartungKnappSpec, HartungKnappResult>("hartungKnapp", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<HartungKnappSpec, HartungKnappResult>("hartungKnapp", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-variances", () =>
      trap<HartungKnappSpec, HartungKnappResult>("hartungKnapp", { name: "other", op: "configure", effects: [0.1, 0.6, 1.1, 0.3], variances: [0.04] })));
    lines.push(`clean ${describe(hartungKnapp({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(hartungKnapp({ name: "main", op: "configure", effects: [0.1, 0.6, 1.1, 0.3], variances: [0.04, 0.09, 0.16, 0.01] })));
    const g = gate({ question: "finish hartung-knapp?" });
    const status = hartungKnapp({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
