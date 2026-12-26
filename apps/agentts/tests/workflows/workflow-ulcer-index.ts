// ulcer-index trap test workflow (sequence 2026-12-25ab slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  ulcerIndex,
  type UlcerIndexResult,
  type UlcerIndexSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface UlcerIndexInput { mode: string; label: string }
export interface UlcerIndexOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: UlcerIndexResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: UlcerIndexInput,
): UlcerIndexOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(ulcerIndex({ name: "main", op: "configure", depths: [10, 20] })));
    lines.push(describe(ulcerIndex({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(ulcerIndex({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(ulcerIndex({ name: "main", op: "configure", depths: [10, 20] })));
    lines.push(attempt("bad-op", () => ulcerIndex({ name: "main", op: "peek" } as unknown as UlcerIndexSpec)));
    lines.push(attempt("reconfigure", () => ulcerIndex({ name: "main", op: "configure", depths: [10, 20] })));
    lines.push(attempt("query-before-configure", () => ulcerIndex({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-depths", () => ulcerIndex({ name: "other", op: "configure", depths: [] } as unknown as UlcerIndexSpec)));
    lines.push(attempt("bad-probe", () => ulcerIndex({ name: "main", op: "query", probe: 0 } as unknown as UlcerIndexSpec)));
    lines.push(attempt("depths-on-query", () => ulcerIndex({ name: "main", op: "query", depths: [10, 20], probe: 1 } as unknown as UlcerIndexSpec)));
    lines.push(attempt("secret-name", () => ulcerIndex({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => ulcerIndex({ name: "main", op: "status", password: "x" } as unknown as UlcerIndexSpec)));
    lines.push(attempt("unknown-field", () => ulcerIndex({ name: "main", op: "status", retries: 3 } as unknown as UlcerIndexSpec)));
    lines.push(`clean ${describe(ulcerIndex({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(ulcerIndex({ name: "main", op: "configure", depths: [10, 20] })));
    lines.push(attempt("direct-garbage", () =>
      trap<UlcerIndexSpec, UlcerIndexResult>("ulcerIndex", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<UlcerIndexSpec, UlcerIndexResult>("ulcerIndex", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-depths", () =>
      trap<UlcerIndexSpec, UlcerIndexResult>("ulcerIndex", { name: "other", op: "configure", depths: [] })));
    lines.push(`clean ${describe(ulcerIndex({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(ulcerIndex({ name: "main", op: "configure", depths: [10, 20] })));
    const g = gate({ question: "finish ulcer-index?" });
    const status = ulcerIndex({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
