// Diff trap test workflow (PM 2026-12-23f slice 5).
// Modes: basic/mock (nested object/array diff with
// added/removed/changed exact, identical diff,
// root type-change), hostile (oversized input,
// changes over maxChanges, missing side, bad
// maxChanges, secret key/name/field, unknown-field
// refusals caught by name around a clean diff),
// direct-hostile, kill (diff, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays the diff exactly once, diffs on).
import {
  diff,
  gate,
  type DiffResult,
  type DiffSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DiffInput { mode: string; label: string }
export interface DiffOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { total?: number };
    return `${label} UNEXPECTED-OK total=${r?.total}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DiffResult): string {
  const cs = r.changes
    .map((c) => `${c.kind} ${c.path}:${JSON.stringify(c.before)}->${JSON.stringify(c.after)}`)
    .join(";");
  return `${r.name}:total=${r.total}:+${r.added}/-${r.removed}/~${r.changed}` +
    `:identical=${r.identical}:[${cs}]`;
}
const BEFORE = {
  user: { name: "alice", age: 30, tags: ["a", "b"] },
  gone: true, count: 1,
};
const AFTER = {
  user: { name: "alice", age: 31, tags: ["a", "c", "d"] },
  fresh: { nested: [1] }, count: "one",
};

export default function run(input: DiffInput): DiffOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    const main = diff({ name: "cfg", before: BEFORE, after: AFTER });
    lines.push(describe(main));
    lines.push(describe(diff({
      name: "cfg", before: BEFORE, after: BEFORE,
    })));
    lines.push(describe(diff({
      name: "cfg", before: { a: 1 }, after: [1, 2],
    })));
    lines.push(describe(diff({
      name: "cfg", before: [1, 2, 3], after: [1],
    })));
    return { value: `${input.mode}:${describe(main)}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(diff({ name: "cfg", before: BEFORE, after: AFTER })));
    lines.push(attempt("oversized-input", () => diff({
      name: "cfg", before: { blob: "x".repeat(70_000) }, after: {},
    })));
    lines.push(attempt("too-many-changes", () => diff({
      name: "cfg", maxChanges: 2,
      before: { a: 1, b: 2, c: 3 }, after: { a: 9, b: 9, c: 9 },
    })));
    lines.push(attempt("missing-after", () => diff(
      { name: "cfg", before: {} } as unknown as DiffSpec)));
    lines.push(attempt("bad-max-changes", () => diff(
      { name: "cfg", before: {}, after: {}, maxChanges: 0 })));
    lines.push(attempt("secret-key-before", () => diff({
      name: "cfg", before: { apiKey: "y" }, after: {},
    })));
    lines.push(attempt("secret-key-after", () => diff({
      name: "cfg", before: {}, after: { nested: { password: "y" } },
    })));
    lines.push(attempt("secret-name", () => diff(
      { name: "apiKey", before: {}, after: {} })));
    lines.push(attempt("secret-field", () => diff({
      name: "cfg", before: {}, after: {}, password: "y",
    } as unknown as DiffSpec)));
    lines.push(attempt("unknown-field", () => diff({
      name: "cfg", before: {}, after: {}, retries: 3,
    } as unknown as DiffSpec)));
    const clean = diff({ name: "cfg", before: { a: 1 }, after: { a: 2 } });
    lines.push(`clean ${describe(clean)}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(diff({ name: "cfg", before: BEFORE, after: AFTER })));
    lines.push(attempt("direct-garbage", () =>
      trap<DiffSpec, DiffResult>("diff", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DiffSpec, DiffResult>("diff", {
        name: "cfg", before: {}, after: {}, apiToken: "y",
      })));
    lines.push(attempt("direct-oversized", () =>
      trap<DiffSpec, DiffResult>("diff", {
        name: "cfg", maxChanges: 1,
        before: { a: 1, b: 2 }, after: { a: 9, b: 9 },
      })));
    const clean = diff({ name: "cfg", before: { a: 1 }, after: { a: 2 } });
    lines.push(`clean ${describe(clean)}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(diff({ name: "cfg", before: BEFORE, after: AFTER })));
    const g = gate({ question: "finish diff?" });
    const next = diff({ name: "cfg", before: { a: 1 }, after: { a: 2, b: 3 } });
    lines.push(describe(next));
    return { value: `kill:${g.answer}:${describe(next)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
