// validatability-ratio trap test workflow (sequence 2026-12-25cn slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  validatabilityRatio,
  type ValidatabilityRatioResult,
  type ValidatabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ValidatabilityRatioInput { mode: string; label: string }
export interface ValidatabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ValidatabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ValidatabilityRatioInput,
): ValidatabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(validatabilityRatio({ name: "main", op: "configure", validatabilityfigures: [920, 1000, 700] })));
    lines.push(describe(validatabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(validatabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(validatabilityRatio({ name: "main", op: "configure", validatabilityfigures: [920, 1000, 700] })));
    lines.push(attempt("bad-op", () => validatabilityRatio({ name: "main", op: "peek" } as unknown as ValidatabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => validatabilityRatio({ name: "main", op: "configure", validatabilityfigures: [920, 1000, 700] })));
    lines.push(attempt("query-before-configure", () => validatabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-validatabilityfigures", () => validatabilityRatio({ name: "other", op: "configure", validatabilityfigures: [] } as unknown as ValidatabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => validatabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ValidatabilityRatioSpec)));
    lines.push(attempt("validatabilityfigures-on-query", () => validatabilityRatio({ name: "main", op: "query", validatabilityfigures: [920, 1000, 700], probe: 1 } as unknown as ValidatabilityRatioSpec)));
    lines.push(attempt("secret-name", () => validatabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => validatabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ValidatabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => validatabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ValidatabilityRatioSpec)));
    lines.push(`clean ${describe(validatabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(validatabilityRatio({ name: "main", op: "configure", validatabilityfigures: [920, 1000, 700] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ValidatabilityRatioSpec, ValidatabilityRatioResult>("validatabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ValidatabilityRatioSpec, ValidatabilityRatioResult>("validatabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-validatabilityfigures", () =>
      trap<ValidatabilityRatioSpec, ValidatabilityRatioResult>("validatabilityRatio", { name: "other", op: "configure", validatabilityfigures: [] })));
    lines.push(`clean ${describe(validatabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(validatabilityRatio({ name: "main", op: "configure", validatabilityfigures: [920, 1000, 700] })));
    const g = gate({ question: "finish validatability-ratio?" });
    const status = validatabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
