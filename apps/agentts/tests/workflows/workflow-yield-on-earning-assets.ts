// yield-on-earning-assets trap test workflow (sequence 2026-12-25an slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  yieldOnEarningAssets,
  type YieldOnEarningAssetsResult,
  type YieldOnEarningAssetsSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface YieldOnEarningAssetsInput { mode: string; label: string }
export interface YieldOnEarningAssetsOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: YieldOnEarningAssetsResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: YieldOnEarningAssetsInput,
): YieldOnEarningAssetsOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(yieldOnEarningAssets({ name: "main", op: "configure", yoeafigures: [60, 1000, 800] })));
    lines.push(describe(yieldOnEarningAssets({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(yieldOnEarningAssets({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(yieldOnEarningAssets({ name: "main", op: "configure", yoeafigures: [60, 1000, 800] })));
    lines.push(attempt("bad-op", () => yieldOnEarningAssets({ name: "main", op: "peek" } as unknown as YieldOnEarningAssetsSpec)));
    lines.push(attempt("reconfigure", () => yieldOnEarningAssets({ name: "main", op: "configure", yoeafigures: [60, 1000, 800] })));
    lines.push(attempt("query-before-configure", () => yieldOnEarningAssets({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-yoeafigures", () => yieldOnEarningAssets({ name: "other", op: "configure", yoeafigures: [] } as unknown as YieldOnEarningAssetsSpec)));
    lines.push(attempt("bad-probe", () => yieldOnEarningAssets({ name: "main", op: "query", probe: 0 } as unknown as YieldOnEarningAssetsSpec)));
    lines.push(attempt("yoeafigures-on-query", () => yieldOnEarningAssets({ name: "main", op: "query", yoeafigures: [60, 1000, 800], probe: 1 } as unknown as YieldOnEarningAssetsSpec)));
    lines.push(attempt("secret-name", () => yieldOnEarningAssets({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => yieldOnEarningAssets({ name: "main", op: "status", password: "x" } as unknown as YieldOnEarningAssetsSpec)));
    lines.push(attempt("unknown-field", () => yieldOnEarningAssets({ name: "main", op: "status", retries: 3 } as unknown as YieldOnEarningAssetsSpec)));
    lines.push(`clean ${describe(yieldOnEarningAssets({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(yieldOnEarningAssets({ name: "main", op: "configure", yoeafigures: [60, 1000, 800] })));
    lines.push(attempt("direct-garbage", () =>
      trap<YieldOnEarningAssetsSpec, YieldOnEarningAssetsResult>("yieldOnEarningAssets", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<YieldOnEarningAssetsSpec, YieldOnEarningAssetsResult>("yieldOnEarningAssets", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-yoeafigures", () =>
      trap<YieldOnEarningAssetsSpec, YieldOnEarningAssetsResult>("yieldOnEarningAssets", { name: "other", op: "configure", yoeafigures: [] })));
    lines.push(`clean ${describe(yieldOnEarningAssets({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(yieldOnEarningAssets({ name: "main", op: "configure", yoeafigures: [60, 1000, 800] })));
    const g = gate({ question: "finish yield-on-earning-assets?" });
    const status = yieldOnEarningAssets({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
