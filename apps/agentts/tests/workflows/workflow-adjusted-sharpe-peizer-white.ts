// adjusted-sharpe-peizer-white trap test workflow (sequence 2026-12-29b slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  adjustedSharpePeizerWhite,
  type AdjustedSharpePeizerWhiteResult,
  type AdjustedSharpePeizerWhiteSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface AdjustedSharpePeizerWhiteInput { mode: string; label: string }
export interface AdjustedSharpePeizerWhiteOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: AdjustedSharpePeizerWhiteResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: AdjustedSharpePeizerWhiteInput,
): AdjustedSharpePeizerWhiteOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(adjustedSharpePeizerWhite({ name: "main", op: "configure", adjustedsharpefigures: [1.2, 0.5, 4.5] })));
    lines.push(describe(adjustedSharpePeizerWhite({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(adjustedSharpePeizerWhite({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(adjustedSharpePeizerWhite({ name: "main", op: "configure", adjustedsharpefigures: [1.2, 0.5, 4.5] })));
    lines.push(attempt("bad-op", () => adjustedSharpePeizerWhite({ name: "main", op: "peek" } as unknown as AdjustedSharpePeizerWhiteSpec)));
    lines.push(attempt("reconfigure", () => adjustedSharpePeizerWhite({ name: "main", op: "configure", adjustedsharpefigures: [1.2, 0.5, 4.5] })));
    lines.push(attempt("query-before-configure", () => adjustedSharpePeizerWhite({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-adjustedsharpefigures", () => adjustedSharpePeizerWhite({ name: "other", op: "configure", adjustedsharpefigures: [] } as unknown as AdjustedSharpePeizerWhiteSpec)));
    lines.push(attempt("bad-probe", () => adjustedSharpePeizerWhite({ name: "main", op: "query", probe: 0 } as unknown as AdjustedSharpePeizerWhiteSpec)));
    lines.push(attempt("adjustedsharpefigures-on-query", () => adjustedSharpePeizerWhite({ name: "main", op: "query", adjustedsharpefigures: [1.2, 0.5, 4.5], probe: 1 } as unknown as AdjustedSharpePeizerWhiteSpec)));
    lines.push(attempt("secret-name", () => adjustedSharpePeizerWhite({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => adjustedSharpePeizerWhite({ name: "main", op: "status", password: "x" } as unknown as AdjustedSharpePeizerWhiteSpec)));
    lines.push(attempt("unknown-field", () => adjustedSharpePeizerWhite({ name: "main", op: "status", retries: 3 } as unknown as AdjustedSharpePeizerWhiteSpec)));
    lines.push(`clean ${describe(adjustedSharpePeizerWhite({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(adjustedSharpePeizerWhite({ name: "main", op: "configure", adjustedsharpefigures: [1.2, 0.5, 4.5] })));
    lines.push(attempt("direct-garbage", () =>
      trap<AdjustedSharpePeizerWhiteSpec, AdjustedSharpePeizerWhiteResult>("adjustedSharpePeizerWhite", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<AdjustedSharpePeizerWhiteSpec, AdjustedSharpePeizerWhiteResult>("adjustedSharpePeizerWhite", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-adjustedsharpefigures", () =>
      trap<AdjustedSharpePeizerWhiteSpec, AdjustedSharpePeizerWhiteResult>("adjustedSharpePeizerWhite", { name: "other", op: "configure", adjustedsharpefigures: [] })));
    lines.push(`clean ${describe(adjustedSharpePeizerWhite({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(adjustedSharpePeizerWhite({ name: "main", op: "configure", adjustedsharpefigures: [1.2, 0.5, 4.5] })));
    const g = gate({ question: "finish adjusted-sharpe-peizer-white?" });
    const status = adjustedSharpePeizerWhite({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
