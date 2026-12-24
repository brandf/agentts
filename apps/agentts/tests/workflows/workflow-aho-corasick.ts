// aho-corasick trap test workflow (PM
// 2026-12-23o slice 3). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  ahoCorasick,
  gate,
  type AhoCorasickResult,
  type AhoCorasickSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface AhoCorasickInput { mode: string; label: string }
export interface AhoCorasickOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: AhoCorasickResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:patterns=${r.patterns.join(",") || "-"}`;
}

export default function run(
  input: AhoCorasickInput,
): AhoCorasickOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(ahoCorasick({ name: "shared", op: "addPattern", pattern: "he" })));
    lines.push(describe(ahoCorasick({ name: "shared", op: "addPattern", pattern: "she" })));
    lines.push(describe(ahoCorasick({ name: "shared", op: "addPattern", pattern: "hers" })));
    lines.push(describe(ahoCorasick({ name: "shared", op: "addPattern", pattern: "his" })));
    lines.push(describe(ahoCorasick({ name: "shared", op: "scan", text: "ushers" })));
    lines.push(describe(ahoCorasick({ name: "shared", op: "scan", text: "he said she sells" })));
    lines.push(describe(ahoCorasick({ name: "shared", op: "status", pattern: "hers" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(ahoCorasick({ name: "shared", op: "addPattern", pattern: "she" })));
    lines.push(attempt("bad-op", () => ahoCorasick({ name: "shared", op: "peek" } as unknown as AhoCorasickSpec)));
    lines.push(attempt("duplicate-pattern", () => ahoCorasick({ name: "shared", op: "addPattern", pattern: "she" })));
    lines.push(attempt("empty-pattern", () => ahoCorasick({ name: "shared", op: "addPattern", pattern: "" })));
    lines.push(attempt("bad-pattern", () => ahoCorasick({ name: "shared", op: "addPattern", pattern: "She!" })));
    lines.push(attempt("empty-text", () => ahoCorasick({ name: "shared", op: "scan", text: "" })));
    lines.push(attempt("unknown-pattern", () => ahoCorasick({ name: "shared", op: "status", pattern: "ghost" })));
    lines.push(attempt("text-on-add", () => ahoCorasick({ name: "shared", op: "addPattern", pattern: "he", text: "ushers" })));
    lines.push(attempt("secret-name", () => ahoCorasick({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => ahoCorasick({ name: "shared", op: "status", password: "x" } as unknown as AhoCorasickSpec)));
    lines.push(attempt("unknown-field", () => ahoCorasick({ name: "shared", op: "status", retries: 3 } as unknown as AhoCorasickSpec)));
    lines.push(`clean ${describe(ahoCorasick({ name: "shared", op: "scan", text: "ushers" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(ahoCorasick({ name: "shared", op: "addPattern", pattern: "she" })));
    lines.push(attempt("direct-garbage", () =>
      trap<AhoCorasickSpec, AhoCorasickResult>("ahoCorasick", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<AhoCorasickSpec, AhoCorasickResult>("ahoCorasick", { name: "shared", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-pattern-garbage", () =>
      trap<AhoCorasickSpec, AhoCorasickResult>("ahoCorasick", { name: "shared", op: "addPattern", pattern: 7 })));
    lines.push(`clean ${describe(ahoCorasick({ name: "shared", op: "scan", text: "she" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(ahoCorasick({ name: "shared", op: "addPattern", pattern: "she" })));
    const g = gate({ question: "finish aho-corasick?" });
    lines.push(describe(ahoCorasick({ name: "shared", op: "addPattern", pattern: "he" })));
    const status = ahoCorasick({ name: "shared", op: "scan", text: "ushers" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
