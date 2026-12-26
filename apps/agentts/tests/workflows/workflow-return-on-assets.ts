// return-on-assets trap test workflow (sequence 2026-12-25ae slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  returnOnAssets,
  type ReturnOnAssetsResult,
  type ReturnOnAssetsSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ReturnOnAssetsInput { mode: string; label: string }
export interface ReturnOnAssetsOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ReturnOnAssetsResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ReturnOnAssetsInput,
): ReturnOnAssetsOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(returnOnAssets({ name: "main", op: "configure", assetreturns: [24, 200, 160] })));
    lines.push(describe(returnOnAssets({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(returnOnAssets({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(returnOnAssets({ name: "main", op: "configure", assetreturns: [24, 200, 160] })));
    lines.push(attempt("bad-op", () => returnOnAssets({ name: "main", op: "peek" } as unknown as ReturnOnAssetsSpec)));
    lines.push(attempt("reconfigure", () => returnOnAssets({ name: "main", op: "configure", assetreturns: [24, 200, 160] })));
    lines.push(attempt("query-before-configure", () => returnOnAssets({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-assetreturns", () => returnOnAssets({ name: "other", op: "configure", assetreturns: [] } as unknown as ReturnOnAssetsSpec)));
    lines.push(attempt("bad-probe", () => returnOnAssets({ name: "main", op: "query", probe: 0 } as unknown as ReturnOnAssetsSpec)));
    lines.push(attempt("assetreturns-on-query", () => returnOnAssets({ name: "main", op: "query", assetreturns: [24, 200, 160], probe: 1 } as unknown as ReturnOnAssetsSpec)));
    lines.push(attempt("secret-name", () => returnOnAssets({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => returnOnAssets({ name: "main", op: "status", password: "x" } as unknown as ReturnOnAssetsSpec)));
    lines.push(attempt("unknown-field", () => returnOnAssets({ name: "main", op: "status", retries: 3 } as unknown as ReturnOnAssetsSpec)));
    lines.push(`clean ${describe(returnOnAssets({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(returnOnAssets({ name: "main", op: "configure", assetreturns: [24, 200, 160] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ReturnOnAssetsSpec, ReturnOnAssetsResult>("returnOnAssets", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ReturnOnAssetsSpec, ReturnOnAssetsResult>("returnOnAssets", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-assetreturns", () =>
      trap<ReturnOnAssetsSpec, ReturnOnAssetsResult>("returnOnAssets", { name: "other", op: "configure", assetreturns: [] })));
    lines.push(`clean ${describe(returnOnAssets({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(returnOnAssets({ name: "main", op: "configure", assetreturns: [24, 200, 160] })));
    const g = gate({ question: "finish return-on-assets?" });
    const status = returnOnAssets({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
