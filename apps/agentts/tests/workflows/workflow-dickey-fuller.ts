// dickey-fuller trap test workflow (PM 2026-12-24x slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  dickeyFuller,
  type DickeyFullerResult,
  type DickeyFullerSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DickeyFullerInput { mode: string; label: string }
export interface DickeyFullerOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DickeyFullerResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DickeyFullerInput,
): DickeyFullerOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(dickeyFuller({ name: "main", op: "configure", values: [10, 9, 9.5, 8.5, 9, 8, 8.5, 7.5, 8, 7, 7.5, 7] })));
    lines.push(describe(dickeyFuller({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(dickeyFuller({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(dickeyFuller({ name: "main", op: "configure", values: [10, 9, 9.5, 8.5, 9, 8, 8.5, 7.5, 8, 7, 7.5, 7] })));
    lines.push(attempt("bad-op", () => dickeyFuller({ name: "main", op: "peek" } as unknown as DickeyFullerSpec)));
    lines.push(attempt("reconfigure", () => dickeyFuller({ name: "main", op: "configure", values: [10, 9, 9.5, 8.5, 9, 8, 8.5, 7.5, 8, 7, 7.5, 7] })));
    lines.push(attempt("query-before-configure", () => dickeyFuller({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-values", () => dickeyFuller({ name: "other", op: "configure", values: [1, 2] } as unknown as DickeyFullerSpec)));
    lines.push(attempt("bad-probe", () => dickeyFuller({ name: "main", op: "query", probe: 0 } as unknown as DickeyFullerSpec)));
    lines.push(attempt("values-on-query", () => dickeyFuller({ name: "main", op: "query", values: [10, 9, 9.5, 8.5, 9, 8, 8.5, 7.5, 8, 7, 7.5, 7], probe: 1 } as unknown as DickeyFullerSpec)));
    lines.push(attempt("secret-name", () => dickeyFuller({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => dickeyFuller({ name: "main", op: "status", password: "x" } as unknown as DickeyFullerSpec)));
    lines.push(attempt("unknown-field", () => dickeyFuller({ name: "main", op: "status", retries: 3 } as unknown as DickeyFullerSpec)));
    lines.push(`clean ${describe(dickeyFuller({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(dickeyFuller({ name: "main", op: "configure", values: [10, 9, 9.5, 8.5, 9, 8, 8.5, 7.5, 8, 7, 7.5, 7] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DickeyFullerSpec, DickeyFullerResult>("dickeyFuller", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DickeyFullerSpec, DickeyFullerResult>("dickeyFuller", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-values", () =>
      trap<DickeyFullerSpec, DickeyFullerResult>("dickeyFuller", { name: "other", op: "configure", values: [1, 2] })));
    lines.push(`clean ${describe(dickeyFuller({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(dickeyFuller({ name: "main", op: "configure", values: [10, 9, 9.5, 8.5, 9, 8, 8.5, 7.5, 8, 7, 7.5, 7] })));
    const g = gate({ question: "finish dickey-fuller?" });
    const status = dickeyFuller({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
