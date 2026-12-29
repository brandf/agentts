// kingman-waiting-approximation trap test workflow (sequence 2026-12-28 slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  kingmanWaitingApproximation,
  type KingmanWaitingApproximationResult,
  type KingmanWaitingApproximationSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface KingmanWaitingApproximationInput { mode: string; label: string }
export interface KingmanWaitingApproximationOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: KingmanWaitingApproximationResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: KingmanWaitingApproximationInput,
): KingmanWaitingApproximationOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(kingmanWaitingApproximation({ name: "main", op: "configure", kingmanfigures: [0.8, 1, 0.5, 2] })));
    lines.push(describe(kingmanWaitingApproximation({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(kingmanWaitingApproximation({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(kingmanWaitingApproximation({ name: "main", op: "configure", kingmanfigures: [0.8, 1, 0.5, 2] })));
    lines.push(attempt("bad-op", () => kingmanWaitingApproximation({ name: "main", op: "peek" } as unknown as KingmanWaitingApproximationSpec)));
    lines.push(attempt("reconfigure", () => kingmanWaitingApproximation({ name: "main", op: "configure", kingmanfigures: [0.8, 1, 0.5, 2] })));
    lines.push(attempt("query-before-configure", () => kingmanWaitingApproximation({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-kingmanfigures", () => kingmanWaitingApproximation({ name: "other", op: "configure", kingmanfigures: [] } as unknown as KingmanWaitingApproximationSpec)));
    lines.push(attempt("bad-probe", () => kingmanWaitingApproximation({ name: "main", op: "query", probe: 0 } as unknown as KingmanWaitingApproximationSpec)));
    lines.push(attempt("kingmanfigures-on-query", () => kingmanWaitingApproximation({ name: "main", op: "query", kingmanfigures: [0.8, 1, 0.5, 2], probe: 1 } as unknown as KingmanWaitingApproximationSpec)));
    lines.push(attempt("secret-name", () => kingmanWaitingApproximation({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => kingmanWaitingApproximation({ name: "main", op: "status", password: "x" } as unknown as KingmanWaitingApproximationSpec)));
    lines.push(attempt("unknown-field", () => kingmanWaitingApproximation({ name: "main", op: "status", retries: 3 } as unknown as KingmanWaitingApproximationSpec)));
    lines.push(`clean ${describe(kingmanWaitingApproximation({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(kingmanWaitingApproximation({ name: "main", op: "configure", kingmanfigures: [0.8, 1, 0.5, 2] })));
    lines.push(attempt("direct-garbage", () =>
      trap<KingmanWaitingApproximationSpec, KingmanWaitingApproximationResult>("kingmanWaitingApproximation", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<KingmanWaitingApproximationSpec, KingmanWaitingApproximationResult>("kingmanWaitingApproximation", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-kingmanfigures", () =>
      trap<KingmanWaitingApproximationSpec, KingmanWaitingApproximationResult>("kingmanWaitingApproximation", { name: "other", op: "configure", kingmanfigures: [] })));
    lines.push(`clean ${describe(kingmanWaitingApproximation({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(kingmanWaitingApproximation({ name: "main", op: "configure", kingmanfigures: [0.8, 1, 0.5, 2] })));
    const g = gate({ question: "finish kingman-waiting-approximation?" });
    const status = kingmanWaitingApproximation({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
