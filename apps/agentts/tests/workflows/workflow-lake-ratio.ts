// lake-ratio trap test workflow (sequence 2026-12-29 slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  lakeRatio,
  type LakeRatioResult,
  type LakeRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface LakeRatioInput { mode: string; label: string }
export interface LakeRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: LakeRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: LakeRatioInput,
): LakeRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(lakeRatio({ name: "main", op: "configure", lakefigures: [0.18, 0.06] })));
    lines.push(describe(lakeRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(lakeRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(lakeRatio({ name: "main", op: "configure", lakefigures: [0.18, 0.06] })));
    lines.push(attempt("bad-op", () => lakeRatio({ name: "main", op: "peek" } as unknown as LakeRatioSpec)));
    lines.push(attempt("reconfigure", () => lakeRatio({ name: "main", op: "configure", lakefigures: [0.18, 0.06] })));
    lines.push(attempt("query-before-configure", () => lakeRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-lakefigures", () => lakeRatio({ name: "other", op: "configure", lakefigures: [] } as unknown as LakeRatioSpec)));
    lines.push(attempt("bad-probe", () => lakeRatio({ name: "main", op: "query", probe: 0 } as unknown as LakeRatioSpec)));
    lines.push(attempt("lakefigures-on-query", () => lakeRatio({ name: "main", op: "query", lakefigures: [0.18, 0.06], probe: 1 } as unknown as LakeRatioSpec)));
    lines.push(attempt("secret-name", () => lakeRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => lakeRatio({ name: "main", op: "status", password: "x" } as unknown as LakeRatioSpec)));
    lines.push(attempt("unknown-field", () => lakeRatio({ name: "main", op: "status", retries: 3 } as unknown as LakeRatioSpec)));
    lines.push(`clean ${describe(lakeRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(lakeRatio({ name: "main", op: "configure", lakefigures: [0.18, 0.06] })));
    lines.push(attempt("direct-garbage", () =>
      trap<LakeRatioSpec, LakeRatioResult>("lakeRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<LakeRatioSpec, LakeRatioResult>("lakeRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-lakefigures", () =>
      trap<LakeRatioSpec, LakeRatioResult>("lakeRatio", { name: "other", op: "configure", lakefigures: [] })));
    lines.push(`clean ${describe(lakeRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(lakeRatio({ name: "main", op: "configure", lakefigures: [0.18, 0.06] })));
    const g = gate({ question: "finish lake-ratio?" });
    const status = lakeRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
