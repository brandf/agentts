// tobin-q trap test workflow (sequence 2026-12-29 slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  tobinQ,
  type TobinQResult,
  type TobinQSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface TobinQInput { mode: string; label: string }
export interface TobinQOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: TobinQResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: TobinQInput,
): TobinQOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(tobinQ({ name: "main", op: "configure", tobinfigures: [1500, 1000] })));
    lines.push(describe(tobinQ({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(tobinQ({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(tobinQ({ name: "main", op: "configure", tobinfigures: [1500, 1000] })));
    lines.push(attempt("bad-op", () => tobinQ({ name: "main", op: "peek" } as unknown as TobinQSpec)));
    lines.push(attempt("reconfigure", () => tobinQ({ name: "main", op: "configure", tobinfigures: [1500, 1000] })));
    lines.push(attempt("query-before-configure", () => tobinQ({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-tobinfigures", () => tobinQ({ name: "other", op: "configure", tobinfigures: [] } as unknown as TobinQSpec)));
    lines.push(attempt("bad-probe", () => tobinQ({ name: "main", op: "query", probe: 0 } as unknown as TobinQSpec)));
    lines.push(attempt("tobinfigures-on-query", () => tobinQ({ name: "main", op: "query", tobinfigures: [1500, 1000], probe: 1 } as unknown as TobinQSpec)));
    lines.push(attempt("secret-name", () => tobinQ({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => tobinQ({ name: "main", op: "status", password: "x" } as unknown as TobinQSpec)));
    lines.push(attempt("unknown-field", () => tobinQ({ name: "main", op: "status", retries: 3 } as unknown as TobinQSpec)));
    lines.push(`clean ${describe(tobinQ({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(tobinQ({ name: "main", op: "configure", tobinfigures: [1500, 1000] })));
    lines.push(attempt("direct-garbage", () =>
      trap<TobinQSpec, TobinQResult>("tobinQ", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<TobinQSpec, TobinQResult>("tobinQ", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-tobinfigures", () =>
      trap<TobinQSpec, TobinQResult>("tobinQ", { name: "other", op: "configure", tobinfigures: [] })));
    lines.push(`clean ${describe(tobinQ({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(tobinQ({ name: "main", op: "configure", tobinfigures: [1500, 1000] })));
    const g = gate({ question: "finish tobin-q?" });
    const status = tobinQ({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
