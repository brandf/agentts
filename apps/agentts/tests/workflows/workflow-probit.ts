// probit trap test workflow (PM 2026-12-24v slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  probit,
  type ProbitResult,
  type ProbitSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ProbitInput { mode: string; label: string }
export interface ProbitOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ProbitResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ProbitInput,
): ProbitOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(probit({ name: "main", op: "configure", inputs: [-2, -1, 0, 1, 2, 3], outcomes: [0, 0, 1, 0, 1, 1], iterations: 50 })));
    lines.push(describe(probit({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(probit({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(probit({ name: "main", op: "configure", inputs: [-2, -1, 0, 1, 2, 3], outcomes: [0, 0, 1, 0, 1, 1], iterations: 50 })));
    lines.push(attempt("bad-op", () => probit({ name: "main", op: "peek" } as unknown as ProbitSpec)));
    lines.push(attempt("reconfigure", () => probit({ name: "main", op: "configure", inputs: [-2, -1, 0, 1, 2, 3], outcomes: [0, 0, 1, 0, 1, 1], iterations: 50 })));
    lines.push(attempt("query-before-configure", () => probit({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-inputs", () => probit({ name: "other", op: "configure", inputs: [-2], outcomes: [0, 0, 1, 0, 1, 1], iterations: 50 } as unknown as ProbitSpec)));
    lines.push(attempt("bad-outcomes", () => probit({ name: "other", op: "configure", inputs: [-2, -1, 0, 1, 2, 3], outcomes: [0, 0, 2, 0, 1, 1], iterations: 50 } as unknown as ProbitSpec)));
    lines.push(attempt("bad-iterations", () => probit({ name: "other", op: "configure", inputs: [-2, -1, 0, 1, 2, 3], outcomes: [0, 0, 1, 0, 1, 1], iterations: 0 } as unknown as ProbitSpec)));
    lines.push(attempt("bad-probe", () => probit({ name: "main", op: "query", probe: 0 } as unknown as ProbitSpec)));
    lines.push(attempt("inputs-on-query", () => probit({ name: "main", op: "query", inputs: [-2, -1, 0, 1, 2, 3], probe: 1 } as unknown as ProbitSpec)));
    lines.push(attempt("secret-name", () => probit({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => probit({ name: "main", op: "status", password: "x" } as unknown as ProbitSpec)));
    lines.push(attempt("unknown-field", () => probit({ name: "main", op: "status", retries: 3 } as unknown as ProbitSpec)));
    lines.push(`clean ${describe(probit({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(probit({ name: "main", op: "configure", inputs: [-2, -1, 0, 1, 2, 3], outcomes: [0, 0, 1, 0, 1, 1], iterations: 50 })));
    lines.push(attempt("direct-garbage", () =>
      trap<ProbitSpec, ProbitResult>("probit", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ProbitSpec, ProbitResult>("probit", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-iterations", () =>
      trap<ProbitSpec, ProbitResult>("probit", { name: "other", op: "configure", inputs: [-2, -1, 0, 1, 2, 3], outcomes: [0, 0, 1, 0, 1, 1], iterations: 0 })));
    lines.push(`clean ${describe(probit({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(probit({ name: "main", op: "configure", inputs: [-2, -1, 0, 1, 2, 3], outcomes: [0, 0, 1, 0, 1, 1], iterations: 50 })));
    const g = gate({ question: "finish probit?" });
    const status = probit({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
