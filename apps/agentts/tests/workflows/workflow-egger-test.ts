// egger-test trap test workflow (PM 2026-12-25g slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  eggerTest,
  type EggerTestResult,
  type EggerTestSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface EggerTestInput { mode: string; label: string }
export interface EggerTestOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: EggerTestResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: EggerTestInput,
): EggerTestOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(eggerTest({ name: "main", op: "configure", effects: [0.2, 0.5, 0.9, 1.4], standarderrors: [0.1, 0.2, 0.3, 0.5] })));
    lines.push(describe(eggerTest({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(eggerTest({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(eggerTest({ name: "main", op: "configure", effects: [0.2, 0.5, 0.9, 1.4], standarderrors: [0.1, 0.2, 0.3, 0.5] })));
    lines.push(attempt("bad-op", () => eggerTest({ name: "main", op: "peek" } as unknown as EggerTestSpec)));
    lines.push(attempt("reconfigure", () => eggerTest({ name: "main", op: "configure", effects: [0.2, 0.5, 0.9, 1.4], standarderrors: [0.1, 0.2, 0.3, 0.5] })));
    lines.push(attempt("query-before-configure", () => eggerTest({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-effects", () => eggerTest({ name: "other", op: "configure", effects: [0.2], standarderrors: [0.1, 0.2, 0.3, 0.5] } as unknown as EggerTestSpec)));
    lines.push(attempt("bad-standarderrors", () => eggerTest({ name: "other", op: "configure", effects: [0.2, 0.5, 0.9, 1.4], standarderrors: [0.1] } as unknown as EggerTestSpec)));
    lines.push(attempt("bad-probe", () => eggerTest({ name: "main", op: "query", probe: 0 } as unknown as EggerTestSpec)));
    lines.push(attempt("effects-on-query", () => eggerTest({ name: "main", op: "query", effects: [0.2, 0.5, 0.9, 1.4], probe: 1 } as unknown as EggerTestSpec)));
    lines.push(attempt("secret-name", () => eggerTest({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => eggerTest({ name: "main", op: "status", password: "x" } as unknown as EggerTestSpec)));
    lines.push(attempt("unknown-field", () => eggerTest({ name: "main", op: "status", retries: 3 } as unknown as EggerTestSpec)));
    lines.push(`clean ${describe(eggerTest({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(eggerTest({ name: "main", op: "configure", effects: [0.2, 0.5, 0.9, 1.4], standarderrors: [0.1, 0.2, 0.3, 0.5] })));
    lines.push(attempt("direct-garbage", () =>
      trap<EggerTestSpec, EggerTestResult>("eggerTest", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<EggerTestSpec, EggerTestResult>("eggerTest", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-standarderrors", () =>
      trap<EggerTestSpec, EggerTestResult>("eggerTest", { name: "other", op: "configure", effects: [0.2, 0.5, 0.9, 1.4], standarderrors: [0.1] })));
    lines.push(`clean ${describe(eggerTest({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(eggerTest({ name: "main", op: "configure", effects: [0.2, 0.5, 0.9, 1.4], standarderrors: [0.1, 0.2, 0.3, 0.5] })));
    const g = gate({ question: "finish egger-test?" });
    const status = eggerTest({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
