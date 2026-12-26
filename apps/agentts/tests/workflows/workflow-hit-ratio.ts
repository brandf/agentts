// hit-ratio trap test workflow (sequence 2026-12-25au slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  hitRatio,
  type HitRatioResult,
  type HitRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface HitRatioInput { mode: string; label: string }
export interface HitRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: HitRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: HitRatioInput,
): HitRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(hitRatio({ name: "main", op: "configure", hitfigures: [410, 1000, 300] })));
    lines.push(describe(hitRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(hitRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(hitRatio({ name: "main", op: "configure", hitfigures: [410, 1000, 300] })));
    lines.push(attempt("bad-op", () => hitRatio({ name: "main", op: "peek" } as unknown as HitRatioSpec)));
    lines.push(attempt("reconfigure", () => hitRatio({ name: "main", op: "configure", hitfigures: [410, 1000, 300] })));
    lines.push(attempt("query-before-configure", () => hitRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-hitfigures", () => hitRatio({ name: "other", op: "configure", hitfigures: [] } as unknown as HitRatioSpec)));
    lines.push(attempt("bad-probe", () => hitRatio({ name: "main", op: "query", probe: 0 } as unknown as HitRatioSpec)));
    lines.push(attempt("hitfigures-on-query", () => hitRatio({ name: "main", op: "query", hitfigures: [410, 1000, 300], probe: 1 } as unknown as HitRatioSpec)));
    lines.push(attempt("secret-name", () => hitRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => hitRatio({ name: "main", op: "status", password: "x" } as unknown as HitRatioSpec)));
    lines.push(attempt("unknown-field", () => hitRatio({ name: "main", op: "status", retries: 3 } as unknown as HitRatioSpec)));
    lines.push(`clean ${describe(hitRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(hitRatio({ name: "main", op: "configure", hitfigures: [410, 1000, 300] })));
    lines.push(attempt("direct-garbage", () =>
      trap<HitRatioSpec, HitRatioResult>("hitRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<HitRatioSpec, HitRatioResult>("hitRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-hitfigures", () =>
      trap<HitRatioSpec, HitRatioResult>("hitRatio", { name: "other", op: "configure", hitfigures: [] })));
    lines.push(`clean ${describe(hitRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(hitRatio({ name: "main", op: "configure", hitfigures: [410, 1000, 300] })));
    const g = gate({ question: "finish hit-ratio?" });
    const status = hitRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
