// henderson-hasselbalch-equation trap test workflow (sequence 2026-12-25y slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  hendersonHasselbalchEquation,
  type HendersonHasselbalchEquationResult,
  type HendersonHasselbalchEquationSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface HendersonHasselbalchEquationInput { mode: string; label: string }
export interface HendersonHasselbalchEquationOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: HendersonHasselbalchEquationResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: HendersonHasselbalchEquationInput,
): HendersonHasselbalchEquationOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(hendersonHasselbalchEquation({ name: "main", op: "configure", buffer: [6.1, 24, 1.2] })));
    lines.push(describe(hendersonHasselbalchEquation({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(hendersonHasselbalchEquation({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(hendersonHasselbalchEquation({ name: "main", op: "configure", buffer: [6.1, 24, 1.2] })));
    lines.push(attempt("bad-op", () => hendersonHasselbalchEquation({ name: "main", op: "peek" } as unknown as HendersonHasselbalchEquationSpec)));
    lines.push(attempt("reconfigure", () => hendersonHasselbalchEquation({ name: "main", op: "configure", buffer: [6.1, 24, 1.2] })));
    lines.push(attempt("query-before-configure", () => hendersonHasselbalchEquation({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-buffer", () => hendersonHasselbalchEquation({ name: "other", op: "configure", buffer: [] } as unknown as HendersonHasselbalchEquationSpec)));
    lines.push(attempt("bad-probe", () => hendersonHasselbalchEquation({ name: "main", op: "query", probe: 0 } as unknown as HendersonHasselbalchEquationSpec)));
    lines.push(attempt("buffer-on-query", () => hendersonHasselbalchEquation({ name: "main", op: "query", buffer: [6.1, 24, 1.2], probe: 1 } as unknown as HendersonHasselbalchEquationSpec)));
    lines.push(attempt("secret-name", () => hendersonHasselbalchEquation({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => hendersonHasselbalchEquation({ name: "main", op: "status", password: "x" } as unknown as HendersonHasselbalchEquationSpec)));
    lines.push(attempt("unknown-field", () => hendersonHasselbalchEquation({ name: "main", op: "status", retries: 3 } as unknown as HendersonHasselbalchEquationSpec)));
    lines.push(`clean ${describe(hendersonHasselbalchEquation({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(hendersonHasselbalchEquation({ name: "main", op: "configure", buffer: [6.1, 24, 1.2] })));
    lines.push(attempt("direct-garbage", () =>
      trap<HendersonHasselbalchEquationSpec, HendersonHasselbalchEquationResult>("hendersonHasselbalchEquation", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<HendersonHasselbalchEquationSpec, HendersonHasselbalchEquationResult>("hendersonHasselbalchEquation", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-buffer", () =>
      trap<HendersonHasselbalchEquationSpec, HendersonHasselbalchEquationResult>("hendersonHasselbalchEquation", { name: "other", op: "configure", buffer: [] })));
    lines.push(`clean ${describe(hendersonHasselbalchEquation({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(hendersonHasselbalchEquation({ name: "main", op: "configure", buffer: [6.1, 24, 1.2] })));
    const g = gate({ question: "finish henderson-hasselbalch-equation?" });
    const status = hendersonHasselbalchEquation({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
