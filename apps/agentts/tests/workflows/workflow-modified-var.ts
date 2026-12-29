// modified-var trap test workflow (sequence 2026-12-29i slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  modifiedVar,
  type ModifiedVarResult,
  type ModifiedVarSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ModifiedVarInput { mode: string; label: string }
export interface ModifiedVarOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ModifiedVarResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ModifiedVarInput,
): ModifiedVarOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(modifiedVar({ name: "main", op: "configure", modvarfigures: [0.64, 4] })));
    lines.push(describe(modifiedVar({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(modifiedVar({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(modifiedVar({ name: "main", op: "configure", modvarfigures: [0.64, 4] })));
    lines.push(attempt("bad-op", () => modifiedVar({ name: "main", op: "peek" } as unknown as ModifiedVarSpec)));
    lines.push(attempt("reconfigure", () => modifiedVar({ name: "main", op: "configure", modvarfigures: [0.64, 4] })));
    lines.push(attempt("query-before-configure", () => modifiedVar({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-modvarfigures", () => modifiedVar({ name: "other", op: "configure", modvarfigures: [] } as unknown as ModifiedVarSpec)));
    lines.push(attempt("bad-probe", () => modifiedVar({ name: "main", op: "query", probe: 0 } as unknown as ModifiedVarSpec)));
    lines.push(attempt("modvarfigures-on-query", () => modifiedVar({ name: "main", op: "query", modvarfigures: [0.64, 4], probe: 1 } as unknown as ModifiedVarSpec)));
    lines.push(attempt("secret-name", () => modifiedVar({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => modifiedVar({ name: "main", op: "status", password: "x" } as unknown as ModifiedVarSpec)));
    lines.push(attempt("unknown-field", () => modifiedVar({ name: "main", op: "status", retries: 3 } as unknown as ModifiedVarSpec)));
    lines.push(`clean ${describe(modifiedVar({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(modifiedVar({ name: "main", op: "configure", modvarfigures: [0.64, 4] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ModifiedVarSpec, ModifiedVarResult>("modifiedVar", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ModifiedVarSpec, ModifiedVarResult>("modifiedVar", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-modvarfigures", () =>
      trap<ModifiedVarSpec, ModifiedVarResult>("modifiedVar", { name: "other", op: "configure", modvarfigures: [] })));
    lines.push(`clean ${describe(modifiedVar({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(modifiedVar({ name: "main", op: "configure", modvarfigures: [0.64, 4] })));
    const g = gate({ question: "finish modified-var?" });
    const status = modifiedVar({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
