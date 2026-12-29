// black-76-call trap test workflow (sequence 2026-12-28 slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  black76Call,
  type Black76CallResult,
  type Black76CallSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface Black76CallInput { mode: string; label: string }
export interface Black76CallOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: Black76CallResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: Black76CallInput,
): Black76CallOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(black76Call({ name: "main", op: "configure", black76figures: [100, 100, 1, 0.05, 0.2] })));
    lines.push(describe(black76Call({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(black76Call({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(black76Call({ name: "main", op: "configure", black76figures: [100, 100, 1, 0.05, 0.2] })));
    lines.push(attempt("bad-op", () => black76Call({ name: "main", op: "peek" } as unknown as Black76CallSpec)));
    lines.push(attempt("reconfigure", () => black76Call({ name: "main", op: "configure", black76figures: [100, 100, 1, 0.05, 0.2] })));
    lines.push(attempt("query-before-configure", () => black76Call({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-black76figures", () => black76Call({ name: "other", op: "configure", black76figures: [] } as unknown as Black76CallSpec)));
    lines.push(attempt("bad-probe", () => black76Call({ name: "main", op: "query", probe: 0 } as unknown as Black76CallSpec)));
    lines.push(attempt("black76figures-on-query", () => black76Call({ name: "main", op: "query", black76figures: [100, 100, 1, 0.05, 0.2], probe: 1 } as unknown as Black76CallSpec)));
    lines.push(attempt("secret-name", () => black76Call({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => black76Call({ name: "main", op: "status", password: "x" } as unknown as Black76CallSpec)));
    lines.push(attempt("unknown-field", () => black76Call({ name: "main", op: "status", retries: 3 } as unknown as Black76CallSpec)));
    lines.push(`clean ${describe(black76Call({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(black76Call({ name: "main", op: "configure", black76figures: [100, 100, 1, 0.05, 0.2] })));
    lines.push(attempt("direct-garbage", () =>
      trap<Black76CallSpec, Black76CallResult>("black76Call", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<Black76CallSpec, Black76CallResult>("black76Call", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-black76figures", () =>
      trap<Black76CallSpec, Black76CallResult>("black76Call", { name: "other", op: "configure", black76figures: [] })));
    lines.push(`clean ${describe(black76Call({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(black76Call({ name: "main", op: "configure", black76figures: [100, 100, 1, 0.05, 0.2] })));
    const g = gate({ question: "finish black-76-call?" });
    const status = black76Call({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
