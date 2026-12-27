// mediability-ratio trap test workflow (sequence 2026-12-25cc slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  mediabilityRatio,
  type MediabilityRatioResult,
  type MediabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface MediabilityRatioInput { mode: string; label: string }
export interface MediabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: MediabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: MediabilityRatioInput,
): MediabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(mediabilityRatio({ name: "main", op: "configure", mediabilityfigures: [720, 1000, 430] })));
    lines.push(describe(mediabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(mediabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(mediabilityRatio({ name: "main", op: "configure", mediabilityfigures: [720, 1000, 430] })));
    lines.push(attempt("bad-op", () => mediabilityRatio({ name: "main", op: "peek" } as unknown as MediabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => mediabilityRatio({ name: "main", op: "configure", mediabilityfigures: [720, 1000, 430] })));
    lines.push(attempt("query-before-configure", () => mediabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-mediabilityfigures", () => mediabilityRatio({ name: "other", op: "configure", mediabilityfigures: [] } as unknown as MediabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => mediabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as MediabilityRatioSpec)));
    lines.push(attempt("mediabilityfigures-on-query", () => mediabilityRatio({ name: "main", op: "query", mediabilityfigures: [720, 1000, 430], probe: 1 } as unknown as MediabilityRatioSpec)));
    lines.push(attempt("secret-name", () => mediabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => mediabilityRatio({ name: "main", op: "status", password: "x" } as unknown as MediabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => mediabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as MediabilityRatioSpec)));
    lines.push(`clean ${describe(mediabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(mediabilityRatio({ name: "main", op: "configure", mediabilityfigures: [720, 1000, 430] })));
    lines.push(attempt("direct-garbage", () =>
      trap<MediabilityRatioSpec, MediabilityRatioResult>("mediabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<MediabilityRatioSpec, MediabilityRatioResult>("mediabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-mediabilityfigures", () =>
      trap<MediabilityRatioSpec, MediabilityRatioResult>("mediabilityRatio", { name: "other", op: "configure", mediabilityfigures: [] })));
    lines.push(`clean ${describe(mediabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(mediabilityRatio({ name: "main", op: "configure", mediabilityfigures: [720, 1000, 430] })));
    const g = gate({ question: "finish mediability-ratio?" });
    const status = mediabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
