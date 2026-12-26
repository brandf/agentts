// active-share trap test workflow (sequence 2026-12-25ad slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  activeShare,
  type ActiveShareResult,
  type ActiveShareSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ActiveShareInput { mode: string; label: string }
export interface ActiveShareOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ActiveShareResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ActiveShareInput,
): ActiveShareOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(activeShare({ name: "main", op: "configure", holdings: [0.36, 0.24, 0.12] })));
    lines.push(describe(activeShare({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(activeShare({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(activeShare({ name: "main", op: "configure", holdings: [0.36, 0.24, 0.12] })));
    lines.push(attempt("bad-op", () => activeShare({ name: "main", op: "peek" } as unknown as ActiveShareSpec)));
    lines.push(attempt("reconfigure", () => activeShare({ name: "main", op: "configure", holdings: [0.36, 0.24, 0.12] })));
    lines.push(attempt("query-before-configure", () => activeShare({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-holdings", () => activeShare({ name: "other", op: "configure", holdings: [] } as unknown as ActiveShareSpec)));
    lines.push(attempt("bad-probe", () => activeShare({ name: "main", op: "query", probe: 0 } as unknown as ActiveShareSpec)));
    lines.push(attempt("holdings-on-query", () => activeShare({ name: "main", op: "query", holdings: [0.36, 0.24, 0.12], probe: 1 } as unknown as ActiveShareSpec)));
    lines.push(attempt("secret-name", () => activeShare({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => activeShare({ name: "main", op: "status", password: "x" } as unknown as ActiveShareSpec)));
    lines.push(attempt("unknown-field", () => activeShare({ name: "main", op: "status", retries: 3 } as unknown as ActiveShareSpec)));
    lines.push(`clean ${describe(activeShare({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(activeShare({ name: "main", op: "configure", holdings: [0.36, 0.24, 0.12] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ActiveShareSpec, ActiveShareResult>("activeShare", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ActiveShareSpec, ActiveShareResult>("activeShare", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-holdings", () =>
      trap<ActiveShareSpec, ActiveShareResult>("activeShare", { name: "other", op: "configure", holdings: [] })));
    lines.push(`clean ${describe(activeShare({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(activeShare({ name: "main", op: "configure", holdings: [0.36, 0.24, 0.12] })));
    const g = gate({ question: "finish active-share?" });
    const status = activeShare({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
