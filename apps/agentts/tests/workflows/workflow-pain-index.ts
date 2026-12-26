// pain-index trap test workflow (sequence 2026-12-25ab slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  painIndex,
  type PainIndexResult,
  type PainIndexSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PainIndexInput { mode: string; label: string }
export interface PainIndexOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PainIndexResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: PainIndexInput,
): PainIndexOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(painIndex({ name: "main", op: "configure", paindepths: [10, 20, 5] })));
    lines.push(describe(painIndex({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(painIndex({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(painIndex({ name: "main", op: "configure", paindepths: [10, 20, 5] })));
    lines.push(attempt("bad-op", () => painIndex({ name: "main", op: "peek" } as unknown as PainIndexSpec)));
    lines.push(attempt("reconfigure", () => painIndex({ name: "main", op: "configure", paindepths: [10, 20, 5] })));
    lines.push(attempt("query-before-configure", () => painIndex({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-paindepths", () => painIndex({ name: "other", op: "configure", paindepths: [] } as unknown as PainIndexSpec)));
    lines.push(attempt("bad-probe", () => painIndex({ name: "main", op: "query", probe: 0 } as unknown as PainIndexSpec)));
    lines.push(attempt("paindepths-on-query", () => painIndex({ name: "main", op: "query", paindepths: [10, 20, 5], probe: 1 } as unknown as PainIndexSpec)));
    lines.push(attempt("secret-name", () => painIndex({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => painIndex({ name: "main", op: "status", password: "x" } as unknown as PainIndexSpec)));
    lines.push(attempt("unknown-field", () => painIndex({ name: "main", op: "status", retries: 3 } as unknown as PainIndexSpec)));
    lines.push(`clean ${describe(painIndex({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(painIndex({ name: "main", op: "configure", paindepths: [10, 20, 5] })));
    lines.push(attempt("direct-garbage", () =>
      trap<PainIndexSpec, PainIndexResult>("painIndex", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PainIndexSpec, PainIndexResult>("painIndex", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-paindepths", () =>
      trap<PainIndexSpec, PainIndexResult>("painIndex", { name: "other", op: "configure", paindepths: [] })));
    lines.push(`clean ${describe(painIndex({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(painIndex({ name: "main", op: "configure", paindepths: [10, 20, 5] })));
    const g = gate({ question: "finish pain-index?" });
    const status = painIndex({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
