// ansari-bradley trap test workflow (PM 2026-12-24x slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  ansariBradley,
  type AnsariBradleyResult,
  type AnsariBradleySpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface AnsariBradleyInput { mode: string; label: string }
export interface AnsariBradleyOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: AnsariBradleyResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: AnsariBradleyInput,
): AnsariBradleyOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(ansariBradley({ name: "main", op: "configure", groupA: [1, 4, 11, 15], groupB: [6, 7, 8, 9, 10], alpha: 0.05 })));
    lines.push(describe(ansariBradley({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(ansariBradley({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(ansariBradley({ name: "main", op: "configure", groupA: [1, 4, 11, 15], groupB: [6, 7, 8, 9, 10], alpha: 0.05 })));
    lines.push(attempt("bad-op", () => ansariBradley({ name: "main", op: "peek" } as unknown as AnsariBradleySpec)));
    lines.push(attempt("reconfigure", () => ansariBradley({ name: "main", op: "configure", groupA: [1, 4, 11, 15], groupB: [6, 7, 8, 9, 10], alpha: 0.05 })));
    lines.push(attempt("query-before-configure", () => ansariBradley({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-groupA", () => ansariBradley({ name: "other", op: "configure", groupA: [1], groupB: [6, 7, 8, 9, 10], alpha: 0.05 } as unknown as AnsariBradleySpec)));
    lines.push(attempt("bad-groupB", () => ansariBradley({ name: "other", op: "configure", groupA: [1, 4, 11, 15], groupB: [6], alpha: 0.05 } as unknown as AnsariBradleySpec)));
    lines.push(attempt("bad-alpha", () => ansariBradley({ name: "other", op: "configure", groupA: [1, 4, 11, 15], groupB: [6, 7, 8, 9, 10], alpha: 2 } as unknown as AnsariBradleySpec)));
    lines.push(attempt("bad-probe", () => ansariBradley({ name: "main", op: "query", probe: 0 } as unknown as AnsariBradleySpec)));
    lines.push(attempt("groupA-on-query", () => ansariBradley({ name: "main", op: "query", groupA: [1, 4, 11, 15], probe: 1 } as unknown as AnsariBradleySpec)));
    lines.push(attempt("secret-name", () => ansariBradley({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => ansariBradley({ name: "main", op: "status", password: "x" } as unknown as AnsariBradleySpec)));
    lines.push(attempt("unknown-field", () => ansariBradley({ name: "main", op: "status", retries: 3 } as unknown as AnsariBradleySpec)));
    lines.push(`clean ${describe(ansariBradley({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(ansariBradley({ name: "main", op: "configure", groupA: [1, 4, 11, 15], groupB: [6, 7, 8, 9, 10], alpha: 0.05 })));
    lines.push(attempt("direct-garbage", () =>
      trap<AnsariBradleySpec, AnsariBradleyResult>("ansariBradley", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<AnsariBradleySpec, AnsariBradleyResult>("ansariBradley", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-alpha", () =>
      trap<AnsariBradleySpec, AnsariBradleyResult>("ansariBradley", { name: "other", op: "configure", groupA: [1, 4, 11, 15], groupB: [6, 7, 8, 9, 10], alpha: 2 })));
    lines.push(`clean ${describe(ansariBradley({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(ansariBradley({ name: "main", op: "configure", groupA: [1, 4, 11, 15], groupB: [6, 7, 8, 9, 10], alpha: 0.05 })));
    const g = gate({ question: "finish ansari-bradley?" });
    const status = ansariBradley({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
