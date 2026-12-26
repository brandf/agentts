// durability-ratio trap test workflow (sequence 2026-12-25az slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  durabilityRatio,
  type DurabilityRatioResult,
  type DurabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DurabilityRatioInput { mode: string; label: string }
export interface DurabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DurabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DurabilityRatioInput,
): DurabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(durabilityRatio({ name: "main", op: "configure", durabilityfigures: [980, 1000, 940] })));
    lines.push(describe(durabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(durabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(durabilityRatio({ name: "main", op: "configure", durabilityfigures: [980, 1000, 940] })));
    lines.push(attempt("bad-op", () => durabilityRatio({ name: "main", op: "peek" } as unknown as DurabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => durabilityRatio({ name: "main", op: "configure", durabilityfigures: [980, 1000, 940] })));
    lines.push(attempt("query-before-configure", () => durabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-durabilityfigures", () => durabilityRatio({ name: "other", op: "configure", durabilityfigures: [] } as unknown as DurabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => durabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as DurabilityRatioSpec)));
    lines.push(attempt("durabilityfigures-on-query", () => durabilityRatio({ name: "main", op: "query", durabilityfigures: [980, 1000, 940], probe: 1 } as unknown as DurabilityRatioSpec)));
    lines.push(attempt("secret-name", () => durabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => durabilityRatio({ name: "main", op: "status", password: "x" } as unknown as DurabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => durabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as DurabilityRatioSpec)));
    lines.push(`clean ${describe(durabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(durabilityRatio({ name: "main", op: "configure", durabilityfigures: [980, 1000, 940] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DurabilityRatioSpec, DurabilityRatioResult>("durabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DurabilityRatioSpec, DurabilityRatioResult>("durabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-durabilityfigures", () =>
      trap<DurabilityRatioSpec, DurabilityRatioResult>("durabilityRatio", { name: "other", op: "configure", durabilityfigures: [] })));
    lines.push(`clean ${describe(durabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(durabilityRatio({ name: "main", op: "configure", durabilityfigures: [980, 1000, 940] })));
    const g = gate({ question: "finish durability-ratio?" });
    const status = durabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
