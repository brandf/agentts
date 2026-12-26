// sales-to-working-capital trap test workflow (sequence 2026-12-25aj slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  salesToWorkingCapital,
  type SalesToWorkingCapitalResult,
  type SalesToWorkingCapitalSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SalesToWorkingCapitalInput { mode: string; label: string }
export interface SalesToWorkingCapitalOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SalesToWorkingCapitalResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SalesToWorkingCapitalInput,
): SalesToWorkingCapitalOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(salesToWorkingCapital({ name: "main", op: "configure", saleswcfigures: [900, 300, 100] })));
    lines.push(describe(salesToWorkingCapital({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(salesToWorkingCapital({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(salesToWorkingCapital({ name: "main", op: "configure", saleswcfigures: [900, 300, 100] })));
    lines.push(attempt("bad-op", () => salesToWorkingCapital({ name: "main", op: "peek" } as unknown as SalesToWorkingCapitalSpec)));
    lines.push(attempt("reconfigure", () => salesToWorkingCapital({ name: "main", op: "configure", saleswcfigures: [900, 300, 100] })));
    lines.push(attempt("query-before-configure", () => salesToWorkingCapital({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-saleswcfigures", () => salesToWorkingCapital({ name: "other", op: "configure", saleswcfigures: [] } as unknown as SalesToWorkingCapitalSpec)));
    lines.push(attempt("bad-probe", () => salesToWorkingCapital({ name: "main", op: "query", probe: 0 } as unknown as SalesToWorkingCapitalSpec)));
    lines.push(attempt("saleswcfigures-on-query", () => salesToWorkingCapital({ name: "main", op: "query", saleswcfigures: [900, 300, 100], probe: 1 } as unknown as SalesToWorkingCapitalSpec)));
    lines.push(attempt("secret-name", () => salesToWorkingCapital({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => salesToWorkingCapital({ name: "main", op: "status", password: "x" } as unknown as SalesToWorkingCapitalSpec)));
    lines.push(attempt("unknown-field", () => salesToWorkingCapital({ name: "main", op: "status", retries: 3 } as unknown as SalesToWorkingCapitalSpec)));
    lines.push(`clean ${describe(salesToWorkingCapital({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(salesToWorkingCapital({ name: "main", op: "configure", saleswcfigures: [900, 300, 100] })));
    lines.push(attempt("direct-garbage", () =>
      trap<SalesToWorkingCapitalSpec, SalesToWorkingCapitalResult>("salesToWorkingCapital", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SalesToWorkingCapitalSpec, SalesToWorkingCapitalResult>("salesToWorkingCapital", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-saleswcfigures", () =>
      trap<SalesToWorkingCapitalSpec, SalesToWorkingCapitalResult>("salesToWorkingCapital", { name: "other", op: "configure", saleswcfigures: [] })));
    lines.push(`clean ${describe(salesToWorkingCapital({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(salesToWorkingCapital({ name: "main", op: "configure", saleswcfigures: [900, 300, 100] })));
    const g = gate({ question: "finish sales-to-working-capital?" });
    const status = salesToWorkingCapital({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
