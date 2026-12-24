// kmp trap test workflow (PM
// 2026-12-23q slice 3). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  kmp,
  type KmpResult,
  type KmpSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface KmpInput { mode: string; label: string }
export interface KmpOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: KmpResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:patterns=${r.patterns.join(";") || "-"}:scans=${r.scans.join(";") || "-"}`;
}

export default function run(
  input: KmpInput,
): KmpOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(kmp({ name: "finder", op: "configure", pattern: "abab" })));
    lines.push(describe(kmp({ name: "finder", op: "scan", text: "ababab" })));
    lines.push(describe(kmp({ name: "finder", op: "scan", text: "xyz" })));
    lines.push(describe(kmp({ name: "finder", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(kmp({ name: "finder", op: "configure", pattern: "abab" })));
    lines.push(attempt("bad-op", () => kmp({ name: "finder", op: "peek" } as unknown as KmpSpec)));
    lines.push(attempt("reconfigure", () => kmp({ name: "finder", op: "configure", pattern: "xy" })));
    lines.push(attempt("scan-before-configure", () => kmp({ name: "fresh", op: "scan", text: "abab" })));
    lines.push(attempt("empty-pattern", () => kmp({ name: "other", op: "configure", pattern: "" })));
    lines.push(attempt("bad-text", () => kmp({ name: "finder", op: "scan", text: "a b!" })));
    lines.push(attempt("text-on-configure", () => kmp({ name: "other", op: "configure", pattern: "ab", text: "ab" })));
    lines.push(attempt("secret-name", () => kmp({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => kmp({ name: "finder", op: "status", password: "x" } as unknown as KmpSpec)));
    lines.push(attempt("unknown-field", () => kmp({ name: "finder", op: "status", retries: 3 } as unknown as KmpSpec)));
    lines.push(`clean ${describe(kmp({ name: "finder", op: "scan", text: "ababab" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(kmp({ name: "finder", op: "configure", pattern: "abab" })));
    lines.push(attempt("direct-garbage", () =>
      trap<KmpSpec, KmpResult>("kmp", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<KmpSpec, KmpResult>("kmp", { name: "finder", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-text-garbage", () =>
      trap<KmpSpec, KmpResult>("kmp", { name: "finder", op: "scan", text: 42 })));
    lines.push(`clean ${describe(kmp({ name: "finder", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(kmp({ name: "finder", op: "configure", pattern: "abab" })));
    const g = gate({ question: "finish kmp?" });
    const status = kmp({ name: "finder", op: "scan", text: "ababab" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
