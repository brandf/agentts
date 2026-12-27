// appealability-ratio trap test workflow (sequence 2026-12-25bz slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  appealabilityRatio,
  type AppealabilityRatioResult,
  type AppealabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface AppealabilityRatioInput { mode: string; label: string }
export interface AppealabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: AppealabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: AppealabilityRatioInput,
): AppealabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(appealabilityRatio({ name: "main", op: "configure", appealabilityfigures: [640, 1000, 360] })));
    lines.push(describe(appealabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(appealabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(appealabilityRatio({ name: "main", op: "configure", appealabilityfigures: [640, 1000, 360] })));
    lines.push(attempt("bad-op", () => appealabilityRatio({ name: "main", op: "peek" } as unknown as AppealabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => appealabilityRatio({ name: "main", op: "configure", appealabilityfigures: [640, 1000, 360] })));
    lines.push(attempt("query-before-configure", () => appealabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-appealabilityfigures", () => appealabilityRatio({ name: "other", op: "configure", appealabilityfigures: [] } as unknown as AppealabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => appealabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as AppealabilityRatioSpec)));
    lines.push(attempt("appealabilityfigures-on-query", () => appealabilityRatio({ name: "main", op: "query", appealabilityfigures: [640, 1000, 360], probe: 1 } as unknown as AppealabilityRatioSpec)));
    lines.push(attempt("secret-name", () => appealabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => appealabilityRatio({ name: "main", op: "status", password: "x" } as unknown as AppealabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => appealabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as AppealabilityRatioSpec)));
    lines.push(`clean ${describe(appealabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(appealabilityRatio({ name: "main", op: "configure", appealabilityfigures: [640, 1000, 360] })));
    lines.push(attempt("direct-garbage", () =>
      trap<AppealabilityRatioSpec, AppealabilityRatioResult>("appealabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<AppealabilityRatioSpec, AppealabilityRatioResult>("appealabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-appealabilityfigures", () =>
      trap<AppealabilityRatioSpec, AppealabilityRatioResult>("appealabilityRatio", { name: "other", op: "configure", appealabilityfigures: [] })));
    lines.push(`clean ${describe(appealabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(appealabilityRatio({ name: "main", op: "configure", appealabilityfigures: [640, 1000, 360] })));
    const g = gate({ question: "finish appealability-ratio?" });
    const status = appealabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
