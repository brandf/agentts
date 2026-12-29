// farinelli-tibiletti-ratio trap test workflow (sequence 2026-12-29b slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  farinelliTibilettiRatio,
  type FarinelliTibilettiRatioResult,
  type FarinelliTibilettiRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface FarinelliTibilettiRatioInput { mode: string; label: string }
export interface FarinelliTibilettiRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: FarinelliTibilettiRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: FarinelliTibilettiRatioInput,
): FarinelliTibilettiRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(farinelliTibilettiRatio({ name: "main", op: "configure", farinellifigures: [0.08, 0.0016] })));
    lines.push(describe(farinelliTibilettiRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(farinelliTibilettiRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(farinelliTibilettiRatio({ name: "main", op: "configure", farinellifigures: [0.08, 0.0016] })));
    lines.push(attempt("bad-op", () => farinelliTibilettiRatio({ name: "main", op: "peek" } as unknown as FarinelliTibilettiRatioSpec)));
    lines.push(attempt("reconfigure", () => farinelliTibilettiRatio({ name: "main", op: "configure", farinellifigures: [0.08, 0.0016] })));
    lines.push(attempt("query-before-configure", () => farinelliTibilettiRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-farinellifigures", () => farinelliTibilettiRatio({ name: "other", op: "configure", farinellifigures: [] } as unknown as FarinelliTibilettiRatioSpec)));
    lines.push(attempt("bad-probe", () => farinelliTibilettiRatio({ name: "main", op: "query", probe: 0 } as unknown as FarinelliTibilettiRatioSpec)));
    lines.push(attempt("farinellifigures-on-query", () => farinelliTibilettiRatio({ name: "main", op: "query", farinellifigures: [0.08, 0.0016], probe: 1 } as unknown as FarinelliTibilettiRatioSpec)));
    lines.push(attempt("secret-name", () => farinelliTibilettiRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => farinelliTibilettiRatio({ name: "main", op: "status", password: "x" } as unknown as FarinelliTibilettiRatioSpec)));
    lines.push(attempt("unknown-field", () => farinelliTibilettiRatio({ name: "main", op: "status", retries: 3 } as unknown as FarinelliTibilettiRatioSpec)));
    lines.push(`clean ${describe(farinelliTibilettiRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(farinelliTibilettiRatio({ name: "main", op: "configure", farinellifigures: [0.08, 0.0016] })));
    lines.push(attempt("direct-garbage", () =>
      trap<FarinelliTibilettiRatioSpec, FarinelliTibilettiRatioResult>("farinelliTibilettiRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<FarinelliTibilettiRatioSpec, FarinelliTibilettiRatioResult>("farinelliTibilettiRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-farinellifigures", () =>
      trap<FarinelliTibilettiRatioSpec, FarinelliTibilettiRatioResult>("farinelliTibilettiRatio", { name: "other", op: "configure", farinellifigures: [] })));
    lines.push(`clean ${describe(farinelliTibilettiRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(farinelliTibilettiRatio({ name: "main", op: "configure", farinellifigures: [0.08, 0.0016] })));
    const g = gate({ question: "finish farinelli-tibiletti-ratio?" });
    const status = farinelliTibilettiRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
