// sortino-satchell-ratio trap test workflow (sequence 2026-12-29c slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  sortinoSatchellRatio,
  type SortinoSatchellRatioResult,
  type SortinoSatchellRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SortinoSatchellRatioInput { mode: string; label: string }
export interface SortinoSatchellRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SortinoSatchellRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SortinoSatchellRatioInput,
): SortinoSatchellRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(sortinoSatchellRatio({ name: "main", op: "configure", sortinosatchellfigures: [0.1, 0.05] })));
    lines.push(describe(sortinoSatchellRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(sortinoSatchellRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(sortinoSatchellRatio({ name: "main", op: "configure", sortinosatchellfigures: [0.1, 0.05] })));
    lines.push(attempt("bad-op", () => sortinoSatchellRatio({ name: "main", op: "peek" } as unknown as SortinoSatchellRatioSpec)));
    lines.push(attempt("reconfigure", () => sortinoSatchellRatio({ name: "main", op: "configure", sortinosatchellfigures: [0.1, 0.05] })));
    lines.push(attempt("query-before-configure", () => sortinoSatchellRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-sortinosatchellfigures", () => sortinoSatchellRatio({ name: "other", op: "configure", sortinosatchellfigures: [] } as unknown as SortinoSatchellRatioSpec)));
    lines.push(attempt("bad-probe", () => sortinoSatchellRatio({ name: "main", op: "query", probe: 0 } as unknown as SortinoSatchellRatioSpec)));
    lines.push(attempt("sortinosatchellfigures-on-query", () => sortinoSatchellRatio({ name: "main", op: "query", sortinosatchellfigures: [0.1, 0.05], probe: 1 } as unknown as SortinoSatchellRatioSpec)));
    lines.push(attempt("secret-name", () => sortinoSatchellRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => sortinoSatchellRatio({ name: "main", op: "status", password: "x" } as unknown as SortinoSatchellRatioSpec)));
    lines.push(attempt("unknown-field", () => sortinoSatchellRatio({ name: "main", op: "status", retries: 3 } as unknown as SortinoSatchellRatioSpec)));
    lines.push(`clean ${describe(sortinoSatchellRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(sortinoSatchellRatio({ name: "main", op: "configure", sortinosatchellfigures: [0.1, 0.05] })));
    lines.push(attempt("direct-garbage", () =>
      trap<SortinoSatchellRatioSpec, SortinoSatchellRatioResult>("sortinoSatchellRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SortinoSatchellRatioSpec, SortinoSatchellRatioResult>("sortinoSatchellRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-sortinosatchellfigures", () =>
      trap<SortinoSatchellRatioSpec, SortinoSatchellRatioResult>("sortinoSatchellRatio", { name: "other", op: "configure", sortinosatchellfigures: [] })));
    lines.push(`clean ${describe(sortinoSatchellRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(sortinoSatchellRatio({ name: "main", op: "configure", sortinosatchellfigures: [0.1, 0.05] })));
    const g = gate({ question: "finish sortino-satchell-ratio?" });
    const status = sortinoSatchellRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
