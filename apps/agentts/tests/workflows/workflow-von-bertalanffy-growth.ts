// von-bertalanffy-growth trap test workflow (sequence 2026-12-25x slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  vonBertalanffyGrowth,
  type VonBertalanffyGrowthResult,
  type VonBertalanffyGrowthSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface VonBertalanffyGrowthInput { mode: string; label: string }
export interface VonBertalanffyGrowthOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: VonBertalanffyGrowthResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: VonBertalanffyGrowthInput,
): VonBertalanffyGrowthOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(vonBertalanffyGrowth({ name: "main", op: "configure", growth: [100, 0.2, 5] })));
    lines.push(describe(vonBertalanffyGrowth({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(vonBertalanffyGrowth({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(vonBertalanffyGrowth({ name: "main", op: "configure", growth: [100, 0.2, 5] })));
    lines.push(attempt("bad-op", () => vonBertalanffyGrowth({ name: "main", op: "peek" } as unknown as VonBertalanffyGrowthSpec)));
    lines.push(attempt("reconfigure", () => vonBertalanffyGrowth({ name: "main", op: "configure", growth: [100, 0.2, 5] })));
    lines.push(attempt("query-before-configure", () => vonBertalanffyGrowth({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-growth", () => vonBertalanffyGrowth({ name: "other", op: "configure", growth: [] } as unknown as VonBertalanffyGrowthSpec)));
    lines.push(attempt("bad-probe", () => vonBertalanffyGrowth({ name: "main", op: "query", probe: 0 } as unknown as VonBertalanffyGrowthSpec)));
    lines.push(attempt("growth-on-query", () => vonBertalanffyGrowth({ name: "main", op: "query", growth: [100, 0.2, 5], probe: 1 } as unknown as VonBertalanffyGrowthSpec)));
    lines.push(attempt("secret-name", () => vonBertalanffyGrowth({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => vonBertalanffyGrowth({ name: "main", op: "status", password: "x" } as unknown as VonBertalanffyGrowthSpec)));
    lines.push(attempt("unknown-field", () => vonBertalanffyGrowth({ name: "main", op: "status", retries: 3 } as unknown as VonBertalanffyGrowthSpec)));
    lines.push(`clean ${describe(vonBertalanffyGrowth({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(vonBertalanffyGrowth({ name: "main", op: "configure", growth: [100, 0.2, 5] })));
    lines.push(attempt("direct-garbage", () =>
      trap<VonBertalanffyGrowthSpec, VonBertalanffyGrowthResult>("vonBertalanffyGrowth", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<VonBertalanffyGrowthSpec, VonBertalanffyGrowthResult>("vonBertalanffyGrowth", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-growth", () =>
      trap<VonBertalanffyGrowthSpec, VonBertalanffyGrowthResult>("vonBertalanffyGrowth", { name: "other", op: "configure", growth: [] })));
    lines.push(`clean ${describe(vonBertalanffyGrowth({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(vonBertalanffyGrowth({ name: "main", op: "configure", growth: [100, 0.2, 5] })));
    const g = gate({ question: "finish von-bertalanffy-growth?" });
    const status = vonBertalanffyGrowth({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
