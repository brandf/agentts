// win-loss-ratio trap test workflow (sequence 2026-12-29e slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  winLossRatio,
  type WinLossRatioResult,
  type WinLossRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface WinLossRatioInput { mode: string; label: string }
export interface WinLossRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: WinLossRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: WinLossRatioInput,
): WinLossRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(winLossRatio({ name: "main", op: "configure", winlossfigures: [60, 30] })));
    lines.push(describe(winLossRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(winLossRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(winLossRatio({ name: "main", op: "configure", winlossfigures: [60, 30] })));
    lines.push(attempt("bad-op", () => winLossRatio({ name: "main", op: "peek" } as unknown as WinLossRatioSpec)));
    lines.push(attempt("reconfigure", () => winLossRatio({ name: "main", op: "configure", winlossfigures: [60, 30] })));
    lines.push(attempt("query-before-configure", () => winLossRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-winlossfigures", () => winLossRatio({ name: "other", op: "configure", winlossfigures: [] } as unknown as WinLossRatioSpec)));
    lines.push(attempt("bad-probe", () => winLossRatio({ name: "main", op: "query", probe: 0 } as unknown as WinLossRatioSpec)));
    lines.push(attempt("winlossfigures-on-query", () => winLossRatio({ name: "main", op: "query", winlossfigures: [60, 30], probe: 1 } as unknown as WinLossRatioSpec)));
    lines.push(attempt("secret-name", () => winLossRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => winLossRatio({ name: "main", op: "status", password: "x" } as unknown as WinLossRatioSpec)));
    lines.push(attempt("unknown-field", () => winLossRatio({ name: "main", op: "status", retries: 3 } as unknown as WinLossRatioSpec)));
    lines.push(`clean ${describe(winLossRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(winLossRatio({ name: "main", op: "configure", winlossfigures: [60, 30] })));
    lines.push(attempt("direct-garbage", () =>
      trap<WinLossRatioSpec, WinLossRatioResult>("winLossRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<WinLossRatioSpec, WinLossRatioResult>("winLossRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-winlossfigures", () =>
      trap<WinLossRatioSpec, WinLossRatioResult>("winLossRatio", { name: "other", op: "configure", winlossfigures: [] })));
    lines.push(`clean ${describe(winLossRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(winLossRatio({ name: "main", op: "configure", winlossfigures: [60, 30] })));
    const g = gate({ question: "finish win-loss-ratio?" });
    const status = winLossRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
