// generalizability-ratio trap test workflow (sequence 2026-12-25by slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  generalizabilityRatio,
  type GeneralizabilityRatioResult,
  type GeneralizabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface GeneralizabilityRatioInput { mode: string; label: string }
export interface GeneralizabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: GeneralizabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: GeneralizabilityRatioInput,
): GeneralizabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(generalizabilityRatio({ name: "main", op: "configure", generalizabilityfigures: [710, 1000, 430] })));
    lines.push(describe(generalizabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(generalizabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(generalizabilityRatio({ name: "main", op: "configure", generalizabilityfigures: [710, 1000, 430] })));
    lines.push(attempt("bad-op", () => generalizabilityRatio({ name: "main", op: "peek" } as unknown as GeneralizabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => generalizabilityRatio({ name: "main", op: "configure", generalizabilityfigures: [710, 1000, 430] })));
    lines.push(attempt("query-before-configure", () => generalizabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-generalizabilityfigures", () => generalizabilityRatio({ name: "other", op: "configure", generalizabilityfigures: [] } as unknown as GeneralizabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => generalizabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as GeneralizabilityRatioSpec)));
    lines.push(attempt("generalizabilityfigures-on-query", () => generalizabilityRatio({ name: "main", op: "query", generalizabilityfigures: [710, 1000, 430], probe: 1 } as unknown as GeneralizabilityRatioSpec)));
    lines.push(attempt("secret-name", () => generalizabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => generalizabilityRatio({ name: "main", op: "status", password: "x" } as unknown as GeneralizabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => generalizabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as GeneralizabilityRatioSpec)));
    lines.push(`clean ${describe(generalizabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(generalizabilityRatio({ name: "main", op: "configure", generalizabilityfigures: [710, 1000, 430] })));
    lines.push(attempt("direct-garbage", () =>
      trap<GeneralizabilityRatioSpec, GeneralizabilityRatioResult>("generalizabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<GeneralizabilityRatioSpec, GeneralizabilityRatioResult>("generalizabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-generalizabilityfigures", () =>
      trap<GeneralizabilityRatioSpec, GeneralizabilityRatioResult>("generalizabilityRatio", { name: "other", op: "configure", generalizabilityfigures: [] })));
    lines.push(`clean ${describe(generalizabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(generalizabilityRatio({ name: "main", op: "configure", generalizabilityfigures: [710, 1000, 430] })));
    const g = gate({ question: "finish generalizability-ratio?" });
    const status = generalizabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
