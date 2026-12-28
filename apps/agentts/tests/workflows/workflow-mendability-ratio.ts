// mendability-ratio trap test workflow (sequence 2026-12-25cy slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  mendabilityRatio,
  type MendabilityRatioResult,
  type MendabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface MendabilityRatioInput { mode: string; label: string }
export interface MendabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: MendabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: MendabilityRatioInput,
): MendabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(mendabilityRatio({ name: "main", op: "configure", mendabilityfigures: [580, 1000, 240] })));
    lines.push(describe(mendabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(mendabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(mendabilityRatio({ name: "main", op: "configure", mendabilityfigures: [580, 1000, 240] })));
    lines.push(attempt("bad-op", () => mendabilityRatio({ name: "main", op: "peek" } as unknown as MendabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => mendabilityRatio({ name: "main", op: "configure", mendabilityfigures: [580, 1000, 240] })));
    lines.push(attempt("query-before-configure", () => mendabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-mendabilityfigures", () => mendabilityRatio({ name: "other", op: "configure", mendabilityfigures: [] } as unknown as MendabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => mendabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as MendabilityRatioSpec)));
    lines.push(attempt("mendabilityfigures-on-query", () => mendabilityRatio({ name: "main", op: "query", mendabilityfigures: [580, 1000, 240], probe: 1 } as unknown as MendabilityRatioSpec)));
    lines.push(attempt("secret-name", () => mendabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => mendabilityRatio({ name: "main", op: "status", password: "x" } as unknown as MendabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => mendabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as MendabilityRatioSpec)));
    lines.push(`clean ${describe(mendabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(mendabilityRatio({ name: "main", op: "configure", mendabilityfigures: [580, 1000, 240] })));
    lines.push(attempt("direct-garbage", () =>
      trap<MendabilityRatioSpec, MendabilityRatioResult>("mendabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<MendabilityRatioSpec, MendabilityRatioResult>("mendabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-mendabilityfigures", () =>
      trap<MendabilityRatioSpec, MendabilityRatioResult>("mendabilityRatio", { name: "other", op: "configure", mendabilityfigures: [] })));
    lines.push(`clean ${describe(mendabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(mendabilityRatio({ name: "main", op: "configure", mendabilityfigures: [580, 1000, 240] })));
    const g = gate({ question: "finish mendability-ratio?" });
    const status = mendabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
