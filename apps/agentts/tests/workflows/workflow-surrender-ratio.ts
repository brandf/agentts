// surrender-ratio trap test workflow (sequence 2026-12-25ar slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  surrenderRatio,
  type SurrenderRatioResult,
  type SurrenderRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SurrenderRatioInput { mode: string; label: string }
export interface SurrenderRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SurrenderRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SurrenderRatioInput,
): SurrenderRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(surrenderRatio({ name: "main", op: "configure", surrenderfigures: [110, 1000, 80] })));
    lines.push(describe(surrenderRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(surrenderRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(surrenderRatio({ name: "main", op: "configure", surrenderfigures: [110, 1000, 80] })));
    lines.push(attempt("bad-op", () => surrenderRatio({ name: "main", op: "peek" } as unknown as SurrenderRatioSpec)));
    lines.push(attempt("reconfigure", () => surrenderRatio({ name: "main", op: "configure", surrenderfigures: [110, 1000, 80] })));
    lines.push(attempt("query-before-configure", () => surrenderRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-surrenderfigures", () => surrenderRatio({ name: "other", op: "configure", surrenderfigures: [] } as unknown as SurrenderRatioSpec)));
    lines.push(attempt("bad-probe", () => surrenderRatio({ name: "main", op: "query", probe: 0 } as unknown as SurrenderRatioSpec)));
    lines.push(attempt("surrenderfigures-on-query", () => surrenderRatio({ name: "main", op: "query", surrenderfigures: [110, 1000, 80], probe: 1 } as unknown as SurrenderRatioSpec)));
    lines.push(attempt("secret-name", () => surrenderRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => surrenderRatio({ name: "main", op: "status", password: "x" } as unknown as SurrenderRatioSpec)));
    lines.push(attempt("unknown-field", () => surrenderRatio({ name: "main", op: "status", retries: 3 } as unknown as SurrenderRatioSpec)));
    lines.push(`clean ${describe(surrenderRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(surrenderRatio({ name: "main", op: "configure", surrenderfigures: [110, 1000, 80] })));
    lines.push(attempt("direct-garbage", () =>
      trap<SurrenderRatioSpec, SurrenderRatioResult>("surrenderRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SurrenderRatioSpec, SurrenderRatioResult>("surrenderRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-surrenderfigures", () =>
      trap<SurrenderRatioSpec, SurrenderRatioResult>("surrenderRatio", { name: "other", op: "configure", surrenderfigures: [] })));
    lines.push(`clean ${describe(surrenderRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(surrenderRatio({ name: "main", op: "configure", surrenderfigures: [110, 1000, 80] })));
    const g = gate({ question: "finish surrender-ratio?" });
    const status = surrenderRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
