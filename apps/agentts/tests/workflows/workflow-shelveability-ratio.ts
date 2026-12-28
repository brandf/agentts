// shelveability-ratio trap test workflow (sequence 2026-12-25cu slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  shelveabilityRatio,
  type ShelveabilityRatioResult,
  type ShelveabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ShelveabilityRatioInput { mode: string; label: string }
export interface ShelveabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ShelveabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ShelveabilityRatioInput,
): ShelveabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(shelveabilityRatio({ name: "main", op: "configure", shelveabilityfigures: [740, 1000, 390] })));
    lines.push(describe(shelveabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(shelveabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(shelveabilityRatio({ name: "main", op: "configure", shelveabilityfigures: [740, 1000, 390] })));
    lines.push(attempt("bad-op", () => shelveabilityRatio({ name: "main", op: "peek" } as unknown as ShelveabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => shelveabilityRatio({ name: "main", op: "configure", shelveabilityfigures: [740, 1000, 390] })));
    lines.push(attempt("query-before-configure", () => shelveabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-shelveabilityfigures", () => shelveabilityRatio({ name: "other", op: "configure", shelveabilityfigures: [] } as unknown as ShelveabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => shelveabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ShelveabilityRatioSpec)));
    lines.push(attempt("shelveabilityfigures-on-query", () => shelveabilityRatio({ name: "main", op: "query", shelveabilityfigures: [740, 1000, 390], probe: 1 } as unknown as ShelveabilityRatioSpec)));
    lines.push(attempt("secret-name", () => shelveabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => shelveabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ShelveabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => shelveabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ShelveabilityRatioSpec)));
    lines.push(`clean ${describe(shelveabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(shelveabilityRatio({ name: "main", op: "configure", shelveabilityfigures: [740, 1000, 390] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ShelveabilityRatioSpec, ShelveabilityRatioResult>("shelveabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ShelveabilityRatioSpec, ShelveabilityRatioResult>("shelveabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-shelveabilityfigures", () =>
      trap<ShelveabilityRatioSpec, ShelveabilityRatioResult>("shelveabilityRatio", { name: "other", op: "configure", shelveabilityfigures: [] })));
    lines.push(`clean ${describe(shelveabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(shelveabilityRatio({ name: "main", op: "configure", shelveabilityfigures: [740, 1000, 390] })));
    const g = gate({ question: "finish shelveability-ratio?" });
    const status = shelveabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
