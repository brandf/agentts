// point-biserial trap test workflow (PM 2026-12-24y slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  pointBiserial,
  type PointBiserialResult,
  type PointBiserialSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PointBiserialInput { mode: string; label: string }
export interface PointBiserialOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PointBiserialResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: PointBiserialInput,
): PointBiserialOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(pointBiserial({ name: "main", op: "configure", values: [3, 5, 4, 6, 8, 7, 9, 11], binary: [0, 0, 0, 1, 1, 1, 1, 1] })));
    lines.push(describe(pointBiserial({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(pointBiserial({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(pointBiserial({ name: "main", op: "configure", values: [3, 5, 4, 6, 8, 7, 9, 11], binary: [0, 0, 0, 1, 1, 1, 1, 1] })));
    lines.push(attempt("bad-op", () => pointBiserial({ name: "main", op: "peek" } as unknown as PointBiserialSpec)));
    lines.push(attempt("reconfigure", () => pointBiserial({ name: "main", op: "configure", values: [3, 5, 4, 6, 8, 7, 9, 11], binary: [0, 0, 0, 1, 1, 1, 1, 1] })));
    lines.push(attempt("query-before-configure", () => pointBiserial({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-values", () => pointBiserial({ name: "other", op: "configure", values: [1, 2], binary: [0, 0, 0, 1, 1, 1, 1, 1] } as unknown as PointBiserialSpec)));
    lines.push(attempt("bad-binary", () => pointBiserial({ name: "other", op: "configure", values: [3, 5, 4, 6, 8, 7, 9, 11], binary: [0, 1] } as unknown as PointBiserialSpec)));
    lines.push(attempt("bad-probe", () => pointBiserial({ name: "main", op: "query", probe: 0 } as unknown as PointBiserialSpec)));
    lines.push(attempt("values-on-query", () => pointBiserial({ name: "main", op: "query", values: [3, 5, 4, 6, 8, 7, 9, 11], probe: 1 } as unknown as PointBiserialSpec)));
    lines.push(attempt("secret-name", () => pointBiserial({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => pointBiserial({ name: "main", op: "status", password: "x" } as unknown as PointBiserialSpec)));
    lines.push(attempt("unknown-field", () => pointBiserial({ name: "main", op: "status", retries: 3 } as unknown as PointBiserialSpec)));
    lines.push(`clean ${describe(pointBiserial({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(pointBiserial({ name: "main", op: "configure", values: [3, 5, 4, 6, 8, 7, 9, 11], binary: [0, 0, 0, 1, 1, 1, 1, 1] })));
    lines.push(attempt("direct-garbage", () =>
      trap<PointBiserialSpec, PointBiserialResult>("pointBiserial", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PointBiserialSpec, PointBiserialResult>("pointBiserial", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-binary", () =>
      trap<PointBiserialSpec, PointBiserialResult>("pointBiserial", { name: "other", op: "configure", values: [3, 5, 4, 6, 8, 7, 9, 11], binary: [0, 1] })));
    lines.push(`clean ${describe(pointBiserial({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(pointBiserial({ name: "main", op: "configure", values: [3, 5, 4, 6, 8, 7, 9, 11], binary: [0, 0, 0, 1, 1, 1, 1, 1] })));
    const g = gate({ question: "finish point-biserial?" });
    const status = pointBiserial({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
