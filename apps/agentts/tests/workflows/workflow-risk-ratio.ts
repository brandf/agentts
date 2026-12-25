// risk-ratio trap test workflow (PM 2026-12-25d slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  riskRatio,
  type RiskRatioResult,
  type RiskRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RiskRatioInput { mode: string; label: string }
export interface RiskRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RiskRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RiskRatioInput,
): RiskRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(riskRatio({ name: "main", op: "configure", exposedevents: 30, exposedtotal: 100, unexposedevents: 15, unexposedtotal: 100 })));
    lines.push(describe(riskRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(riskRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(riskRatio({ name: "main", op: "configure", exposedevents: 30, exposedtotal: 100, unexposedevents: 15, unexposedtotal: 100 })));
    lines.push(attempt("bad-op", () => riskRatio({ name: "main", op: "peek" } as unknown as RiskRatioSpec)));
    lines.push(attempt("reconfigure", () => riskRatio({ name: "main", op: "configure", exposedevents: 30, exposedtotal: 100, unexposedevents: 15, unexposedtotal: 100 })));
    lines.push(attempt("query-before-configure", () => riskRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-exposedevents", () => riskRatio({ name: "other", op: "configure", exposedevents: -1, exposedtotal: 100, unexposedevents: 15, unexposedtotal: 100 } as unknown as RiskRatioSpec)));
    lines.push(attempt("bad-exposedtotal", () => riskRatio({ name: "other", op: "configure", exposedevents: 30, exposedtotal: 0, unexposedevents: 15, unexposedtotal: 100 } as unknown as RiskRatioSpec)));
    lines.push(attempt("bad-unexposedevents", () => riskRatio({ name: "other", op: "configure", exposedevents: 30, exposedtotal: 100, unexposedevents: -1, unexposedtotal: 100 } as unknown as RiskRatioSpec)));
    lines.push(attempt("bad-unexposedtotal", () => riskRatio({ name: "other", op: "configure", exposedevents: 30, exposedtotal: 100, unexposedevents: 15, unexposedtotal: 0 } as unknown as RiskRatioSpec)));
    lines.push(attempt("bad-probe", () => riskRatio({ name: "main", op: "query", probe: 0 } as unknown as RiskRatioSpec)));
    lines.push(attempt("exposedevents-on-query", () => riskRatio({ name: "main", op: "query", exposedevents: 30, probe: 1 } as unknown as RiskRatioSpec)));
    lines.push(attempt("secret-name", () => riskRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => riskRatio({ name: "main", op: "status", password: "x" } as unknown as RiskRatioSpec)));
    lines.push(attempt("unknown-field", () => riskRatio({ name: "main", op: "status", retries: 3 } as unknown as RiskRatioSpec)));
    lines.push(`clean ${describe(riskRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(riskRatio({ name: "main", op: "configure", exposedevents: 30, exposedtotal: 100, unexposedevents: 15, unexposedtotal: 100 })));
    lines.push(attempt("direct-garbage", () =>
      trap<RiskRatioSpec, RiskRatioResult>("riskRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RiskRatioSpec, RiskRatioResult>("riskRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-unexposedtotal", () =>
      trap<RiskRatioSpec, RiskRatioResult>("riskRatio", { name: "other", op: "configure", exposedevents: 30, exposedtotal: 100, unexposedevents: 15, unexposedtotal: 0 })));
    lines.push(`clean ${describe(riskRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(riskRatio({ name: "main", op: "configure", exposedevents: 30, exposedtotal: 100, unexposedevents: 15, unexposedtotal: 100 })));
    const g = gate({ question: "finish risk-ratio?" });
    const status = riskRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
