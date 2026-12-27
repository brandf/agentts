// migratability-ratio trap test workflow (sequence 2026-12-25br slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  migratabilityRatio,
  type MigratabilityRatioResult,
  type MigratabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface MigratabilityRatioInput { mode: string; label: string }
export interface MigratabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: MigratabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: MigratabilityRatioInput,
): MigratabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(migratabilityRatio({ name: "main", op: "configure", migratabilityfigures: [620, 1000, 350] })));
    lines.push(describe(migratabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(migratabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(migratabilityRatio({ name: "main", op: "configure", migratabilityfigures: [620, 1000, 350] })));
    lines.push(attempt("bad-op", () => migratabilityRatio({ name: "main", op: "peek" } as unknown as MigratabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => migratabilityRatio({ name: "main", op: "configure", migratabilityfigures: [620, 1000, 350] })));
    lines.push(attempt("query-before-configure", () => migratabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-migratabilityfigures", () => migratabilityRatio({ name: "other", op: "configure", migratabilityfigures: [] } as unknown as MigratabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => migratabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as MigratabilityRatioSpec)));
    lines.push(attempt("migratabilityfigures-on-query", () => migratabilityRatio({ name: "main", op: "query", migratabilityfigures: [620, 1000, 350], probe: 1 } as unknown as MigratabilityRatioSpec)));
    lines.push(attempt("secret-name", () => migratabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => migratabilityRatio({ name: "main", op: "status", password: "x" } as unknown as MigratabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => migratabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as MigratabilityRatioSpec)));
    lines.push(`clean ${describe(migratabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(migratabilityRatio({ name: "main", op: "configure", migratabilityfigures: [620, 1000, 350] })));
    lines.push(attempt("direct-garbage", () =>
      trap<MigratabilityRatioSpec, MigratabilityRatioResult>("migratabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<MigratabilityRatioSpec, MigratabilityRatioResult>("migratabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-migratabilityfigures", () =>
      trap<MigratabilityRatioSpec, MigratabilityRatioResult>("migratabilityRatio", { name: "other", op: "configure", migratabilityfigures: [] })));
    lines.push(`clean ${describe(migratabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(migratabilityRatio({ name: "main", op: "configure", migratabilityfigures: [620, 1000, 350] })));
    const g = gate({ question: "finish migratability-ratio?" });
    const status = migratabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
