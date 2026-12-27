// enumerability-ratio trap test workflow (sequence 2026-12-25bt slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  enumerabilityRatio,
  type EnumerabilityRatioResult,
  type EnumerabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface EnumerabilityRatioInput { mode: string; label: string }
export interface EnumerabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: EnumerabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: EnumerabilityRatioInput,
): EnumerabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(enumerabilityRatio({ name: "main", op: "configure", enumerabilityfigures: [880, 1000, 570] })));
    lines.push(describe(enumerabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(enumerabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(enumerabilityRatio({ name: "main", op: "configure", enumerabilityfigures: [880, 1000, 570] })));
    lines.push(attempt("bad-op", () => enumerabilityRatio({ name: "main", op: "peek" } as unknown as EnumerabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => enumerabilityRatio({ name: "main", op: "configure", enumerabilityfigures: [880, 1000, 570] })));
    lines.push(attempt("query-before-configure", () => enumerabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-enumerabilityfigures", () => enumerabilityRatio({ name: "other", op: "configure", enumerabilityfigures: [] } as unknown as EnumerabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => enumerabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as EnumerabilityRatioSpec)));
    lines.push(attempt("enumerabilityfigures-on-query", () => enumerabilityRatio({ name: "main", op: "query", enumerabilityfigures: [880, 1000, 570], probe: 1 } as unknown as EnumerabilityRatioSpec)));
    lines.push(attempt("secret-name", () => enumerabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => enumerabilityRatio({ name: "main", op: "status", password: "x" } as unknown as EnumerabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => enumerabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as EnumerabilityRatioSpec)));
    lines.push(`clean ${describe(enumerabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(enumerabilityRatio({ name: "main", op: "configure", enumerabilityfigures: [880, 1000, 570] })));
    lines.push(attempt("direct-garbage", () =>
      trap<EnumerabilityRatioSpec, EnumerabilityRatioResult>("enumerabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<EnumerabilityRatioSpec, EnumerabilityRatioResult>("enumerabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-enumerabilityfigures", () =>
      trap<EnumerabilityRatioSpec, EnumerabilityRatioResult>("enumerabilityRatio", { name: "other", op: "configure", enumerabilityfigures: [] })));
    lines.push(`clean ${describe(enumerabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(enumerabilityRatio({ name: "main", op: "configure", enumerabilityfigures: [880, 1000, 570] })));
    const g = gate({ question: "finish enumerability-ratio?" });
    const status = enumerabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
