// hochberg-stepup trap test workflow (PM 2026-12-25d slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  hochbergStepup,
  type HochbergStepupResult,
  type HochbergStepupSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface HochbergStepupInput { mode: string; label: string }
export interface HochbergStepupOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: HochbergStepupResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: HochbergStepupInput,
): HochbergStepupOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(hochbergStepup({ name: "main", op: "configure", pvalues: [0.01, 0.04, 0.03, 0.005], alpha: 0.05 })));
    lines.push(describe(hochbergStepup({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(hochbergStepup({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(hochbergStepup({ name: "main", op: "configure", pvalues: [0.01, 0.04, 0.03, 0.005], alpha: 0.05 })));
    lines.push(attempt("bad-op", () => hochbergStepup({ name: "main", op: "peek" } as unknown as HochbergStepupSpec)));
    lines.push(attempt("reconfigure", () => hochbergStepup({ name: "main", op: "configure", pvalues: [0.01, 0.04, 0.03, 0.005], alpha: 0.05 })));
    lines.push(attempt("query-before-configure", () => hochbergStepup({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-pvalues", () => hochbergStepup({ name: "other", op: "configure", pvalues: [0.01], alpha: 0.05 } as unknown as HochbergStepupSpec)));
    lines.push(attempt("bad-alpha", () => hochbergStepup({ name: "other", op: "configure", pvalues: [0.01, 0.04, 0.03, 0.005], alpha: 2 } as unknown as HochbergStepupSpec)));
    lines.push(attempt("bad-probe", () => hochbergStepup({ name: "main", op: "query", probe: 0 } as unknown as HochbergStepupSpec)));
    lines.push(attempt("pvalues-on-query", () => hochbergStepup({ name: "main", op: "query", pvalues: [0.01, 0.04, 0.03, 0.005], probe: 1 } as unknown as HochbergStepupSpec)));
    lines.push(attempt("secret-name", () => hochbergStepup({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => hochbergStepup({ name: "main", op: "status", password: "x" } as unknown as HochbergStepupSpec)));
    lines.push(attempt("unknown-field", () => hochbergStepup({ name: "main", op: "status", retries: 3 } as unknown as HochbergStepupSpec)));
    lines.push(`clean ${describe(hochbergStepup({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(hochbergStepup({ name: "main", op: "configure", pvalues: [0.01, 0.04, 0.03, 0.005], alpha: 0.05 })));
    lines.push(attempt("direct-garbage", () =>
      trap<HochbergStepupSpec, HochbergStepupResult>("hochbergStepup", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<HochbergStepupSpec, HochbergStepupResult>("hochbergStepup", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-alpha", () =>
      trap<HochbergStepupSpec, HochbergStepupResult>("hochbergStepup", { name: "other", op: "configure", pvalues: [0.01, 0.04, 0.03, 0.005], alpha: 2 })));
    lines.push(`clean ${describe(hochbergStepup({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(hochbergStepup({ name: "main", op: "configure", pvalues: [0.01, 0.04, 0.03, 0.005], alpha: 0.05 })));
    const g = gate({ question: "finish hochberg-stepup?" });
    const status = hochbergStepup({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
