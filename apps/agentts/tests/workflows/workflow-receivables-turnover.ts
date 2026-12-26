// receivables-turnover trap test workflow (sequence 2026-12-25af slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  receivablesTurnover,
  type ReceivablesTurnoverResult,
  type ReceivablesTurnoverSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ReceivablesTurnoverInput { mode: string; label: string }
export interface ReceivablesTurnoverOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ReceivablesTurnoverResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ReceivablesTurnoverInput,
): ReceivablesTurnoverOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(receivablesTurnover({ name: "main", op: "configure", creditfigures: [360, 90, 45] })));
    lines.push(describe(receivablesTurnover({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(receivablesTurnover({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(receivablesTurnover({ name: "main", op: "configure", creditfigures: [360, 90, 45] })));
    lines.push(attempt("bad-op", () => receivablesTurnover({ name: "main", op: "peek" } as unknown as ReceivablesTurnoverSpec)));
    lines.push(attempt("reconfigure", () => receivablesTurnover({ name: "main", op: "configure", creditfigures: [360, 90, 45] })));
    lines.push(attempt("query-before-configure", () => receivablesTurnover({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-creditfigures", () => receivablesTurnover({ name: "other", op: "configure", creditfigures: [] } as unknown as ReceivablesTurnoverSpec)));
    lines.push(attempt("bad-probe", () => receivablesTurnover({ name: "main", op: "query", probe: 0 } as unknown as ReceivablesTurnoverSpec)));
    lines.push(attempt("creditfigures-on-query", () => receivablesTurnover({ name: "main", op: "query", creditfigures: [360, 90, 45], probe: 1 } as unknown as ReceivablesTurnoverSpec)));
    lines.push(attempt("secret-name", () => receivablesTurnover({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => receivablesTurnover({ name: "main", op: "status", password: "x" } as unknown as ReceivablesTurnoverSpec)));
    lines.push(attempt("unknown-field", () => receivablesTurnover({ name: "main", op: "status", retries: 3 } as unknown as ReceivablesTurnoverSpec)));
    lines.push(`clean ${describe(receivablesTurnover({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(receivablesTurnover({ name: "main", op: "configure", creditfigures: [360, 90, 45] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ReceivablesTurnoverSpec, ReceivablesTurnoverResult>("receivablesTurnover", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ReceivablesTurnoverSpec, ReceivablesTurnoverResult>("receivablesTurnover", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-creditfigures", () =>
      trap<ReceivablesTurnoverSpec, ReceivablesTurnoverResult>("receivablesTurnover", { name: "other", op: "configure", creditfigures: [] })));
    lines.push(`clean ${describe(receivablesTurnover({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(receivablesTurnover({ name: "main", op: "configure", creditfigures: [360, 90, 45] })));
    const g = gate({ question: "finish receivables-turnover?" });
    const status = receivablesTurnover({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
