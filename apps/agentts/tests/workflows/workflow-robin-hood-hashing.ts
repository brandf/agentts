// robin-hood-hashing trap test workflow (PM
// 2026-12-24e slice 5). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  robinHoodHashing,
  type RobinHoodHashingResult,
  type RobinHoodHashingSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RobinHoodHashingInput { mode: string; label: string }
export interface RobinHoodHashingOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RobinHoodHashingResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RobinHoodHashingInput,
): RobinHoodHashingOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(robinHoodHashing({ name: "main", op: "configure", keys: [10, 21, 32, 15, 26, 37, 5], capacity: 11 })));
    lines.push(describe(robinHoodHashing({ name: "main", op: "query", probe: 26 })));
    lines.push(describe(robinHoodHashing({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(robinHoodHashing({ name: "main", op: "configure", keys: [10, 21, 32, 15, 26, 37, 5], capacity: 11 })));
    lines.push(attempt("bad-op", () => robinHoodHashing({ name: "main", op: "peek" } as unknown as RobinHoodHashingSpec)));
    lines.push(attempt("reconfigure", () => robinHoodHashing({ name: "main", op: "configure", keys: [10, 21, 32, 15, 26, 37, 5], capacity: 11 })));
    lines.push(attempt("query-before-configure", () => robinHoodHashing({ name: "fresh", op: "query", probe: 26 })));
    lines.push(attempt("bad-keys", () => robinHoodHashing({ name: "other", op: "configure", keys: [10, 10], capacity: 11 })));
    lines.push(attempt("bad-capacity", () => robinHoodHashing({ name: "other", op: "configure", keys: [1, 2, 3, 4], capacity: 4 })));
    lines.push(attempt("bad-probe", () => robinHoodHashing({ name: "main", op: "query", probe: -1 })));
    lines.push(attempt("keys-on-query", () => robinHoodHashing({ name: "main", op: "query", keys: [10, 21], probe: 26 })));
    lines.push(attempt("secret-name", () => robinHoodHashing({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => robinHoodHashing({ name: "main", op: "status", password: "x" } as unknown as RobinHoodHashingSpec)));
    lines.push(attempt("unknown-field", () => robinHoodHashing({ name: "main", op: "status", retries: 3 } as unknown as RobinHoodHashingSpec)));
    lines.push(`clean ${describe(robinHoodHashing({ name: "main", op: "query", probe: 26 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(robinHoodHashing({ name: "main", op: "configure", keys: [10, 21, 32, 15, 26, 37, 5], capacity: 11 })));
    lines.push(attempt("direct-garbage", () =>
      trap<RobinHoodHashingSpec, RobinHoodHashingResult>("robinHoodHashing", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RobinHoodHashingSpec, RobinHoodHashingResult>("robinHoodHashing", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-capacity", () =>
      trap<RobinHoodHashingSpec, RobinHoodHashingResult>("robinHoodHashing", { name: "other", op: "configure", keys: [1, 2, 3, 4], capacity: 3 })));
    lines.push(`clean ${describe(robinHoodHashing({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(robinHoodHashing({ name: "main", op: "configure", keys: [10, 21, 32, 15, 26, 37, 5], capacity: 11 })));
    const g = gate({ question: "finish robin-hood-hashing?" });
    const status = robinHoodHashing({ name: "main", op: "query", probe: 26 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
