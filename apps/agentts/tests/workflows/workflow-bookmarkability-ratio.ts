// bookmarkability-ratio trap test workflow (sequence 2026-12-25bk slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  bookmarkabilityRatio,
  type BookmarkabilityRatioResult,
  type BookmarkabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BookmarkabilityRatioInput { mode: string; label: string }
export interface BookmarkabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BookmarkabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: BookmarkabilityRatioInput,
): BookmarkabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(bookmarkabilityRatio({ name: "main", op: "configure", bookmarkabilityfigures: [640, 1000, 390] })));
    lines.push(describe(bookmarkabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(bookmarkabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(bookmarkabilityRatio({ name: "main", op: "configure", bookmarkabilityfigures: [640, 1000, 390] })));
    lines.push(attempt("bad-op", () => bookmarkabilityRatio({ name: "main", op: "peek" } as unknown as BookmarkabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => bookmarkabilityRatio({ name: "main", op: "configure", bookmarkabilityfigures: [640, 1000, 390] })));
    lines.push(attempt("query-before-configure", () => bookmarkabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-bookmarkabilityfigures", () => bookmarkabilityRatio({ name: "other", op: "configure", bookmarkabilityfigures: [] } as unknown as BookmarkabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => bookmarkabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as BookmarkabilityRatioSpec)));
    lines.push(attempt("bookmarkabilityfigures-on-query", () => bookmarkabilityRatio({ name: "main", op: "query", bookmarkabilityfigures: [640, 1000, 390], probe: 1 } as unknown as BookmarkabilityRatioSpec)));
    lines.push(attempt("secret-name", () => bookmarkabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => bookmarkabilityRatio({ name: "main", op: "status", password: "x" } as unknown as BookmarkabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => bookmarkabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as BookmarkabilityRatioSpec)));
    lines.push(`clean ${describe(bookmarkabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(bookmarkabilityRatio({ name: "main", op: "configure", bookmarkabilityfigures: [640, 1000, 390] })));
    lines.push(attempt("direct-garbage", () =>
      trap<BookmarkabilityRatioSpec, BookmarkabilityRatioResult>("bookmarkabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BookmarkabilityRatioSpec, BookmarkabilityRatioResult>("bookmarkabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-bookmarkabilityfigures", () =>
      trap<BookmarkabilityRatioSpec, BookmarkabilityRatioResult>("bookmarkabilityRatio", { name: "other", op: "configure", bookmarkabilityfigures: [] })));
    lines.push(`clean ${describe(bookmarkabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(bookmarkabilityRatio({ name: "main", op: "configure", bookmarkabilityfigures: [640, 1000, 390] })));
    const g = gate({ question: "finish bookmarkability-ratio?" });
    const status = bookmarkabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
