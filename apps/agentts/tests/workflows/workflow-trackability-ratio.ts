// trackability-ratio trap test workflow (sequence 2026-12-25cq slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  trackabilityRatio,
  type TrackabilityRatioResult,
  type TrackabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface TrackabilityRatioInput { mode: string; label: string }
export interface TrackabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: TrackabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: TrackabilityRatioInput,
): TrackabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(trackabilityRatio({ name: "main", op: "configure", trackabilityfigures: [910, 1000, 660] })));
    lines.push(describe(trackabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(trackabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(trackabilityRatio({ name: "main", op: "configure", trackabilityfigures: [910, 1000, 660] })));
    lines.push(attempt("bad-op", () => trackabilityRatio({ name: "main", op: "peek" } as unknown as TrackabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => trackabilityRatio({ name: "main", op: "configure", trackabilityfigures: [910, 1000, 660] })));
    lines.push(attempt("query-before-configure", () => trackabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-trackabilityfigures", () => trackabilityRatio({ name: "other", op: "configure", trackabilityfigures: [] } as unknown as TrackabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => trackabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as TrackabilityRatioSpec)));
    lines.push(attempt("trackabilityfigures-on-query", () => trackabilityRatio({ name: "main", op: "query", trackabilityfigures: [910, 1000, 660], probe: 1 } as unknown as TrackabilityRatioSpec)));
    lines.push(attempt("secret-name", () => trackabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => trackabilityRatio({ name: "main", op: "status", password: "x" } as unknown as TrackabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => trackabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as TrackabilityRatioSpec)));
    lines.push(`clean ${describe(trackabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(trackabilityRatio({ name: "main", op: "configure", trackabilityfigures: [910, 1000, 660] })));
    lines.push(attempt("direct-garbage", () =>
      trap<TrackabilityRatioSpec, TrackabilityRatioResult>("trackabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<TrackabilityRatioSpec, TrackabilityRatioResult>("trackabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-trackabilityfigures", () =>
      trap<TrackabilityRatioSpec, TrackabilityRatioResult>("trackabilityRatio", { name: "other", op: "configure", trackabilityfigures: [] })));
    lines.push(`clean ${describe(trackabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(trackabilityRatio({ name: "main", op: "configure", trackabilityfigures: [910, 1000, 660] })));
    const g = gate({ question: "finish trackability-ratio?" });
    const status = trackabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
