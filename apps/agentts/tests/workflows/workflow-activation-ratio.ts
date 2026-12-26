// activation-ratio trap test workflow (sequence 2026-12-25ay slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  activationRatio,
  type ActivationRatioResult,
  type ActivationRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ActivationRatioInput { mode: string; label: string }
export interface ActivationRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ActivationRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ActivationRatioInput,
): ActivationRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(activationRatio({ name: "main", op: "configure", activationfigures: [460, 1000, 380] })));
    lines.push(describe(activationRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(activationRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(activationRatio({ name: "main", op: "configure", activationfigures: [460, 1000, 380] })));
    lines.push(attempt("bad-op", () => activationRatio({ name: "main", op: "peek" } as unknown as ActivationRatioSpec)));
    lines.push(attempt("reconfigure", () => activationRatio({ name: "main", op: "configure", activationfigures: [460, 1000, 380] })));
    lines.push(attempt("query-before-configure", () => activationRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-activationfigures", () => activationRatio({ name: "other", op: "configure", activationfigures: [] } as unknown as ActivationRatioSpec)));
    lines.push(attempt("bad-probe", () => activationRatio({ name: "main", op: "query", probe: 0 } as unknown as ActivationRatioSpec)));
    lines.push(attempt("activationfigures-on-query", () => activationRatio({ name: "main", op: "query", activationfigures: [460, 1000, 380], probe: 1 } as unknown as ActivationRatioSpec)));
    lines.push(attempt("secret-name", () => activationRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => activationRatio({ name: "main", op: "status", password: "x" } as unknown as ActivationRatioSpec)));
    lines.push(attempt("unknown-field", () => activationRatio({ name: "main", op: "status", retries: 3 } as unknown as ActivationRatioSpec)));
    lines.push(`clean ${describe(activationRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(activationRatio({ name: "main", op: "configure", activationfigures: [460, 1000, 380] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ActivationRatioSpec, ActivationRatioResult>("activationRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ActivationRatioSpec, ActivationRatioResult>("activationRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-activationfigures", () =>
      trap<ActivationRatioSpec, ActivationRatioResult>("activationRatio", { name: "other", op: "configure", activationfigures: [] })));
    lines.push(`clean ${describe(activationRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(activationRatio({ name: "main", op: "configure", activationfigures: [460, 1000, 380] })));
    const g = gate({ question: "finish activation-ratio?" });
    const status = activationRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
