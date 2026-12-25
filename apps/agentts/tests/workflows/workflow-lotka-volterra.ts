// lotka-volterra trap test workflow (sequence 2026-12-25v slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  lotkaVolterra,
  type LotkaVolterraResult,
  type LotkaVolterraSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface LotkaVolterraInput { mode: string; label: string }
export interface LotkaVolterraOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: LotkaVolterraResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: LotkaVolterraInput,
): LotkaVolterraOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(lotkaVolterra({ name: "main", op: "configure", competition: [1000, 0.5, 800, 0.4] })));
    lines.push(describe(lotkaVolterra({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(lotkaVolterra({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(lotkaVolterra({ name: "main", op: "configure", competition: [1000, 0.5, 800, 0.4] })));
    lines.push(attempt("bad-op", () => lotkaVolterra({ name: "main", op: "peek" } as unknown as LotkaVolterraSpec)));
    lines.push(attempt("reconfigure", () => lotkaVolterra({ name: "main", op: "configure", competition: [1000, 0.5, 800, 0.4] })));
    lines.push(attempt("query-before-configure", () => lotkaVolterra({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-competition", () => lotkaVolterra({ name: "other", op: "configure", competition: [] } as unknown as LotkaVolterraSpec)));
    lines.push(attempt("bad-probe", () => lotkaVolterra({ name: "main", op: "query", probe: 0 } as unknown as LotkaVolterraSpec)));
    lines.push(attempt("competition-on-query", () => lotkaVolterra({ name: "main", op: "query", competition: [1000, 0.5, 800, 0.4], probe: 1 } as unknown as LotkaVolterraSpec)));
    lines.push(attempt("secret-name", () => lotkaVolterra({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => lotkaVolterra({ name: "main", op: "status", password: "x" } as unknown as LotkaVolterraSpec)));
    lines.push(attempt("unknown-field", () => lotkaVolterra({ name: "main", op: "status", retries: 3 } as unknown as LotkaVolterraSpec)));
    lines.push(`clean ${describe(lotkaVolterra({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(lotkaVolterra({ name: "main", op: "configure", competition: [1000, 0.5, 800, 0.4] })));
    lines.push(attempt("direct-garbage", () =>
      trap<LotkaVolterraSpec, LotkaVolterraResult>("lotkaVolterra", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<LotkaVolterraSpec, LotkaVolterraResult>("lotkaVolterra", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-competition", () =>
      trap<LotkaVolterraSpec, LotkaVolterraResult>("lotkaVolterra", { name: "other", op: "configure", competition: [] })));
    lines.push(`clean ${describe(lotkaVolterra({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(lotkaVolterra({ name: "main", op: "configure", competition: [1000, 0.5, 800, 0.4] })));
    const g = gate({ question: "finish lotka-volterra?" });
    const status = lotkaVolterra({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
