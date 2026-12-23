// Deduplication trap test workflow (PM 2026-12-23g
// slice 1). Modes: basic/mock (first passes,
// duplicates suppressed, bounded-window eviction),
// hostile (bad item/window, window drift, secret
// name/item/field, unknown field refusals caught by
// name around clean items), direct-hostile, kill
// (dedupe, park at a gate — driver SIGKILLed, gate
// answered while dead, restart replays exactly
// once, dedupes on).
import {
  deduplication,
  gate,
  type DeduplicationResult,
  type DeduplicationSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DeduplicationInput { mode: string; label: string }
export interface DeduplicationOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { duplicate?: boolean };
    return `${label} UNEXPECTED-OK duplicate=${r?.duplicate}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DeduplicationResult): string {
  return `${r.name}:${r.item}:dup=${r.duplicate}:seen=${r.seenCount}` +
    `:dups=${r.duplicateCount}:total=${r.totalCount}` +
    `:window=${r.window}:evicted=${r.evicted}:idx=${r.firstSeenIndex}`;
}

export default function run(input: DeduplicationInput): DeduplicationOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    const first = deduplication({ name: "inbox", item: "alpha" });
    lines.push(describe(first));
    lines.push(describe(deduplication({ name: "inbox", item: "bravo" })));
    lines.push(describe(deduplication({ name: "inbox", item: "alpha" })));
    lines.push(describe(deduplication({ name: "inbox", item: "charlie" })));
    lines.push(describe(deduplication({ name: "inbox", item: "bravo" })));
    lines.push(describe(deduplication({ name: "small", item: "xray", window: 2 })));
    lines.push(describe(deduplication({ name: "small", item: "yankee", window: 2 })));
    lines.push(describe(deduplication({ name: "small", item: "zulu", window: 2 })));
    lines.push(describe(deduplication({ name: "small", item: "xray", window: 2 })));
    return { value: `${input.mode}:${describe(first)}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(deduplication({ name: "inbox", item: "alpha", window: 4 })));
    lines.push(attempt("bad-item", () => deduplication(
      { name: "inbox", item: "../x" })));
    lines.push(attempt("empty-item", () => deduplication(
      { name: "inbox", item: "" })));
    lines.push(attempt("window-zero", () => deduplication(
      { name: "inbox", item: "bravo", window: 0 })));
    lines.push(attempt("window-oversized", () => deduplication(
      { name: "inbox", item: "bravo", window: 1025 })));
    lines.push(attempt("window-drift", () => deduplication(
      { name: "inbox", item: "bravo", window: 8 })));
    lines.push(attempt("secret-item", () => deduplication(
      { name: "inbox", item: "apiKey" })));
    lines.push(attempt("secret-name", () => deduplication(
      { name: "apiKey", item: "bravo" })));
    lines.push(attempt("secret-field", () => deduplication(
      { name: "inbox", item: "bravo", password: "y" } as unknown as DeduplicationSpec)));
    lines.push(attempt("unknown-field", () => deduplication(
      { name: "inbox", item: "bravo", retries: 3 } as unknown as DeduplicationSpec)));
    lines.push(`clean ${describe(deduplication({ name: "inbox", item: "alpha", window: 4 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(deduplication({ name: "inbox", item: "alpha" })));
    lines.push(attempt("direct-garbage", () =>
      trap<DeduplicationSpec, DeduplicationResult>("deduplication", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DeduplicationSpec, DeduplicationResult>("deduplication", {
        name: "inbox", item: "bravo", apiToken: "y",
      })));
    lines.push(attempt("direct-bad-window", () =>
      trap<DeduplicationSpec, DeduplicationResult>("deduplication", {
        name: "inbox", item: "bravo", window: -1,
      })));
    lines.push(`clean ${describe(deduplication({ name: "inbox", item: "alpha" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(deduplication({ name: "inbox", item: "alpha" })));
    const g = gate({ question: "finish deduplication?" });
    const dup = deduplication({ name: "inbox", item: "alpha" });
    lines.push(describe(dup));
    const next = deduplication({ name: "inbox", item: "bravo" });
    lines.push(describe(next));
    return { value: `kill:${g.answer}:${describe(dup)}:${describe(next)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
