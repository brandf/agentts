// poachability-ratio trap test workflow (sequence 2026-12-25dd slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  poachabilityRatio,
  type PoachabilityRatioResult,
  type PoachabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PoachabilityRatioInput { mode: string; label: string }
export interface PoachabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PoachabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: PoachabilityRatioInput,
): PoachabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(poachabilityRatio({ name: "main", op: "configure", poachabilityfigures: [710, 1000, 330] })));
    lines.push(describe(poachabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(poachabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(poachabilityRatio({ name: "main", op: "configure", poachabilityfigures: [710, 1000, 330] })));
    lines.push(attempt("bad-op", () => poachabilityRatio({ name: "main", op: "peek" } as unknown as PoachabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => poachabilityRatio({ name: "main", op: "configure", poachabilityfigures: [710, 1000, 330] })));
    lines.push(attempt("query-before-configure", () => poachabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-poachabilityfigures", () => poachabilityRatio({ name: "other", op: "configure", poachabilityfigures: [] } as unknown as PoachabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => poachabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as PoachabilityRatioSpec)));
    lines.push(attempt("poachabilityfigures-on-query", () => poachabilityRatio({ name: "main", op: "query", poachabilityfigures: [710, 1000, 330], probe: 1 } as unknown as PoachabilityRatioSpec)));
    lines.push(attempt("secret-name", () => poachabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => poachabilityRatio({ name: "main", op: "status", password: "x" } as unknown as PoachabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => poachabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as PoachabilityRatioSpec)));
    lines.push(`clean ${describe(poachabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(poachabilityRatio({ name: "main", op: "configure", poachabilityfigures: [710, 1000, 330] })));
    lines.push(attempt("direct-garbage", () =>
      trap<PoachabilityRatioSpec, PoachabilityRatioResult>("poachabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PoachabilityRatioSpec, PoachabilityRatioResult>("poachabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-poachabilityfigures", () =>
      trap<PoachabilityRatioSpec, PoachabilityRatioResult>("poachabilityRatio", { name: "other", op: "configure", poachabilityfigures: [] })));
    lines.push(`clean ${describe(poachabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(poachabilityRatio({ name: "main", op: "configure", poachabilityfigures: [710, 1000, 330] })));
    const g = gate({ question: "finish poachability-ratio?" });
    const status = poachabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
