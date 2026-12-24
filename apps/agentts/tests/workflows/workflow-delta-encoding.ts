// delta-encoding trap test workflow (PM
// 2026-12-24d slice 7). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  deltaEncoding,
  type DeltaEncodingResult,
  type DeltaEncodingSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DeltaEncodingInput { mode: string; label: string }
export interface DeltaEncodingOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DeltaEncodingResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DeltaEncodingInput,
): DeltaEncodingOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(deltaEncoding({ name: "main", op: "configure", values: [100, 102, 105, 103, 110, 108, 115] })));
    lines.push(describe(deltaEncoding({ name: "main", op: "query", index: 4 })));
    lines.push(describe(deltaEncoding({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(deltaEncoding({ name: "main", op: "configure", values: [100, 102, 105, 103, 110, 108, 115] })));
    lines.push(attempt("bad-op", () => deltaEncoding({ name: "main", op: "peek" } as unknown as DeltaEncodingSpec)));
    lines.push(attempt("reconfigure", () => deltaEncoding({ name: "main", op: "configure", values: [1, 2] })));
    lines.push(attempt("query-before-configure", () => deltaEncoding({ name: "fresh", op: "query", index: 0 })));
    lines.push(attempt("bad-values", () => deltaEncoding({ name: "other", op: "configure", values: [1.5, 2] })));
    lines.push(attempt("bad-index", () => deltaEncoding({ name: "main", op: "query", index: 99 })));
    lines.push(attempt("values-on-query", () => deltaEncoding({ name: "main", op: "query", values: [1, 2], index: 4 })));
    lines.push(attempt("secret-name", () => deltaEncoding({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => deltaEncoding({ name: "main", op: "status", password: "x" } as unknown as DeltaEncodingSpec)));
    lines.push(attempt("unknown-field", () => deltaEncoding({ name: "main", op: "status", retries: 3 } as unknown as DeltaEncodingSpec)));
    lines.push(`clean ${describe(deltaEncoding({ name: "main", op: "query", index: 4 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(deltaEncoding({ name: "main", op: "configure", values: [100, 102, 105, 103, 110, 108, 115] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DeltaEncodingSpec, DeltaEncodingResult>("deltaEncoding", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DeltaEncodingSpec, DeltaEncodingResult>("deltaEncoding", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-index", () =>
      trap<DeltaEncodingSpec, DeltaEncodingResult>("deltaEncoding", { name: "main", op: "query", index: 99 })));
    lines.push(`clean ${describe(deltaEncoding({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(deltaEncoding({ name: "main", op: "configure", values: [100, 102, 105, 103, 110, 108, 115] })));
    const g = gate({ question: "finish delta-encoding?" });
    const status = deltaEncoding({ name: "main", op: "query", index: 4 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
