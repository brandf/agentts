// cochran-q trap test workflow (PM 2026-12-24u slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  cochranQ,
  type CochranQResult,
  type CochranQSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CochranQInput { mode: string; label: string }
export interface CochranQOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CochranQResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CochranQInput,
): CochranQOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(cochranQ({ name: "main", op: "configure", blocks: [[1, 1, 0], [1, 0, 0], [1, 1, 1], [0, 1, 0], [1, 1, 0], [0, 0, 1]], alpha: 0.05 })));
    lines.push(describe(cochranQ({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(cochranQ({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(cochranQ({ name: "main", op: "configure", blocks: [[1, 1, 0], [1, 0, 0], [1, 1, 1], [0, 1, 0], [1, 1, 0], [0, 0, 1]], alpha: 0.05 })));
    lines.push(attempt("bad-op", () => cochranQ({ name: "main", op: "peek" } as unknown as CochranQSpec)));
    lines.push(attempt("reconfigure", () => cochranQ({ name: "main", op: "configure", blocks: [[1, 1, 0], [1, 0, 0], [1, 1, 1], [0, 1, 0], [1, 1, 0], [0, 0, 1]], alpha: 0.05 })));
    lines.push(attempt("query-before-configure", () => cochranQ({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-blocks", () => cochranQ({ name: "other", op: "configure", blocks: [[1, 2, 0], [1, 0, 0]], alpha: 0.05 } as unknown as CochranQSpec)));
    lines.push(attempt("bad-alpha", () => cochranQ({ name: "other", op: "configure", blocks: [[1, 1, 0], [1, 0, 0], [1, 1, 1], [0, 1, 0], [1, 1, 0], [0, 0, 1]], alpha: 0 } as unknown as CochranQSpec)));
    lines.push(attempt("bad-probe", () => cochranQ({ name: "main", op: "query", probe: 0 } as unknown as CochranQSpec)));
    lines.push(attempt("blocks-on-query", () => cochranQ({ name: "main", op: "query", blocks: [[1, 1, 0], [1, 0, 0], [1, 1, 1], [0, 1, 0], [1, 1, 0], [0, 0, 1]], probe: 1 } as unknown as CochranQSpec)));
    lines.push(attempt("secret-name", () => cochranQ({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => cochranQ({ name: "main", op: "status", password: "x" } as unknown as CochranQSpec)));
    lines.push(attempt("unknown-field", () => cochranQ({ name: "main", op: "status", retries: 3 } as unknown as CochranQSpec)));
    lines.push(`clean ${describe(cochranQ({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(cochranQ({ name: "main", op: "configure", blocks: [[1, 1, 0], [1, 0, 0], [1, 1, 1], [0, 1, 0], [1, 1, 0], [0, 0, 1]], alpha: 0.05 })));
    lines.push(attempt("direct-garbage", () =>
      trap<CochranQSpec, CochranQResult>("cochranQ", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CochranQSpec, CochranQResult>("cochranQ", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-alpha", () =>
      trap<CochranQSpec, CochranQResult>("cochranQ", { name: "other", op: "configure", blocks: [[1, 1, 0], [1, 0, 0], [1, 1, 1], [0, 1, 0], [1, 1, 0], [0, 0, 1]], alpha: 0 })));
    lines.push(`clean ${describe(cochranQ({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(cochranQ({ name: "main", op: "configure", blocks: [[1, 1, 0], [1, 0, 0], [1, 1, 1], [0, 1, 0], [1, 1, 0], [0, 0, 1]], alpha: 0.05 })));
    const g = gate({ question: "finish cochran-q?" });
    const status = cochranQ({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
