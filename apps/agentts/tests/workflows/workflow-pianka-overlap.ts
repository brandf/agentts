// pianka-overlap trap test workflow (sequence 2026-12-25u slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  piankaOverlap,
  type PiankaOverlapResult,
  type PiankaOverlapSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PiankaOverlapInput { mode: string; label: string }
export interface PiankaOverlapOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PiankaOverlapResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: PiankaOverlapInput,
): PiankaOverlapOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(piankaOverlap({ name: "main", op: "configure", groupA: [40, 30, 20, 10], groupB: [10, 20, 30, 40] })));
    lines.push(describe(piankaOverlap({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(piankaOverlap({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(piankaOverlap({ name: "main", op: "configure", groupA: [40, 30, 20, 10], groupB: [10, 20, 30, 40] })));
    lines.push(attempt("bad-op", () => piankaOverlap({ name: "main", op: "peek" } as unknown as PiankaOverlapSpec)));
    lines.push(attempt("reconfigure", () => piankaOverlap({ name: "main", op: "configure", groupA: [40, 30, 20, 10], groupB: [10, 20, 30, 40] })));
    lines.push(attempt("query-before-configure", () => piankaOverlap({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-groupA", () => piankaOverlap({ name: "other", op: "configure", groupA: [], groupB: [10, 20, 30, 40] } as unknown as PiankaOverlapSpec)));
    lines.push(attempt("bad-groupB", () => piankaOverlap({ name: "other", op: "configure", groupA: [40, 30, 20, 10], groupB: [] } as unknown as PiankaOverlapSpec)));
    lines.push(attempt("bad-probe", () => piankaOverlap({ name: "main", op: "query", probe: 0 } as unknown as PiankaOverlapSpec)));
    lines.push(attempt("groupA-on-query", () => piankaOverlap({ name: "main", op: "query", groupA: [40, 30, 20, 10], probe: 1 } as unknown as PiankaOverlapSpec)));
    lines.push(attempt("secret-name", () => piankaOverlap({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => piankaOverlap({ name: "main", op: "status", password: "x" } as unknown as PiankaOverlapSpec)));
    lines.push(attempt("unknown-field", () => piankaOverlap({ name: "main", op: "status", retries: 3 } as unknown as PiankaOverlapSpec)));
    lines.push(`clean ${describe(piankaOverlap({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(piankaOverlap({ name: "main", op: "configure", groupA: [40, 30, 20, 10], groupB: [10, 20, 30, 40] })));
    lines.push(attempt("direct-garbage", () =>
      trap<PiankaOverlapSpec, PiankaOverlapResult>("piankaOverlap", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PiankaOverlapSpec, PiankaOverlapResult>("piankaOverlap", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-groupB", () =>
      trap<PiankaOverlapSpec, PiankaOverlapResult>("piankaOverlap", { name: "other", op: "configure", groupA: [40, 30, 20, 10], groupB: [] })));
    lines.push(`clean ${describe(piankaOverlap({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(piankaOverlap({ name: "main", op: "configure", groupA: [40, 30, 20, 10], groupB: [10, 20, 30, 40] })));
    const g = gate({ question: "finish pianka-overlap?" });
    const status = piankaOverlap({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
