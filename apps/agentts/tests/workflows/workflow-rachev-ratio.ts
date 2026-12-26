// rachev-ratio trap test workflow (sequence 2026-12-25ac slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  rachevRatio,
  type RachevRatioResult,
  type RachevRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RachevRatioInput { mode: string; label: string }
export interface RachevRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RachevRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RachevRatioInput,
): RachevRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(rachevRatio({ name: "main", op: "configure", tails: [0.18, 0.09] })));
    lines.push(describe(rachevRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(rachevRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(rachevRatio({ name: "main", op: "configure", tails: [0.18, 0.09] })));
    lines.push(attempt("bad-op", () => rachevRatio({ name: "main", op: "peek" } as unknown as RachevRatioSpec)));
    lines.push(attempt("reconfigure", () => rachevRatio({ name: "main", op: "configure", tails: [0.18, 0.09] })));
    lines.push(attempt("query-before-configure", () => rachevRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-tails", () => rachevRatio({ name: "other", op: "configure", tails: [] } as unknown as RachevRatioSpec)));
    lines.push(attempt("bad-probe", () => rachevRatio({ name: "main", op: "query", probe: 0 } as unknown as RachevRatioSpec)));
    lines.push(attempt("tails-on-query", () => rachevRatio({ name: "main", op: "query", tails: [0.18, 0.09], probe: 1 } as unknown as RachevRatioSpec)));
    lines.push(attempt("secret-name", () => rachevRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => rachevRatio({ name: "main", op: "status", password: "x" } as unknown as RachevRatioSpec)));
    lines.push(attempt("unknown-field", () => rachevRatio({ name: "main", op: "status", retries: 3 } as unknown as RachevRatioSpec)));
    lines.push(`clean ${describe(rachevRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(rachevRatio({ name: "main", op: "configure", tails: [0.18, 0.09] })));
    lines.push(attempt("direct-garbage", () =>
      trap<RachevRatioSpec, RachevRatioResult>("rachevRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RachevRatioSpec, RachevRatioResult>("rachevRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-tails", () =>
      trap<RachevRatioSpec, RachevRatioResult>("rachevRatio", { name: "other", op: "configure", tails: [] })));
    lines.push(`clean ${describe(rachevRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(rachevRatio({ name: "main", op: "configure", tails: [0.18, 0.09] })));
    const g = gate({ question: "finish rachev-ratio?" });
    const status = rachevRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
