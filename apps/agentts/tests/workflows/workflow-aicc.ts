// aicc trap test workflow (PM 2026-12-25a slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  aicc,
  type AiccResult,
  type AiccSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface AiccInput { mode: string; label: string }
export interface AiccOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: AiccResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: AiccInput,
): AiccOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(aicc({ name: "main", op: "configure", loglikelihood: -40, observations: 20, parameters: 3 })));
    lines.push(describe(aicc({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(aicc({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(aicc({ name: "main", op: "configure", loglikelihood: -40, observations: 20, parameters: 3 })));
    lines.push(attempt("bad-op", () => aicc({ name: "main", op: "peek" } as unknown as AiccSpec)));
    lines.push(attempt("reconfigure", () => aicc({ name: "main", op: "configure", loglikelihood: -40, observations: 20, parameters: 3 })));
    lines.push(attempt("query-before-configure", () => aicc({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-loglikelihood", () => aicc({ name: "other", op: "configure", loglikelihood: "bad", observations: 20, parameters: 3 } as unknown as AiccSpec)));
    lines.push(attempt("bad-observations", () => aicc({ name: "other", op: "configure", loglikelihood: -40, observations: 2, parameters: 3 } as unknown as AiccSpec)));
    lines.push(attempt("bad-parameters", () => aicc({ name: "other", op: "configure", loglikelihood: -40, observations: 20, parameters: 0 } as unknown as AiccSpec)));
    lines.push(attempt("bad-probe", () => aicc({ name: "main", op: "query", probe: 0 } as unknown as AiccSpec)));
    lines.push(attempt("loglikelihood-on-query", () => aicc({ name: "main", op: "query", loglikelihood: -40, probe: 1 } as unknown as AiccSpec)));
    lines.push(attempt("secret-name", () => aicc({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => aicc({ name: "main", op: "status", password: "x" } as unknown as AiccSpec)));
    lines.push(attempt("unknown-field", () => aicc({ name: "main", op: "status", retries: 3 } as unknown as AiccSpec)));
    lines.push(`clean ${describe(aicc({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(aicc({ name: "main", op: "configure", loglikelihood: -40, observations: 20, parameters: 3 })));
    lines.push(attempt("direct-garbage", () =>
      trap<AiccSpec, AiccResult>("aicc", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<AiccSpec, AiccResult>("aicc", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-parameters", () =>
      trap<AiccSpec, AiccResult>("aicc", { name: "other", op: "configure", loglikelihood: -40, observations: 20, parameters: 0 })));
    lines.push(`clean ${describe(aicc({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(aicc({ name: "main", op: "configure", loglikelihood: -40, observations: 20, parameters: 3 })));
    const g = gate({ question: "finish aicc?" });
    const status = aicc({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
