// return-on-average-assets trap test workflow (sequence 2026-12-25am slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  returnOnAverageAssets,
  type ReturnOnAverageAssetsResult,
  type ReturnOnAverageAssetsSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ReturnOnAverageAssetsInput { mode: string; label: string }
export interface ReturnOnAverageAssetsOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ReturnOnAverageAssetsResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ReturnOnAverageAssetsInput,
): ReturnOnAverageAssetsOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(returnOnAverageAssets({ name: "main", op: "configure", roaafigures: [15, 1000, 50] })));
    lines.push(describe(returnOnAverageAssets({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(returnOnAverageAssets({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(returnOnAverageAssets({ name: "main", op: "configure", roaafigures: [15, 1000, 50] })));
    lines.push(attempt("bad-op", () => returnOnAverageAssets({ name: "main", op: "peek" } as unknown as ReturnOnAverageAssetsSpec)));
    lines.push(attempt("reconfigure", () => returnOnAverageAssets({ name: "main", op: "configure", roaafigures: [15, 1000, 50] })));
    lines.push(attempt("query-before-configure", () => returnOnAverageAssets({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-roaafigures", () => returnOnAverageAssets({ name: "other", op: "configure", roaafigures: [] } as unknown as ReturnOnAverageAssetsSpec)));
    lines.push(attempt("bad-probe", () => returnOnAverageAssets({ name: "main", op: "query", probe: 0 } as unknown as ReturnOnAverageAssetsSpec)));
    lines.push(attempt("roaafigures-on-query", () => returnOnAverageAssets({ name: "main", op: "query", roaafigures: [15, 1000, 50], probe: 1 } as unknown as ReturnOnAverageAssetsSpec)));
    lines.push(attempt("secret-name", () => returnOnAverageAssets({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => returnOnAverageAssets({ name: "main", op: "status", password: "x" } as unknown as ReturnOnAverageAssetsSpec)));
    lines.push(attempt("unknown-field", () => returnOnAverageAssets({ name: "main", op: "status", retries: 3 } as unknown as ReturnOnAverageAssetsSpec)));
    lines.push(`clean ${describe(returnOnAverageAssets({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(returnOnAverageAssets({ name: "main", op: "configure", roaafigures: [15, 1000, 50] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ReturnOnAverageAssetsSpec, ReturnOnAverageAssetsResult>("returnOnAverageAssets", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ReturnOnAverageAssetsSpec, ReturnOnAverageAssetsResult>("returnOnAverageAssets", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-roaafigures", () =>
      trap<ReturnOnAverageAssetsSpec, ReturnOnAverageAssetsResult>("returnOnAverageAssets", { name: "other", op: "configure", roaafigures: [] })));
    lines.push(`clean ${describe(returnOnAverageAssets({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(returnOnAverageAssets({ name: "main", op: "configure", roaafigures: [15, 1000, 50] })));
    const g = gate({ question: "finish return-on-average-assets?" });
    const status = returnOnAverageAssets({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
