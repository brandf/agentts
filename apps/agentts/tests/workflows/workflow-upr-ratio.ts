// upr-ratio trap test workflow (sequence 2026-12-29d slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  uprRatio,
  type UprRatioResult,
  type UprRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface UprRatioInput { mode: string; label: string }
export interface UprRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: UprRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: UprRatioInput,
): UprRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(uprRatio({ name: "main", op: "configure", uprfigures: [0.16, 0.08] })));
    lines.push(describe(uprRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(uprRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(uprRatio({ name: "main", op: "configure", uprfigures: [0.16, 0.08] })));
    lines.push(attempt("bad-op", () => uprRatio({ name: "main", op: "peek" } as unknown as UprRatioSpec)));
    lines.push(attempt("reconfigure", () => uprRatio({ name: "main", op: "configure", uprfigures: [0.16, 0.08] })));
    lines.push(attempt("query-before-configure", () => uprRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-uprfigures", () => uprRatio({ name: "other", op: "configure", uprfigures: [] } as unknown as UprRatioSpec)));
    lines.push(attempt("bad-probe", () => uprRatio({ name: "main", op: "query", probe: 0 } as unknown as UprRatioSpec)));
    lines.push(attempt("uprfigures-on-query", () => uprRatio({ name: "main", op: "query", uprfigures: [0.16, 0.08], probe: 1 } as unknown as UprRatioSpec)));
    lines.push(attempt("secret-name", () => uprRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => uprRatio({ name: "main", op: "status", password: "x" } as unknown as UprRatioSpec)));
    lines.push(attempt("unknown-field", () => uprRatio({ name: "main", op: "status", retries: 3 } as unknown as UprRatioSpec)));
    lines.push(`clean ${describe(uprRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(uprRatio({ name: "main", op: "configure", uprfigures: [0.16, 0.08] })));
    lines.push(attempt("direct-garbage", () =>
      trap<UprRatioSpec, UprRatioResult>("uprRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<UprRatioSpec, UprRatioResult>("uprRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-uprfigures", () =>
      trap<UprRatioSpec, UprRatioResult>("uprRatio", { name: "other", op: "configure", uprfigures: [] })));
    lines.push(`clean ${describe(uprRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(uprRatio({ name: "main", op: "configure", uprfigures: [0.16, 0.08] })));
    const g = gate({ question: "finish upr-ratio?" });
    const status = uprRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
