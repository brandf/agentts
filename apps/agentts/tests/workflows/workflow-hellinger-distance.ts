// hellinger-distance trap test workflow (PM 2026-12-25l slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  hellingerDistance,
  type HellingerDistanceResult,
  type HellingerDistanceSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface HellingerDistanceInput { mode: string; label: string }
export interface HellingerDistanceOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: HellingerDistanceResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: HellingerDistanceInput,
): HellingerDistanceOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(hellingerDistance({ name: "main", op: "configure", firstdistribution: [0.5, 0.25, 0.25], seconddistribution: [0.25, 0.5, 0.25] })));
    lines.push(describe(hellingerDistance({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(hellingerDistance({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(hellingerDistance({ name: "main", op: "configure", firstdistribution: [0.5, 0.25, 0.25], seconddistribution: [0.25, 0.5, 0.25] })));
    lines.push(attempt("bad-op", () => hellingerDistance({ name: "main", op: "peek" } as unknown as HellingerDistanceSpec)));
    lines.push(attempt("reconfigure", () => hellingerDistance({ name: "main", op: "configure", firstdistribution: [0.5, 0.25, 0.25], seconddistribution: [0.25, 0.5, 0.25] })));
    lines.push(attempt("query-before-configure", () => hellingerDistance({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-firstdistribution", () => hellingerDistance({ name: "other", op: "configure", firstdistribution: [0.5], seconddistribution: [0.25, 0.5, 0.25] } as unknown as HellingerDistanceSpec)));
    lines.push(attempt("bad-seconddistribution", () => hellingerDistance({ name: "other", op: "configure", firstdistribution: [0.5, 0.25, 0.25], seconddistribution: [0.25] } as unknown as HellingerDistanceSpec)));
    lines.push(attempt("bad-probe", () => hellingerDistance({ name: "main", op: "query", probe: 0 } as unknown as HellingerDistanceSpec)));
    lines.push(attempt("firstdistribution-on-query", () => hellingerDistance({ name: "main", op: "query", firstdistribution: [0.5, 0.25, 0.25], probe: 1 } as unknown as HellingerDistanceSpec)));
    lines.push(attempt("secret-name", () => hellingerDistance({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => hellingerDistance({ name: "main", op: "status", password: "x" } as unknown as HellingerDistanceSpec)));
    lines.push(attempt("unknown-field", () => hellingerDistance({ name: "main", op: "status", retries: 3 } as unknown as HellingerDistanceSpec)));
    lines.push(`clean ${describe(hellingerDistance({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(hellingerDistance({ name: "main", op: "configure", firstdistribution: [0.5, 0.25, 0.25], seconddistribution: [0.25, 0.5, 0.25] })));
    lines.push(attempt("direct-garbage", () =>
      trap<HellingerDistanceSpec, HellingerDistanceResult>("hellingerDistance", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<HellingerDistanceSpec, HellingerDistanceResult>("hellingerDistance", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-seconddistribution", () =>
      trap<HellingerDistanceSpec, HellingerDistanceResult>("hellingerDistance", { name: "other", op: "configure", firstdistribution: [0.5, 0.25, 0.25], seconddistribution: [0.25] })));
    lines.push(`clean ${describe(hellingerDistance({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(hellingerDistance({ name: "main", op: "configure", firstdistribution: [0.5, 0.25, 0.25], seconddistribution: [0.25, 0.5, 0.25] })));
    const g = gate({ question: "finish hellinger-distance?" });
    const status = hellingerDistance({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
