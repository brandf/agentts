// berger-parker-index trap test workflow (PM 2026-12-25n slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  bergerParkerIndex,
  type BergerParkerIndexResult,
  type BergerParkerIndexSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BergerParkerIndexInput { mode: string; label: string }
export interface BergerParkerIndexOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BergerParkerIndexResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: BergerParkerIndexInput,
): BergerParkerIndexOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(bergerParkerIndex({ name: "main", op: "configure", counts: [12, 8, 30, 44] })));
    lines.push(describe(bergerParkerIndex({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(bergerParkerIndex({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(bergerParkerIndex({ name: "main", op: "configure", counts: [12, 8, 30, 44] })));
    lines.push(attempt("bad-op", () => bergerParkerIndex({ name: "main", op: "peek" } as unknown as BergerParkerIndexSpec)));
    lines.push(attempt("reconfigure", () => bergerParkerIndex({ name: "main", op: "configure", counts: [12, 8, 30, 44] })));
    lines.push(attempt("query-before-configure", () => bergerParkerIndex({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-counts", () => bergerParkerIndex({ name: "other", op: "configure", counts: [] } as unknown as BergerParkerIndexSpec)));
    lines.push(attempt("bad-probe", () => bergerParkerIndex({ name: "main", op: "query", probe: 0 } as unknown as BergerParkerIndexSpec)));
    lines.push(attempt("counts-on-query", () => bergerParkerIndex({ name: "main", op: "query", counts: [12, 8, 30, 44], probe: 1 } as unknown as BergerParkerIndexSpec)));
    lines.push(attempt("secret-name", () => bergerParkerIndex({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => bergerParkerIndex({ name: "main", op: "status", password: "x" } as unknown as BergerParkerIndexSpec)));
    lines.push(attempt("unknown-field", () => bergerParkerIndex({ name: "main", op: "status", retries: 3 } as unknown as BergerParkerIndexSpec)));
    lines.push(`clean ${describe(bergerParkerIndex({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(bergerParkerIndex({ name: "main", op: "configure", counts: [12, 8, 30, 44] })));
    lines.push(attempt("direct-garbage", () =>
      trap<BergerParkerIndexSpec, BergerParkerIndexResult>("bergerParkerIndex", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BergerParkerIndexSpec, BergerParkerIndexResult>("bergerParkerIndex", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-counts", () =>
      trap<BergerParkerIndexSpec, BergerParkerIndexResult>("bergerParkerIndex", { name: "other", op: "configure", counts: [] })));
    lines.push(`clean ${describe(bergerParkerIndex({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(bergerParkerIndex({ name: "main", op: "configure", counts: [12, 8, 30, 44] })));
    const g = gate({ question: "finish berger-parker-index?" });
    const status = bergerParkerIndex({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
