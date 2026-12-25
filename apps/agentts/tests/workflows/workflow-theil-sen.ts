// theil-sen trap test workflow (PM 2026-12-24v slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  theilSen,
  type TheilSenResult,
  type TheilSenSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface TheilSenInput { mode: string; label: string }
export interface TheilSenOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: TheilSenResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: TheilSenInput,
): TheilSenOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(theilSen({ name: "main", op: "configure", inputs: [0, 1, 2, 3, 4, 5], targets: [1, 3, 4, 7, 9, 20] })));
    lines.push(describe(theilSen({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(theilSen({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(theilSen({ name: "main", op: "configure", inputs: [0, 1, 2, 3, 4, 5], targets: [1, 3, 4, 7, 9, 20] })));
    lines.push(attempt("bad-op", () => theilSen({ name: "main", op: "peek" } as unknown as TheilSenSpec)));
    lines.push(attempt("reconfigure", () => theilSen({ name: "main", op: "configure", inputs: [0, 1, 2, 3, 4, 5], targets: [1, 3, 4, 7, 9, 20] })));
    lines.push(attempt("query-before-configure", () => theilSen({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-inputs", () => theilSen({ name: "other", op: "configure", inputs: [0], targets: [1, 3, 4, 7, 9, 20] } as unknown as TheilSenSpec)));
    lines.push(attempt("bad-targets", () => theilSen({ name: "other", op: "configure", inputs: [0, 1, 2, 3, 4, 5], targets: [1] } as unknown as TheilSenSpec)));
    lines.push(attempt("bad-probe", () => theilSen({ name: "main", op: "query", probe: 0 } as unknown as TheilSenSpec)));
    lines.push(attempt("inputs-on-query", () => theilSen({ name: "main", op: "query", inputs: [0, 1, 2, 3, 4, 5], probe: 1 } as unknown as TheilSenSpec)));
    lines.push(attempt("secret-name", () => theilSen({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => theilSen({ name: "main", op: "status", password: "x" } as unknown as TheilSenSpec)));
    lines.push(attempt("unknown-field", () => theilSen({ name: "main", op: "status", retries: 3 } as unknown as TheilSenSpec)));
    lines.push(`clean ${describe(theilSen({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(theilSen({ name: "main", op: "configure", inputs: [0, 1, 2, 3, 4, 5], targets: [1, 3, 4, 7, 9, 20] })));
    lines.push(attempt("direct-garbage", () =>
      trap<TheilSenSpec, TheilSenResult>("theilSen", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<TheilSenSpec, TheilSenResult>("theilSen", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-targets", () =>
      trap<TheilSenSpec, TheilSenResult>("theilSen", { name: "other", op: "configure", inputs: [0, 1, 2, 3, 4, 5], targets: [1] })));
    lines.push(`clean ${describe(theilSen({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(theilSen({ name: "main", op: "configure", inputs: [0, 1, 2, 3, 4, 5], targets: [1, 3, 4, 7, 9, 20] })));
    const g = gate({ question: "finish theil-sen?" });
    const status = theilSen({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
