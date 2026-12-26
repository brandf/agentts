// shareability-ratio trap test workflow (sequence 2026-12-25bj slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  shareabilityRatio,
  type ShareabilityRatioResult,
  type ShareabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ShareabilityRatioInput { mode: string; label: string }
export interface ShareabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ShareabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ShareabilityRatioInput,
): ShareabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(shareabilityRatio({ name: "main", op: "configure", shareabilityfigures: [680, 1000, 440] })));
    lines.push(describe(shareabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(shareabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(shareabilityRatio({ name: "main", op: "configure", shareabilityfigures: [680, 1000, 440] })));
    lines.push(attempt("bad-op", () => shareabilityRatio({ name: "main", op: "peek" } as unknown as ShareabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => shareabilityRatio({ name: "main", op: "configure", shareabilityfigures: [680, 1000, 440] })));
    lines.push(attempt("query-before-configure", () => shareabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-shareabilityfigures", () => shareabilityRatio({ name: "other", op: "configure", shareabilityfigures: [] } as unknown as ShareabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => shareabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ShareabilityRatioSpec)));
    lines.push(attempt("shareabilityfigures-on-query", () => shareabilityRatio({ name: "main", op: "query", shareabilityfigures: [680, 1000, 440], probe: 1 } as unknown as ShareabilityRatioSpec)));
    lines.push(attempt("secret-name", () => shareabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => shareabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ShareabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => shareabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ShareabilityRatioSpec)));
    lines.push(`clean ${describe(shareabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(shareabilityRatio({ name: "main", op: "configure", shareabilityfigures: [680, 1000, 440] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ShareabilityRatioSpec, ShareabilityRatioResult>("shareabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ShareabilityRatioSpec, ShareabilityRatioResult>("shareabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-shareabilityfigures", () =>
      trap<ShareabilityRatioSpec, ShareabilityRatioResult>("shareabilityRatio", { name: "other", op: "configure", shareabilityfigures: [] })));
    lines.push(`clean ${describe(shareabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(shareabilityRatio({ name: "main", op: "configure", shareabilityfigures: [680, 1000, 440] })));
    const g = gate({ question: "finish shareability-ratio?" });
    const status = shareabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
