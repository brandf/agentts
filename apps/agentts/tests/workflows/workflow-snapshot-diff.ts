// Snapshot-diff trap test workflow (PM
// 2026-12-23i slice 2). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  snapshotDiff,
  type SnapshotDiffResult,
  type SnapshotDiffSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SnapshotDiffInput { mode: string; label: string }
export interface SnapshotDiffOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SnapshotDiffResult): string {
  return `${r.name}:${r.op}:${r.status}:snapshot=${r.snapshot}` +
    `:against=${r.against}:added=[${r.added.join(",")}]` +
    `:removed=[${r.removed.join(",")}]` +
    `:changed=[${r.changed.join(",")}]` +
    `:snapshots=[${r.snapshots.join(",")}]`;
}

export default function run(
  input: SnapshotDiffInput,
): SnapshotDiffOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    const first = snapshotDiff({ name: "config", op: "capture",
      snapshot: "base", state: { a: 1, b: 2, c: 3 } });
    lines.push(describe(first));
    lines.push(describe(snapshotDiff({ name: "config", op: "capture",
      snapshot: "next", state: { a: 1, b: 20, d: 4 } })));
    lines.push(describe(snapshotDiff({ name: "config", op: "diff",
      snapshot: "next", against: "base" })));
    lines.push(describe(snapshotDiff({ name: "config", op: "status" })));
    return { value: `${input.mode}:${describe(first)}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(snapshotDiff({ name: "config", op: "capture",
      snapshot: "base", state: { a: 1, b: 2, c: 3 } })));
    lines.push(describe(snapshotDiff({ name: "config", op: "capture",
      snapshot: "next", state: { a: 1, b: 20, d: 4 } })));
    lines.push(attempt("bad-op", () => snapshotDiff(
      { name: "config", op: "peek" } as unknown as SnapshotDiffSpec)));
    lines.push(attempt("unknown-snapshot", () => snapshotDiff(
      { name: "config", op: "diff", snapshot: "ghost", against: "base" })));
    lines.push(attempt("unknown-against", () => snapshotDiff(
      { name: "config", op: "diff", snapshot: "next", against: "ghost" })));
    lines.push(attempt("capture-drift", () => snapshotDiff(
      { name: "config", op: "capture", snapshot: "base",
        state: { a: 9 } })));
    lines.push(attempt("secret-in-state", () => snapshotDiff(
      { name: "config", op: "capture", snapshot: "s2",
        state: { apiToken: "y" } })));
    lines.push(attempt("secret-name", () => snapshotDiff(
      { name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => snapshotDiff(
      { name: "config", op: "status",
        password: "x" } as unknown as SnapshotDiffSpec)));
    lines.push(attempt("unknown-field", () => snapshotDiff(
      { name: "config", op: "status",
        retries: 3 } as unknown as SnapshotDiffSpec)));
    lines.push(attempt("state-on-diff", () => snapshotDiff(
      { name: "config", op: "diff", snapshot: "next", against: "base",
        state: { a: 1 } })));
    lines.push(`clean ${describe(snapshotDiff(
      { name: "config", op: "diff", snapshot: "next", against: "base" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(snapshotDiff({ name: "config", op: "capture",
      snapshot: "base", state: { a: 1 } })));
    lines.push(attempt("direct-garbage", () =>
      trap<SnapshotDiffSpec, SnapshotDiffResult>("snapshotDiff", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SnapshotDiffSpec, SnapshotDiffResult>("snapshotDiff", {
        name: "config", op: "status", apiToken: "y",
      })));
    lines.push(attempt("direct-unknown", () =>
      trap<SnapshotDiffSpec, SnapshotDiffResult>("snapshotDiff", {
        name: "config", op: "diff", snapshot: "base", against: "ghost",
      })));
    lines.push(`clean ${describe(snapshotDiff(
      { name: "config", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(snapshotDiff({ name: "config", op: "capture",
      snapshot: "base", state: { a: 1, b: 2, c: 3 } })));
    const g = gate({ question: "finish snapshot-diff?" });
    lines.push(describe(snapshotDiff({ name: "config", op: "capture",
      snapshot: "next", state: { a: 1, b: 20, d: 4 } })));
    lines.push(describe(snapshotDiff({ name: "config", op: "diff",
      snapshot: "next", against: "base" })));
    const status = snapshotDiff({ name: "config", op: "status" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
