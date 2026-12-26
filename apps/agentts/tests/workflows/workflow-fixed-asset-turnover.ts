// fixed-asset-turnover trap test workflow (sequence 2026-12-25ai slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  fixedAssetTurnover,
  type FixedAssetTurnoverResult,
  type FixedAssetTurnoverSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface FixedAssetTurnoverInput { mode: string; label: string }
export interface FixedAssetTurnoverOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: FixedAssetTurnoverResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: FixedAssetTurnoverInput,
): FixedAssetTurnoverOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(fixedAssetTurnover({ name: "main", op: "configure", fixedassetfigures: [600, 240, 120] })));
    lines.push(describe(fixedAssetTurnover({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(fixedAssetTurnover({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(fixedAssetTurnover({ name: "main", op: "configure", fixedassetfigures: [600, 240, 120] })));
    lines.push(attempt("bad-op", () => fixedAssetTurnover({ name: "main", op: "peek" } as unknown as FixedAssetTurnoverSpec)));
    lines.push(attempt("reconfigure", () => fixedAssetTurnover({ name: "main", op: "configure", fixedassetfigures: [600, 240, 120] })));
    lines.push(attempt("query-before-configure", () => fixedAssetTurnover({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-fixedassetfigures", () => fixedAssetTurnover({ name: "other", op: "configure", fixedassetfigures: [] } as unknown as FixedAssetTurnoverSpec)));
    lines.push(attempt("bad-probe", () => fixedAssetTurnover({ name: "main", op: "query", probe: 0 } as unknown as FixedAssetTurnoverSpec)));
    lines.push(attempt("fixedassetfigures-on-query", () => fixedAssetTurnover({ name: "main", op: "query", fixedassetfigures: [600, 240, 120], probe: 1 } as unknown as FixedAssetTurnoverSpec)));
    lines.push(attempt("secret-name", () => fixedAssetTurnover({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => fixedAssetTurnover({ name: "main", op: "status", password: "x" } as unknown as FixedAssetTurnoverSpec)));
    lines.push(attempt("unknown-field", () => fixedAssetTurnover({ name: "main", op: "status", retries: 3 } as unknown as FixedAssetTurnoverSpec)));
    lines.push(`clean ${describe(fixedAssetTurnover({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(fixedAssetTurnover({ name: "main", op: "configure", fixedassetfigures: [600, 240, 120] })));
    lines.push(attempt("direct-garbage", () =>
      trap<FixedAssetTurnoverSpec, FixedAssetTurnoverResult>("fixedAssetTurnover", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<FixedAssetTurnoverSpec, FixedAssetTurnoverResult>("fixedAssetTurnover", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-fixedassetfigures", () =>
      trap<FixedAssetTurnoverSpec, FixedAssetTurnoverResult>("fixedAssetTurnover", { name: "other", op: "configure", fixedassetfigures: [] })));
    lines.push(`clean ${describe(fixedAssetTurnover({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(fixedAssetTurnover({ name: "main", op: "configure", fixedassetfigures: [600, 240, 120] })));
    const g = gate({ question: "finish fixed-asset-turnover?" });
    const status = fixedAssetTurnover({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
