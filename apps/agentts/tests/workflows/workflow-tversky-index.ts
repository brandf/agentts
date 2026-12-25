// tversky-index trap test workflow (PM 2026-12-25m slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  tverskyIndex,
  type TverskyIndexResult,
  type TverskyIndexSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface TverskyIndexInput { mode: string; label: string }
export interface TverskyIndexOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: TverskyIndexResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: TverskyIndexInput,
): TverskyIndexOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(tverskyIndex({ name: "main", op: "configure", firstset: [1, 2, 3, 4, 5], secondset: [4, 5, 6, 7], alpha: 0.5, beta: 1 })));
    lines.push(describe(tverskyIndex({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(tverskyIndex({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(tverskyIndex({ name: "main", op: "configure", firstset: [1, 2, 3, 4, 5], secondset: [4, 5, 6, 7], alpha: 0.5, beta: 1 })));
    lines.push(attempt("bad-op", () => tverskyIndex({ name: "main", op: "peek" } as unknown as TverskyIndexSpec)));
    lines.push(attempt("reconfigure", () => tverskyIndex({ name: "main", op: "configure", firstset: [1, 2, 3, 4, 5], secondset: [4, 5, 6, 7], alpha: 0.5, beta: 1 })));
    lines.push(attempt("query-before-configure", () => tverskyIndex({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-firstset", () => tverskyIndex({ name: "other", op: "configure", firstset: [], secondset: [4, 5, 6, 7], alpha: 0.5, beta: 1 } as unknown as TverskyIndexSpec)));
    lines.push(attempt("bad-secondset", () => tverskyIndex({ name: "other", op: "configure", firstset: [1, 2, 3, 4, 5], secondset: [], alpha: 0.5, beta: 1 } as unknown as TverskyIndexSpec)));
    lines.push(attempt("bad-alpha", () => tverskyIndex({ name: "other", op: "configure", firstset: [1, 2, 3, 4, 5], secondset: [4, 5, 6, 7], alpha: 3, beta: 1 } as unknown as TverskyIndexSpec)));
    lines.push(attempt("bad-beta", () => tverskyIndex({ name: "other", op: "configure", firstset: [1, 2, 3, 4, 5], secondset: [4, 5, 6, 7], alpha: 0.5, beta: 3 } as unknown as TverskyIndexSpec)));
    lines.push(attempt("bad-probe", () => tverskyIndex({ name: "main", op: "query", probe: 0 } as unknown as TverskyIndexSpec)));
    lines.push(attempt("firstset-on-query", () => tverskyIndex({ name: "main", op: "query", firstset: [1, 2, 3, 4, 5], probe: 1 } as unknown as TverskyIndexSpec)));
    lines.push(attempt("secret-name", () => tverskyIndex({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => tverskyIndex({ name: "main", op: "status", password: "x" } as unknown as TverskyIndexSpec)));
    lines.push(attempt("unknown-field", () => tverskyIndex({ name: "main", op: "status", retries: 3 } as unknown as TverskyIndexSpec)));
    lines.push(`clean ${describe(tverskyIndex({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(tverskyIndex({ name: "main", op: "configure", firstset: [1, 2, 3, 4, 5], secondset: [4, 5, 6, 7], alpha: 0.5, beta: 1 })));
    lines.push(attempt("direct-garbage", () =>
      trap<TverskyIndexSpec, TverskyIndexResult>("tverskyIndex", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<TverskyIndexSpec, TverskyIndexResult>("tverskyIndex", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-beta", () =>
      trap<TverskyIndexSpec, TverskyIndexResult>("tverskyIndex", { name: "other", op: "configure", firstset: [1, 2, 3, 4, 5], secondset: [4, 5, 6, 7], alpha: 0.5, beta: 3 })));
    lines.push(`clean ${describe(tverskyIndex({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(tverskyIndex({ name: "main", op: "configure", firstset: [1, 2, 3, 4, 5], secondset: [4, 5, 6, 7], alpha: 0.5, beta: 1 })));
    const g = gate({ question: "finish tversky-index?" });
    const status = tverskyIndex({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
