// total-variation-distance trap test workflow (PM 2026-12-25m slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  totalVariationDistance,
  type TotalVariationDistanceResult,
  type TotalVariationDistanceSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface TotalVariationDistanceInput { mode: string; label: string }
export interface TotalVariationDistanceOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: TotalVariationDistanceResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: TotalVariationDistanceInput,
): TotalVariationDistanceOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(totalVariationDistance({ name: "main", op: "configure", firstdistribution: [0.6, 0.3, 0.1], seconddistribution: [0.2, 0.3, 0.5] })));
    lines.push(describe(totalVariationDistance({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(totalVariationDistance({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(totalVariationDistance({ name: "main", op: "configure", firstdistribution: [0.6, 0.3, 0.1], seconddistribution: [0.2, 0.3, 0.5] })));
    lines.push(attempt("bad-op", () => totalVariationDistance({ name: "main", op: "peek" } as unknown as TotalVariationDistanceSpec)));
    lines.push(attempt("reconfigure", () => totalVariationDistance({ name: "main", op: "configure", firstdistribution: [0.6, 0.3, 0.1], seconddistribution: [0.2, 0.3, 0.5] })));
    lines.push(attempt("query-before-configure", () => totalVariationDistance({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-firstdistribution", () => totalVariationDistance({ name: "other", op: "configure", firstdistribution: [1], seconddistribution: [0.2, 0.3, 0.5] } as unknown as TotalVariationDistanceSpec)));
    lines.push(attempt("bad-seconddistribution", () => totalVariationDistance({ name: "other", op: "configure", firstdistribution: [0.6, 0.3, 0.1], seconddistribution: [1] } as unknown as TotalVariationDistanceSpec)));
    lines.push(attempt("bad-probe", () => totalVariationDistance({ name: "main", op: "query", probe: 0 } as unknown as TotalVariationDistanceSpec)));
    lines.push(attempt("firstdistribution-on-query", () => totalVariationDistance({ name: "main", op: "query", firstdistribution: [0.6, 0.3, 0.1], probe: 1 } as unknown as TotalVariationDistanceSpec)));
    lines.push(attempt("secret-name", () => totalVariationDistance({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => totalVariationDistance({ name: "main", op: "status", password: "x" } as unknown as TotalVariationDistanceSpec)));
    lines.push(attempt("unknown-field", () => totalVariationDistance({ name: "main", op: "status", retries: 3 } as unknown as TotalVariationDistanceSpec)));
    lines.push(`clean ${describe(totalVariationDistance({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(totalVariationDistance({ name: "main", op: "configure", firstdistribution: [0.6, 0.3, 0.1], seconddistribution: [0.2, 0.3, 0.5] })));
    lines.push(attempt("direct-garbage", () =>
      trap<TotalVariationDistanceSpec, TotalVariationDistanceResult>("totalVariationDistance", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<TotalVariationDistanceSpec, TotalVariationDistanceResult>("totalVariationDistance", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-seconddistribution", () =>
      trap<TotalVariationDistanceSpec, TotalVariationDistanceResult>("totalVariationDistance", { name: "other", op: "configure", firstdistribution: [0.6, 0.3, 0.1], seconddistribution: [1] })));
    lines.push(`clean ${describe(totalVariationDistance({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(totalVariationDistance({ name: "main", op: "configure", firstdistribution: [0.6, 0.3, 0.1], seconddistribution: [0.2, 0.3, 0.5] })));
    const g = gate({ question: "finish total-variation-distance?" });
    const status = totalVariationDistance({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
