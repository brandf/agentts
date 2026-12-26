// reserves-to-premium-ratio trap test workflow (sequence 2026-12-25ap slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  reservesToPremiumRatio,
  type ReservesToPremiumRatioResult,
  type ReservesToPremiumRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ReservesToPremiumRatioInput { mode: string; label: string }
export interface ReservesToPremiumRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ReservesToPremiumRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ReservesToPremiumRatioInput,
): ReservesToPremiumRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(reservesToPremiumRatio({ name: "main", op: "configure", reservespremiumfigures: [850, 1000, 600] })));
    lines.push(describe(reservesToPremiumRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(reservesToPremiumRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(reservesToPremiumRatio({ name: "main", op: "configure", reservespremiumfigures: [850, 1000, 600] })));
    lines.push(attempt("bad-op", () => reservesToPremiumRatio({ name: "main", op: "peek" } as unknown as ReservesToPremiumRatioSpec)));
    lines.push(attempt("reconfigure", () => reservesToPremiumRatio({ name: "main", op: "configure", reservespremiumfigures: [850, 1000, 600] })));
    lines.push(attempt("query-before-configure", () => reservesToPremiumRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-reservespremiumfigures", () => reservesToPremiumRatio({ name: "other", op: "configure", reservespremiumfigures: [] } as unknown as ReservesToPremiumRatioSpec)));
    lines.push(attempt("bad-probe", () => reservesToPremiumRatio({ name: "main", op: "query", probe: 0 } as unknown as ReservesToPremiumRatioSpec)));
    lines.push(attempt("reservespremiumfigures-on-query", () => reservesToPremiumRatio({ name: "main", op: "query", reservespremiumfigures: [850, 1000, 600], probe: 1 } as unknown as ReservesToPremiumRatioSpec)));
    lines.push(attempt("secret-name", () => reservesToPremiumRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => reservesToPremiumRatio({ name: "main", op: "status", password: "x" } as unknown as ReservesToPremiumRatioSpec)));
    lines.push(attempt("unknown-field", () => reservesToPremiumRatio({ name: "main", op: "status", retries: 3 } as unknown as ReservesToPremiumRatioSpec)));
    lines.push(`clean ${describe(reservesToPremiumRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(reservesToPremiumRatio({ name: "main", op: "configure", reservespremiumfigures: [850, 1000, 600] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ReservesToPremiumRatioSpec, ReservesToPremiumRatioResult>("reservesToPremiumRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ReservesToPremiumRatioSpec, ReservesToPremiumRatioResult>("reservesToPremiumRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-reservespremiumfigures", () =>
      trap<ReservesToPremiumRatioSpec, ReservesToPremiumRatioResult>("reservesToPremiumRatio", { name: "other", op: "configure", reservespremiumfigures: [] })));
    lines.push(`clean ${describe(reservesToPremiumRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(reservesToPremiumRatio({ name: "main", op: "configure", reservespremiumfigures: [850, 1000, 600] })));
    const g = gate({ question: "finish reserves-to-premium-ratio?" });
    const status = reservesToPremiumRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
