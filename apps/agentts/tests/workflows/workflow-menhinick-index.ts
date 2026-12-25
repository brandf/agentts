// menhinick-index trap test workflow (PM 2026-12-25o slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  menhinickIndex,
  type MenhinickIndexResult,
  type MenhinickIndexSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface MenhinickIndexInput { mode: string; label: string }
export interface MenhinickIndexOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: MenhinickIndexResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: MenhinickIndexInput,
): MenhinickIndexOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(menhinickIndex({ name: "main", op: "configure", counts: [5, 15, 25, 35, 20] })));
    lines.push(describe(menhinickIndex({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(menhinickIndex({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(menhinickIndex({ name: "main", op: "configure", counts: [5, 15, 25, 35, 20] })));
    lines.push(attempt("bad-op", () => menhinickIndex({ name: "main", op: "peek" } as unknown as MenhinickIndexSpec)));
    lines.push(attempt("reconfigure", () => menhinickIndex({ name: "main", op: "configure", counts: [5, 15, 25, 35, 20] })));
    lines.push(attempt("query-before-configure", () => menhinickIndex({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-counts", () => menhinickIndex({ name: "other", op: "configure", counts: [] } as unknown as MenhinickIndexSpec)));
    lines.push(attempt("bad-probe", () => menhinickIndex({ name: "main", op: "query", probe: 0 } as unknown as MenhinickIndexSpec)));
    lines.push(attempt("counts-on-query", () => menhinickIndex({ name: "main", op: "query", counts: [5, 15, 25, 35, 20], probe: 1 } as unknown as MenhinickIndexSpec)));
    lines.push(attempt("secret-name", () => menhinickIndex({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => menhinickIndex({ name: "main", op: "status", password: "x" } as unknown as MenhinickIndexSpec)));
    lines.push(attempt("unknown-field", () => menhinickIndex({ name: "main", op: "status", retries: 3 } as unknown as MenhinickIndexSpec)));
    lines.push(`clean ${describe(menhinickIndex({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(menhinickIndex({ name: "main", op: "configure", counts: [5, 15, 25, 35, 20] })));
    lines.push(attempt("direct-garbage", () =>
      trap<MenhinickIndexSpec, MenhinickIndexResult>("menhinickIndex", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<MenhinickIndexSpec, MenhinickIndexResult>("menhinickIndex", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-counts", () =>
      trap<MenhinickIndexSpec, MenhinickIndexResult>("menhinickIndex", { name: "other", op: "configure", counts: [] })));
    lines.push(`clean ${describe(menhinickIndex({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(menhinickIndex({ name: "main", op: "configure", counts: [5, 15, 25, 35, 20] })));
    const g = gate({ question: "finish menhinick-index?" });
    const status = menhinickIndex({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
