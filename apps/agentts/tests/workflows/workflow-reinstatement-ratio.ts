// reinstatement-ratio trap test workflow (sequence 2026-12-25au slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  reinstatementRatio,
  type ReinstatementRatioResult,
  type ReinstatementRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ReinstatementRatioInput { mode: string; label: string }
export interface ReinstatementRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ReinstatementRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ReinstatementRatioInput,
): ReinstatementRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(reinstatementRatio({ name: "main", op: "configure", reinstatementfigures: [560, 1000, 430] })));
    lines.push(describe(reinstatementRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(reinstatementRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(reinstatementRatio({ name: "main", op: "configure", reinstatementfigures: [560, 1000, 430] })));
    lines.push(attempt("bad-op", () => reinstatementRatio({ name: "main", op: "peek" } as unknown as ReinstatementRatioSpec)));
    lines.push(attempt("reconfigure", () => reinstatementRatio({ name: "main", op: "configure", reinstatementfigures: [560, 1000, 430] })));
    lines.push(attempt("query-before-configure", () => reinstatementRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-reinstatementfigures", () => reinstatementRatio({ name: "other", op: "configure", reinstatementfigures: [] } as unknown as ReinstatementRatioSpec)));
    lines.push(attempt("bad-probe", () => reinstatementRatio({ name: "main", op: "query", probe: 0 } as unknown as ReinstatementRatioSpec)));
    lines.push(attempt("reinstatementfigures-on-query", () => reinstatementRatio({ name: "main", op: "query", reinstatementfigures: [560, 1000, 430], probe: 1 } as unknown as ReinstatementRatioSpec)));
    lines.push(attempt("secret-name", () => reinstatementRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => reinstatementRatio({ name: "main", op: "status", password: "x" } as unknown as ReinstatementRatioSpec)));
    lines.push(attempt("unknown-field", () => reinstatementRatio({ name: "main", op: "status", retries: 3 } as unknown as ReinstatementRatioSpec)));
    lines.push(`clean ${describe(reinstatementRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(reinstatementRatio({ name: "main", op: "configure", reinstatementfigures: [560, 1000, 430] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ReinstatementRatioSpec, ReinstatementRatioResult>("reinstatementRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ReinstatementRatioSpec, ReinstatementRatioResult>("reinstatementRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-reinstatementfigures", () =>
      trap<ReinstatementRatioSpec, ReinstatementRatioResult>("reinstatementRatio", { name: "other", op: "configure", reinstatementfigures: [] })));
    lines.push(`clean ${describe(reinstatementRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(reinstatementRatio({ name: "main", op: "configure", reinstatementfigures: [560, 1000, 430] })));
    const g = gate({ question: "finish reinstatement-ratio?" });
    const status = reinstatementRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
