// tajima-d trap test workflow (sequence 2026-12-25v slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  tajimaD,
  type TajimaDResult,
  type TajimaDSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface TajimaDInput { mode: string; label: string }
export interface TajimaDOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: TajimaDResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: TajimaDInput,
): TajimaDOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(tajimaD({ name: "main", op: "configure", summary: [9, 20, 10] })));
    lines.push(describe(tajimaD({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(tajimaD({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(tajimaD({ name: "main", op: "configure", summary: [9, 20, 10] })));
    lines.push(attempt("bad-op", () => tajimaD({ name: "main", op: "peek" } as unknown as TajimaDSpec)));
    lines.push(attempt("reconfigure", () => tajimaD({ name: "main", op: "configure", summary: [9, 20, 10] })));
    lines.push(attempt("query-before-configure", () => tajimaD({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-summary", () => tajimaD({ name: "other", op: "configure", summary: [] } as unknown as TajimaDSpec)));
    lines.push(attempt("bad-probe", () => tajimaD({ name: "main", op: "query", probe: 0 } as unknown as TajimaDSpec)));
    lines.push(attempt("summary-on-query", () => tajimaD({ name: "main", op: "query", summary: [9, 20, 10], probe: 1 } as unknown as TajimaDSpec)));
    lines.push(attempt("secret-name", () => tajimaD({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => tajimaD({ name: "main", op: "status", password: "x" } as unknown as TajimaDSpec)));
    lines.push(attempt("unknown-field", () => tajimaD({ name: "main", op: "status", retries: 3 } as unknown as TajimaDSpec)));
    lines.push(`clean ${describe(tajimaD({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(tajimaD({ name: "main", op: "configure", summary: [9, 20, 10] })));
    lines.push(attempt("direct-garbage", () =>
      trap<TajimaDSpec, TajimaDResult>("tajimaD", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<TajimaDSpec, TajimaDResult>("tajimaD", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-summary", () =>
      trap<TajimaDSpec, TajimaDResult>("tajimaD", { name: "other", op: "configure", summary: [] })));
    lines.push(`clean ${describe(tajimaD({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(tajimaD({ name: "main", op: "configure", summary: [9, 20, 10] })));
    const g = gate({ question: "finish tajima-d?" });
    const status = tajimaD({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
