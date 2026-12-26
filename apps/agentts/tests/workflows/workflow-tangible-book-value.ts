// tangible-book-value trap test workflow (sequence 2026-12-25ah slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  tangibleBookValue,
  type TangibleBookValueResult,
  type TangibleBookValueSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface TangibleBookValueInput { mode: string; label: string }
export interface TangibleBookValueOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: TangibleBookValueResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: TangibleBookValueInput,
): TangibleBookValueOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(tangibleBookValue({ name: "main", op: "configure", tangiblefigures: [500, 100, 50] })));
    lines.push(describe(tangibleBookValue({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(tangibleBookValue({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(tangibleBookValue({ name: "main", op: "configure", tangiblefigures: [500, 100, 50] })));
    lines.push(attempt("bad-op", () => tangibleBookValue({ name: "main", op: "peek" } as unknown as TangibleBookValueSpec)));
    lines.push(attempt("reconfigure", () => tangibleBookValue({ name: "main", op: "configure", tangiblefigures: [500, 100, 50] })));
    lines.push(attempt("query-before-configure", () => tangibleBookValue({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-tangiblefigures", () => tangibleBookValue({ name: "other", op: "configure", tangiblefigures: [] } as unknown as TangibleBookValueSpec)));
    lines.push(attempt("bad-probe", () => tangibleBookValue({ name: "main", op: "query", probe: 0 } as unknown as TangibleBookValueSpec)));
    lines.push(attempt("tangiblefigures-on-query", () => tangibleBookValue({ name: "main", op: "query", tangiblefigures: [500, 100, 50], probe: 1 } as unknown as TangibleBookValueSpec)));
    lines.push(attempt("secret-name", () => tangibleBookValue({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => tangibleBookValue({ name: "main", op: "status", password: "x" } as unknown as TangibleBookValueSpec)));
    lines.push(attempt("unknown-field", () => tangibleBookValue({ name: "main", op: "status", retries: 3 } as unknown as TangibleBookValueSpec)));
    lines.push(`clean ${describe(tangibleBookValue({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(tangibleBookValue({ name: "main", op: "configure", tangiblefigures: [500, 100, 50] })));
    lines.push(attempt("direct-garbage", () =>
      trap<TangibleBookValueSpec, TangibleBookValueResult>("tangibleBookValue", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<TangibleBookValueSpec, TangibleBookValueResult>("tangibleBookValue", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-tangiblefigures", () =>
      trap<TangibleBookValueSpec, TangibleBookValueResult>("tangibleBookValue", { name: "other", op: "configure", tangiblefigures: [] })));
    lines.push(`clean ${describe(tangibleBookValue({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(tangibleBookValue({ name: "main", op: "configure", tangiblefigures: [500, 100, 50] })));
    const g = gate({ question: "finish tangible-book-value?" });
    const status = tangibleBookValue({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
