// book-value-per-share trap test workflow (sequence 2026-12-25ah slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  bookValuePerShare,
  type BookValuePerShareResult,
  type BookValuePerShareSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BookValuePerShareInput { mode: string; label: string }
export interface BookValuePerShareOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BookValuePerShareResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: BookValuePerShareInput,
): BookValuePerShareOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(bookValuePerShare({ name: "main", op: "configure", equityfigures: [480, 120, 240] })));
    lines.push(describe(bookValuePerShare({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(bookValuePerShare({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(bookValuePerShare({ name: "main", op: "configure", equityfigures: [480, 120, 240] })));
    lines.push(attempt("bad-op", () => bookValuePerShare({ name: "main", op: "peek" } as unknown as BookValuePerShareSpec)));
    lines.push(attempt("reconfigure", () => bookValuePerShare({ name: "main", op: "configure", equityfigures: [480, 120, 240] })));
    lines.push(attempt("query-before-configure", () => bookValuePerShare({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-equityfigures", () => bookValuePerShare({ name: "other", op: "configure", equityfigures: [] } as unknown as BookValuePerShareSpec)));
    lines.push(attempt("bad-probe", () => bookValuePerShare({ name: "main", op: "query", probe: 0 } as unknown as BookValuePerShareSpec)));
    lines.push(attempt("equityfigures-on-query", () => bookValuePerShare({ name: "main", op: "query", equityfigures: [480, 120, 240], probe: 1 } as unknown as BookValuePerShareSpec)));
    lines.push(attempt("secret-name", () => bookValuePerShare({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => bookValuePerShare({ name: "main", op: "status", password: "x" } as unknown as BookValuePerShareSpec)));
    lines.push(attempt("unknown-field", () => bookValuePerShare({ name: "main", op: "status", retries: 3 } as unknown as BookValuePerShareSpec)));
    lines.push(`clean ${describe(bookValuePerShare({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(bookValuePerShare({ name: "main", op: "configure", equityfigures: [480, 120, 240] })));
    lines.push(attempt("direct-garbage", () =>
      trap<BookValuePerShareSpec, BookValuePerShareResult>("bookValuePerShare", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BookValuePerShareSpec, BookValuePerShareResult>("bookValuePerShare", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-equityfigures", () =>
      trap<BookValuePerShareSpec, BookValuePerShareResult>("bookValuePerShare", { name: "other", op: "configure", equityfigures: [] })));
    lines.push(`clean ${describe(bookValuePerShare({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(bookValuePerShare({ name: "main", op: "configure", equityfigures: [480, 120, 240] })));
    const g = gate({ question: "finish book-value-per-share?" });
    const status = bookValuePerShare({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
