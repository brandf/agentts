// kimura-fixation-probability trap test workflow (sequence 2026-12-25x slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  kimuraFixationProbability,
  type KimuraFixationProbabilityResult,
  type KimuraFixationProbabilitySpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface KimuraFixationProbabilityInput { mode: string; label: string }
export interface KimuraFixationProbabilityOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: KimuraFixationProbabilityResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: KimuraFixationProbabilityInput,
): KimuraFixationProbabilityOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(kimuraFixationProbability({ name: "main", op: "configure", selection: [0.01, 100] })));
    lines.push(describe(kimuraFixationProbability({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(kimuraFixationProbability({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(kimuraFixationProbability({ name: "main", op: "configure", selection: [0.01, 100] })));
    lines.push(attempt("bad-op", () => kimuraFixationProbability({ name: "main", op: "peek" } as unknown as KimuraFixationProbabilitySpec)));
    lines.push(attempt("reconfigure", () => kimuraFixationProbability({ name: "main", op: "configure", selection: [0.01, 100] })));
    lines.push(attempt("query-before-configure", () => kimuraFixationProbability({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-selection", () => kimuraFixationProbability({ name: "other", op: "configure", selection: [] } as unknown as KimuraFixationProbabilitySpec)));
    lines.push(attempt("bad-probe", () => kimuraFixationProbability({ name: "main", op: "query", probe: 0 } as unknown as KimuraFixationProbabilitySpec)));
    lines.push(attempt("selection-on-query", () => kimuraFixationProbability({ name: "main", op: "query", selection: [0.01, 100], probe: 1 } as unknown as KimuraFixationProbabilitySpec)));
    lines.push(attempt("secret-name", () => kimuraFixationProbability({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => kimuraFixationProbability({ name: "main", op: "status", password: "x" } as unknown as KimuraFixationProbabilitySpec)));
    lines.push(attempt("unknown-field", () => kimuraFixationProbability({ name: "main", op: "status", retries: 3 } as unknown as KimuraFixationProbabilitySpec)));
    lines.push(`clean ${describe(kimuraFixationProbability({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(kimuraFixationProbability({ name: "main", op: "configure", selection: [0.01, 100] })));
    lines.push(attempt("direct-garbage", () =>
      trap<KimuraFixationProbabilitySpec, KimuraFixationProbabilityResult>("kimuraFixationProbability", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<KimuraFixationProbabilitySpec, KimuraFixationProbabilityResult>("kimuraFixationProbability", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-selection", () =>
      trap<KimuraFixationProbabilitySpec, KimuraFixationProbabilityResult>("kimuraFixationProbability", { name: "other", op: "configure", selection: [] })));
    lines.push(`clean ${describe(kimuraFixationProbability({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(kimuraFixationProbability({ name: "main", op: "configure", selection: [0.01, 100] })));
    const g = gate({ question: "finish kimura-fixation-probability?" });
    const status = kimuraFixationProbability({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
