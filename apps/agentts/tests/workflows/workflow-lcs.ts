// lcs trap test workflow (PM
// 2026-12-23q slice 4). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  lcs,
  type LcsResult,
  type LcsSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface LcsInput { mode: string; label: string }
export interface LcsOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: LcsResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:pair=${r.pair.join(";") || "-"}:results=${r.results.join(";") || "-"}`;
}

export default function run(
  input: LcsInput,
): LcsOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(lcs({ name: "spine", op: "configure", first: "abcde", second: "ace" })));
    lines.push(describe(lcs({ name: "spine", op: "compute" })));
    lines.push(describe(lcs({ name: "spine", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(lcs({ name: "spine", op: "configure", first: "abcde", second: "ace" })));
    lines.push(attempt("bad-op", () => lcs({ name: "spine", op: "peek" } as unknown as LcsSpec)));
    lines.push(attempt("reconfigure", () => lcs({ name: "spine", op: "configure", first: "ab", second: "ba" })));
    lines.push(attempt("compute-before-configure", () => lcs({ name: "fresh", op: "compute" })));
    lines.push(attempt("empty-first", () => lcs({ name: "other", op: "configure", first: "", second: "ace" })));
    lines.push(attempt("bad-second", () => lcs({ name: "other", op: "configure", first: "abc", second: "a c" })));
    lines.push(attempt("first-on-compute", () => lcs({ name: "spine", op: "compute", first: "abc" })));
    lines.push(attempt("secret-name", () => lcs({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => lcs({ name: "spine", op: "status", password: "x" } as unknown as LcsSpec)));
    lines.push(attempt("unknown-field", () => lcs({ name: "spine", op: "status", retries: 3 } as unknown as LcsSpec)));
    lines.push(`clean ${describe(lcs({ name: "spine", op: "compute" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(lcs({ name: "spine", op: "configure", first: "abcde", second: "ace" })));
    lines.push(attempt("direct-garbage", () =>
      trap<LcsSpec, LcsResult>("lcs", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<LcsSpec, LcsResult>("lcs", { name: "spine", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-first-garbage", () =>
      trap<LcsSpec, LcsResult>("lcs", { name: "other", op: "configure", first: 42, second: "ace" })));
    lines.push(`clean ${describe(lcs({ name: "spine", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(lcs({ name: "spine", op: "configure", first: "abcde", second: "ace" })));
    const g = gate({ question: "finish lcs?" });
    const status = lcs({ name: "spine", op: "compute" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
