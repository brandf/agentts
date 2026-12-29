// hpm-ratio trap test workflow (sequence 2026-12-29d slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  hpmRatio,
  type HpmRatioResult,
  type HpmRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface HpmRatioInput { mode: string; label: string }
export interface HpmRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: HpmRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: HpmRatioInput,
): HpmRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(hpmRatio({ name: "main", op: "configure", hpmfigures: [0.18, 0.09] })));
    lines.push(describe(hpmRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(hpmRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(hpmRatio({ name: "main", op: "configure", hpmfigures: [0.18, 0.09] })));
    lines.push(attempt("bad-op", () => hpmRatio({ name: "main", op: "peek" } as unknown as HpmRatioSpec)));
    lines.push(attempt("reconfigure", () => hpmRatio({ name: "main", op: "configure", hpmfigures: [0.18, 0.09] })));
    lines.push(attempt("query-before-configure", () => hpmRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-hpmfigures", () => hpmRatio({ name: "other", op: "configure", hpmfigures: [] } as unknown as HpmRatioSpec)));
    lines.push(attempt("bad-probe", () => hpmRatio({ name: "main", op: "query", probe: 0 } as unknown as HpmRatioSpec)));
    lines.push(attempt("hpmfigures-on-query", () => hpmRatio({ name: "main", op: "query", hpmfigures: [0.18, 0.09], probe: 1 } as unknown as HpmRatioSpec)));
    lines.push(attempt("secret-name", () => hpmRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => hpmRatio({ name: "main", op: "status", password: "x" } as unknown as HpmRatioSpec)));
    lines.push(attempt("unknown-field", () => hpmRatio({ name: "main", op: "status", retries: 3 } as unknown as HpmRatioSpec)));
    lines.push(`clean ${describe(hpmRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(hpmRatio({ name: "main", op: "configure", hpmfigures: [0.18, 0.09] })));
    lines.push(attempt("direct-garbage", () =>
      trap<HpmRatioSpec, HpmRatioResult>("hpmRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<HpmRatioSpec, HpmRatioResult>("hpmRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-hpmfigures", () =>
      trap<HpmRatioSpec, HpmRatioResult>("hpmRatio", { name: "other", op: "configure", hpmfigures: [] })));
    lines.push(`clean ${describe(hpmRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(hpmRatio({ name: "main", op: "configure", hpmfigures: [0.18, 0.09] })));
    const g = gate({ question: "finish hpm-ratio?" });
    const status = hpmRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
