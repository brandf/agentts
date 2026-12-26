// bind-ratio trap test workflow (sequence 2026-12-25at slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  bindRatio,
  type BindRatioResult,
  type BindRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BindRatioInput { mode: string; label: string }
export interface BindRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BindRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: BindRatioInput,
): BindRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(bindRatio({ name: "main", op: "configure", bindfigures: [340, 1000, 250] })));
    lines.push(describe(bindRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(bindRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(bindRatio({ name: "main", op: "configure", bindfigures: [340, 1000, 250] })));
    lines.push(attempt("bad-op", () => bindRatio({ name: "main", op: "peek" } as unknown as BindRatioSpec)));
    lines.push(attempt("reconfigure", () => bindRatio({ name: "main", op: "configure", bindfigures: [340, 1000, 250] })));
    lines.push(attempt("query-before-configure", () => bindRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-bindfigures", () => bindRatio({ name: "other", op: "configure", bindfigures: [] } as unknown as BindRatioSpec)));
    lines.push(attempt("bad-probe", () => bindRatio({ name: "main", op: "query", probe: 0 } as unknown as BindRatioSpec)));
    lines.push(attempt("bindfigures-on-query", () => bindRatio({ name: "main", op: "query", bindfigures: [340, 1000, 250], probe: 1 } as unknown as BindRatioSpec)));
    lines.push(attempt("secret-name", () => bindRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => bindRatio({ name: "main", op: "status", password: "x" } as unknown as BindRatioSpec)));
    lines.push(attempt("unknown-field", () => bindRatio({ name: "main", op: "status", retries: 3 } as unknown as BindRatioSpec)));
    lines.push(`clean ${describe(bindRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(bindRatio({ name: "main", op: "configure", bindfigures: [340, 1000, 250] })));
    lines.push(attempt("direct-garbage", () =>
      trap<BindRatioSpec, BindRatioResult>("bindRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BindRatioSpec, BindRatioResult>("bindRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-bindfigures", () =>
      trap<BindRatioSpec, BindRatioResult>("bindRatio", { name: "other", op: "configure", bindfigures: [] })));
    lines.push(`clean ${describe(bindRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(bindRatio({ name: "main", op: "configure", bindfigures: [340, 1000, 250] })));
    const g = gate({ question: "finish bind-ratio?" });
    const status = bindRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
