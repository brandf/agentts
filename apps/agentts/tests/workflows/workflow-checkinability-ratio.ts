// checkinability-ratio trap test workflow (sequence 2026-12-25cv slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  checkinabilityRatio,
  type CheckinabilityRatioResult,
  type CheckinabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CheckinabilityRatioInput { mode: string; label: string }
export interface CheckinabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CheckinabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CheckinabilityRatioInput,
): CheckinabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(checkinabilityRatio({ name: "main", op: "configure", checkinabilityfigures: [910, 1000, 680] })));
    lines.push(describe(checkinabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(checkinabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(checkinabilityRatio({ name: "main", op: "configure", checkinabilityfigures: [910, 1000, 680] })));
    lines.push(attempt("bad-op", () => checkinabilityRatio({ name: "main", op: "peek" } as unknown as CheckinabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => checkinabilityRatio({ name: "main", op: "configure", checkinabilityfigures: [910, 1000, 680] })));
    lines.push(attempt("query-before-configure", () => checkinabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-checkinabilityfigures", () => checkinabilityRatio({ name: "other", op: "configure", checkinabilityfigures: [] } as unknown as CheckinabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => checkinabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as CheckinabilityRatioSpec)));
    lines.push(attempt("checkinabilityfigures-on-query", () => checkinabilityRatio({ name: "main", op: "query", checkinabilityfigures: [910, 1000, 680], probe: 1 } as unknown as CheckinabilityRatioSpec)));
    lines.push(attempt("secret-name", () => checkinabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => checkinabilityRatio({ name: "main", op: "status", password: "x" } as unknown as CheckinabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => checkinabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as CheckinabilityRatioSpec)));
    lines.push(`clean ${describe(checkinabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(checkinabilityRatio({ name: "main", op: "configure", checkinabilityfigures: [910, 1000, 680] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CheckinabilityRatioSpec, CheckinabilityRatioResult>("checkinabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CheckinabilityRatioSpec, CheckinabilityRatioResult>("checkinabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-checkinabilityfigures", () =>
      trap<CheckinabilityRatioSpec, CheckinabilityRatioResult>("checkinabilityRatio", { name: "other", op: "configure", checkinabilityfigures: [] })));
    lines.push(`clean ${describe(checkinabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(checkinabilityRatio({ name: "main", op: "configure", checkinabilityfigures: [910, 1000, 680] })));
    const g = gate({ question: "finish checkinability-ratio?" });
    const status = checkinabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
