// reserve-development-ratio trap test workflow (sequence 2026-12-25at slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  reserveDevelopmentRatio,
  type ReserveDevelopmentRatioResult,
  type ReserveDevelopmentRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ReserveDevelopmentRatioInput { mode: string; label: string }
export interface ReserveDevelopmentRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ReserveDevelopmentRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ReserveDevelopmentRatioInput,
): ReserveDevelopmentRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(reserveDevelopmentRatio({ name: "main", op: "configure", reservedevelopmentfigures: [90, 1000, 60] })));
    lines.push(describe(reserveDevelopmentRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(reserveDevelopmentRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(reserveDevelopmentRatio({ name: "main", op: "configure", reservedevelopmentfigures: [90, 1000, 60] })));
    lines.push(attempt("bad-op", () => reserveDevelopmentRatio({ name: "main", op: "peek" } as unknown as ReserveDevelopmentRatioSpec)));
    lines.push(attempt("reconfigure", () => reserveDevelopmentRatio({ name: "main", op: "configure", reservedevelopmentfigures: [90, 1000, 60] })));
    lines.push(attempt("query-before-configure", () => reserveDevelopmentRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-reservedevelopmentfigures", () => reserveDevelopmentRatio({ name: "other", op: "configure", reservedevelopmentfigures: [] } as unknown as ReserveDevelopmentRatioSpec)));
    lines.push(attempt("bad-probe", () => reserveDevelopmentRatio({ name: "main", op: "query", probe: 0 } as unknown as ReserveDevelopmentRatioSpec)));
    lines.push(attempt("reservedevelopmentfigures-on-query", () => reserveDevelopmentRatio({ name: "main", op: "query", reservedevelopmentfigures: [90, 1000, 60], probe: 1 } as unknown as ReserveDevelopmentRatioSpec)));
    lines.push(attempt("secret-name", () => reserveDevelopmentRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => reserveDevelopmentRatio({ name: "main", op: "status", password: "x" } as unknown as ReserveDevelopmentRatioSpec)));
    lines.push(attempt("unknown-field", () => reserveDevelopmentRatio({ name: "main", op: "status", retries: 3 } as unknown as ReserveDevelopmentRatioSpec)));
    lines.push(`clean ${describe(reserveDevelopmentRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(reserveDevelopmentRatio({ name: "main", op: "configure", reservedevelopmentfigures: [90, 1000, 60] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ReserveDevelopmentRatioSpec, ReserveDevelopmentRatioResult>("reserveDevelopmentRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ReserveDevelopmentRatioSpec, ReserveDevelopmentRatioResult>("reserveDevelopmentRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-reservedevelopmentfigures", () =>
      trap<ReserveDevelopmentRatioSpec, ReserveDevelopmentRatioResult>("reserveDevelopmentRatio", { name: "other", op: "configure", reservedevelopmentfigures: [] })));
    lines.push(`clean ${describe(reserveDevelopmentRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(reserveDevelopmentRatio({ name: "main", op: "configure", reservedevelopmentfigures: [90, 1000, 60] })));
    const g = gate({ question: "finish reserve-development-ratio?" });
    const status = reserveDevelopmentRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
