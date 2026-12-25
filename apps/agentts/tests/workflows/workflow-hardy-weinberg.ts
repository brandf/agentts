// hardy-weinberg trap test workflow (sequence 2026-12-25t slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  hardyWeinberg,
  type HardyWeinbergResult,
  type HardyWeinbergSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface HardyWeinbergInput { mode: string; label: string }
export interface HardyWeinbergOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: HardyWeinbergResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: HardyWeinbergInput,
): HardyWeinbergOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(hardyWeinberg({ name: "main", op: "configure", genotypes: [40, 40, 20] })));
    lines.push(describe(hardyWeinberg({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(hardyWeinberg({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(hardyWeinberg({ name: "main", op: "configure", genotypes: [40, 40, 20] })));
    lines.push(attempt("bad-op", () => hardyWeinberg({ name: "main", op: "peek" } as unknown as HardyWeinbergSpec)));
    lines.push(attempt("reconfigure", () => hardyWeinberg({ name: "main", op: "configure", genotypes: [40, 40, 20] })));
    lines.push(attempt("query-before-configure", () => hardyWeinberg({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-genotypes", () => hardyWeinberg({ name: "other", op: "configure", genotypes: [] } as unknown as HardyWeinbergSpec)));
    lines.push(attempt("bad-probe", () => hardyWeinberg({ name: "main", op: "query", probe: 0 } as unknown as HardyWeinbergSpec)));
    lines.push(attempt("genotypes-on-query", () => hardyWeinberg({ name: "main", op: "query", genotypes: [40, 40, 20], probe: 1 } as unknown as HardyWeinbergSpec)));
    lines.push(attempt("secret-name", () => hardyWeinberg({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => hardyWeinberg({ name: "main", op: "status", password: "x" } as unknown as HardyWeinbergSpec)));
    lines.push(attempt("unknown-field", () => hardyWeinberg({ name: "main", op: "status", retries: 3 } as unknown as HardyWeinbergSpec)));
    lines.push(`clean ${describe(hardyWeinberg({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(hardyWeinberg({ name: "main", op: "configure", genotypes: [40, 40, 20] })));
    lines.push(attempt("direct-garbage", () =>
      trap<HardyWeinbergSpec, HardyWeinbergResult>("hardyWeinberg", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<HardyWeinbergSpec, HardyWeinbergResult>("hardyWeinberg", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-genotypes", () =>
      trap<HardyWeinbergSpec, HardyWeinbergResult>("hardyWeinberg", { name: "other", op: "configure", genotypes: [] })));
    lines.push(`clean ${describe(hardyWeinberg({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(hardyWeinberg({ name: "main", op: "configure", genotypes: [40, 40, 20] })));
    const g = gate({ question: "finish hardy-weinberg?" });
    const status = hardyWeinberg({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
