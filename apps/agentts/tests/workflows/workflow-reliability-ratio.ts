// reliability-ratio trap test workflow (sequence 2026-12-25az slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  reliabilityRatio,
  type ReliabilityRatioResult,
  type ReliabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ReliabilityRatioInput { mode: string; label: string }
export interface ReliabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ReliabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ReliabilityRatioInput,
): ReliabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(reliabilityRatio({ name: "main", op: "configure", reliabilityfigures: [970, 1000, 910] })));
    lines.push(describe(reliabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(reliabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(reliabilityRatio({ name: "main", op: "configure", reliabilityfigures: [970, 1000, 910] })));
    lines.push(attempt("bad-op", () => reliabilityRatio({ name: "main", op: "peek" } as unknown as ReliabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => reliabilityRatio({ name: "main", op: "configure", reliabilityfigures: [970, 1000, 910] })));
    lines.push(attempt("query-before-configure", () => reliabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-reliabilityfigures", () => reliabilityRatio({ name: "other", op: "configure", reliabilityfigures: [] } as unknown as ReliabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => reliabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ReliabilityRatioSpec)));
    lines.push(attempt("reliabilityfigures-on-query", () => reliabilityRatio({ name: "main", op: "query", reliabilityfigures: [970, 1000, 910], probe: 1 } as unknown as ReliabilityRatioSpec)));
    lines.push(attempt("secret-name", () => reliabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => reliabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ReliabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => reliabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ReliabilityRatioSpec)));
    lines.push(`clean ${describe(reliabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(reliabilityRatio({ name: "main", op: "configure", reliabilityfigures: [970, 1000, 910] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ReliabilityRatioSpec, ReliabilityRatioResult>("reliabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ReliabilityRatioSpec, ReliabilityRatioResult>("reliabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-reliabilityfigures", () =>
      trap<ReliabilityRatioSpec, ReliabilityRatioResult>("reliabilityRatio", { name: "other", op: "configure", reliabilityfigures: [] })));
    lines.push(`clean ${describe(reliabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(reliabilityRatio({ name: "main", op: "configure", reliabilityfigures: [970, 1000, 910] })));
    const g = gate({ question: "finish reliability-ratio?" });
    const status = reliabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
