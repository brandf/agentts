// jonckheere-terpstra trap test workflow (PM 2026-12-25f slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  jonckheereTerpstra,
  type JonckheereTerpstraResult,
  type JonckheereTerpstraSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface JonckheereTerpstraInput { mode: string; label: string }
export interface JonckheereTerpstraOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: JonckheereTerpstraResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: JonckheereTerpstraInput,
): JonckheereTerpstraOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(jonckheereTerpstra({ name: "main", op: "configure", groups: [[1, 3], [2, 5], [4, 7]] })));
    lines.push(describe(jonckheereTerpstra({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(jonckheereTerpstra({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(jonckheereTerpstra({ name: "main", op: "configure", groups: [[1, 3], [2, 5], [4, 7]] })));
    lines.push(attempt("bad-op", () => jonckheereTerpstra({ name: "main", op: "peek" } as unknown as JonckheereTerpstraSpec)));
    lines.push(attempt("reconfigure", () => jonckheereTerpstra({ name: "main", op: "configure", groups: [[1, 3], [2, 5], [4, 7]] })));
    lines.push(attempt("query-before-configure", () => jonckheereTerpstra({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-groups", () => jonckheereTerpstra({ name: "other", op: "configure", groups: [[1, 3]] } as unknown as JonckheereTerpstraSpec)));
    lines.push(attempt("bad-probe", () => jonckheereTerpstra({ name: "main", op: "query", probe: 0 } as unknown as JonckheereTerpstraSpec)));
    lines.push(attempt("groups-on-query", () => jonckheereTerpstra({ name: "main", op: "query", groups: [[1, 3], [2, 5], [4, 7]], probe: 1 } as unknown as JonckheereTerpstraSpec)));
    lines.push(attempt("secret-name", () => jonckheereTerpstra({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => jonckheereTerpstra({ name: "main", op: "status", password: "x" } as unknown as JonckheereTerpstraSpec)));
    lines.push(attempt("unknown-field", () => jonckheereTerpstra({ name: "main", op: "status", retries: 3 } as unknown as JonckheereTerpstraSpec)));
    lines.push(`clean ${describe(jonckheereTerpstra({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(jonckheereTerpstra({ name: "main", op: "configure", groups: [[1, 3], [2, 5], [4, 7]] })));
    lines.push(attempt("direct-garbage", () =>
      trap<JonckheereTerpstraSpec, JonckheereTerpstraResult>("jonckheereTerpstra", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<JonckheereTerpstraSpec, JonckheereTerpstraResult>("jonckheereTerpstra", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-groups", () =>
      trap<JonckheereTerpstraSpec, JonckheereTerpstraResult>("jonckheereTerpstra", { name: "other", op: "configure", groups: [[1, 3]] })));
    lines.push(`clean ${describe(jonckheereTerpstra({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(jonckheereTerpstra({ name: "main", op: "configure", groups: [[1, 3], [2, 5], [4, 7]] })));
    const g = gate({ question: "finish jonckheere-terpstra?" });
    const status = jonckheereTerpstra({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
