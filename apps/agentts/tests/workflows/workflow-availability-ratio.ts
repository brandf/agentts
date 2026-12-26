// availability-ratio trap test workflow (sequence 2026-12-25ay slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  availabilityRatio,
  type AvailabilityRatioResult,
  type AvailabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface AvailabilityRatioInput { mode: string; label: string }
export interface AvailabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: AvailabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: AvailabilityRatioInput,
): AvailabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(availabilityRatio({ name: "main", op: "configure", availabilityfigures: [990, 1000, 960] })));
    lines.push(describe(availabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(availabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(availabilityRatio({ name: "main", op: "configure", availabilityfigures: [990, 1000, 960] })));
    lines.push(attempt("bad-op", () => availabilityRatio({ name: "main", op: "peek" } as unknown as AvailabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => availabilityRatio({ name: "main", op: "configure", availabilityfigures: [990, 1000, 960] })));
    lines.push(attempt("query-before-configure", () => availabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-availabilityfigures", () => availabilityRatio({ name: "other", op: "configure", availabilityfigures: [] } as unknown as AvailabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => availabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as AvailabilityRatioSpec)));
    lines.push(attempt("availabilityfigures-on-query", () => availabilityRatio({ name: "main", op: "query", availabilityfigures: [990, 1000, 960], probe: 1 } as unknown as AvailabilityRatioSpec)));
    lines.push(attempt("secret-name", () => availabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => availabilityRatio({ name: "main", op: "status", password: "x" } as unknown as AvailabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => availabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as AvailabilityRatioSpec)));
    lines.push(`clean ${describe(availabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(availabilityRatio({ name: "main", op: "configure", availabilityfigures: [990, 1000, 960] })));
    lines.push(attempt("direct-garbage", () =>
      trap<AvailabilityRatioSpec, AvailabilityRatioResult>("availabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<AvailabilityRatioSpec, AvailabilityRatioResult>("availabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-availabilityfigures", () =>
      trap<AvailabilityRatioSpec, AvailabilityRatioResult>("availabilityRatio", { name: "other", op: "configure", availabilityfigures: [] })));
    lines.push(`clean ${describe(availabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(availabilityRatio({ name: "main", op: "configure", availabilityfigures: [990, 1000, 960] })));
    const g = gate({ question: "finish availability-ratio?" });
    const status = availabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
