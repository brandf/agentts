// linear-probing trap test workflow (PM
// 2026-12-24e slice 6). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  linearProbing,
  type LinearProbingResult,
  type LinearProbingSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface LinearProbingInput { mode: string; label: string }
export interface LinearProbingOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: LinearProbingResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: LinearProbingInput,
): LinearProbingOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(linearProbing({ name: "main", op: "configure", keys: [12, 22, 32, 42, 15, 25], capacity: 10 })));
    lines.push(describe(linearProbing({ name: "main", op: "query", probe: 25 })));
    lines.push(describe(linearProbing({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(linearProbing({ name: "main", op: "configure", keys: [12, 22, 32, 42, 15, 25], capacity: 10 })));
    lines.push(attempt("bad-op", () => linearProbing({ name: "main", op: "peek" } as unknown as LinearProbingSpec)));
    lines.push(attempt("reconfigure", () => linearProbing({ name: "main", op: "configure", keys: [12, 22, 32, 42, 15, 25], capacity: 10 })));
    lines.push(attempt("query-before-configure", () => linearProbing({ name: "fresh", op: "query", probe: 25 })));
    lines.push(attempt("bad-keys", () => linearProbing({ name: "other", op: "configure", keys: [12, 12], capacity: 10 })));
    lines.push(attempt("bad-capacity", () => linearProbing({ name: "other", op: "configure", keys: [1, 2, 3, 4], capacity: 4 })));
    lines.push(attempt("bad-probe", () => linearProbing({ name: "main", op: "query", probe: -1 })));
    lines.push(attempt("keys-on-query", () => linearProbing({ name: "main", op: "query", keys: [12, 22], probe: 25 })));
    lines.push(attempt("secret-name", () => linearProbing({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => linearProbing({ name: "main", op: "status", password: "x" } as unknown as LinearProbingSpec)));
    lines.push(attempt("unknown-field", () => linearProbing({ name: "main", op: "status", retries: 3 } as unknown as LinearProbingSpec)));
    lines.push(`clean ${describe(linearProbing({ name: "main", op: "query", probe: 25 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(linearProbing({ name: "main", op: "configure", keys: [12, 22, 32, 42, 15, 25], capacity: 10 })));
    lines.push(attempt("direct-garbage", () =>
      trap<LinearProbingSpec, LinearProbingResult>("linearProbing", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<LinearProbingSpec, LinearProbingResult>("linearProbing", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-capacity", () =>
      trap<LinearProbingSpec, LinearProbingResult>("linearProbing", { name: "other", op: "configure", keys: [1, 2, 3, 4], capacity: 3 })));
    lines.push(`clean ${describe(linearProbing({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(linearProbing({ name: "main", op: "configure", keys: [12, 22, 32, 42, 15, 25], capacity: 10 })));
    const g = gate({ question: "finish linear-probing?" });
    const status = linearProbing({ name: "main", op: "query", probe: 25 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
