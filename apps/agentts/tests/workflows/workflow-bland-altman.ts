// bland-altman trap test workflow (PM 2026-12-25a slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  blandAltman,
  type BlandAltmanResult,
  type BlandAltmanSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BlandAltmanInput { mode: string; label: string }
export interface BlandAltmanOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BlandAltmanResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: BlandAltmanInput,
): BlandAltmanOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(blandAltman({ name: "main", op: "configure", methodA: [10, 12, 14, 16, 18], methodB: [11, 12, 15, 15, 20] })));
    lines.push(describe(blandAltman({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(blandAltman({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(blandAltman({ name: "main", op: "configure", methodA: [10, 12, 14, 16, 18], methodB: [11, 12, 15, 15, 20] })));
    lines.push(attempt("bad-op", () => blandAltman({ name: "main", op: "peek" } as unknown as BlandAltmanSpec)));
    lines.push(attempt("reconfigure", () => blandAltman({ name: "main", op: "configure", methodA: [10, 12, 14, 16, 18], methodB: [11, 12, 15, 15, 20] })));
    lines.push(attempt("query-before-configure", () => blandAltman({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-methodA", () => blandAltman({ name: "other", op: "configure", methodA: [10, 12], methodB: [11, 12, 15, 15, 20] } as unknown as BlandAltmanSpec)));
    lines.push(attempt("bad-methodB", () => blandAltman({ name: "other", op: "configure", methodA: [10, 12, 14, 16, 18], methodB: [11, 12] } as unknown as BlandAltmanSpec)));
    lines.push(attempt("bad-probe", () => blandAltman({ name: "main", op: "query", probe: 0 } as unknown as BlandAltmanSpec)));
    lines.push(attempt("methodA-on-query", () => blandAltman({ name: "main", op: "query", methodA: [10, 12, 14, 16, 18], probe: 1 } as unknown as BlandAltmanSpec)));
    lines.push(attempt("secret-name", () => blandAltman({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => blandAltman({ name: "main", op: "status", password: "x" } as unknown as BlandAltmanSpec)));
    lines.push(attempt("unknown-field", () => blandAltman({ name: "main", op: "status", retries: 3 } as unknown as BlandAltmanSpec)));
    lines.push(`clean ${describe(blandAltman({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(blandAltman({ name: "main", op: "configure", methodA: [10, 12, 14, 16, 18], methodB: [11, 12, 15, 15, 20] })));
    lines.push(attempt("direct-garbage", () =>
      trap<BlandAltmanSpec, BlandAltmanResult>("blandAltman", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BlandAltmanSpec, BlandAltmanResult>("blandAltman", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-methodB", () =>
      trap<BlandAltmanSpec, BlandAltmanResult>("blandAltman", { name: "other", op: "configure", methodA: [10, 12, 14, 16, 18], methodB: [11, 12] })));
    lines.push(`clean ${describe(blandAltman({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(blandAltman({ name: "main", op: "configure", methodA: [10, 12, 14, 16, 18], methodB: [11, 12, 15, 15, 20] })));
    const g = gate({ question: "finish bland-altman?" });
    const status = blandAltman({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
