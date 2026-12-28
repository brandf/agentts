// paraphrasability-ratio trap test workflow (sequence 2026-12-25ct slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  paraphrasabilityRatio,
  type ParaphrasabilityRatioResult,
  type ParaphrasabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ParaphrasabilityRatioInput { mode: string; label: string }
export interface ParaphrasabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ParaphrasabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ParaphrasabilityRatioInput,
): ParaphrasabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(paraphrasabilityRatio({ name: "main", op: "configure", paraphrasabilityfigures: [780, 1000, 450] })));
    lines.push(describe(paraphrasabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(paraphrasabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(paraphrasabilityRatio({ name: "main", op: "configure", paraphrasabilityfigures: [780, 1000, 450] })));
    lines.push(attempt("bad-op", () => paraphrasabilityRatio({ name: "main", op: "peek" } as unknown as ParaphrasabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => paraphrasabilityRatio({ name: "main", op: "configure", paraphrasabilityfigures: [780, 1000, 450] })));
    lines.push(attempt("query-before-configure", () => paraphrasabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-paraphrasabilityfigures", () => paraphrasabilityRatio({ name: "other", op: "configure", paraphrasabilityfigures: [] } as unknown as ParaphrasabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => paraphrasabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ParaphrasabilityRatioSpec)));
    lines.push(attempt("paraphrasabilityfigures-on-query", () => paraphrasabilityRatio({ name: "main", op: "query", paraphrasabilityfigures: [780, 1000, 450], probe: 1 } as unknown as ParaphrasabilityRatioSpec)));
    lines.push(attempt("secret-name", () => paraphrasabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => paraphrasabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ParaphrasabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => paraphrasabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ParaphrasabilityRatioSpec)));
    lines.push(`clean ${describe(paraphrasabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(paraphrasabilityRatio({ name: "main", op: "configure", paraphrasabilityfigures: [780, 1000, 450] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ParaphrasabilityRatioSpec, ParaphrasabilityRatioResult>("paraphrasabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ParaphrasabilityRatioSpec, ParaphrasabilityRatioResult>("paraphrasabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-paraphrasabilityfigures", () =>
      trap<ParaphrasabilityRatioSpec, ParaphrasabilityRatioResult>("paraphrasabilityRatio", { name: "other", op: "configure", paraphrasabilityfigures: [] })));
    lines.push(`clean ${describe(paraphrasabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(paraphrasabilityRatio({ name: "main", op: "configure", paraphrasabilityfigures: [780, 1000, 450] })));
    const g = gate({ question: "finish paraphrasability-ratio?" });
    const status = paraphrasabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
