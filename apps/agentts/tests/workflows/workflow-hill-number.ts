// hill-number trap test workflow (PM 2026-12-25o slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  hillNumber,
  type HillNumberResult,
  type HillNumberSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface HillNumberInput { mode: string; label: string }
export interface HillNumberOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: HillNumberResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: HillNumberInput,
): HillNumberOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(hillNumber({ name: "main", op: "configure", counts: [10, 20, 30, 40], hillorder: 2 })));
    lines.push(describe(hillNumber({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(hillNumber({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(hillNumber({ name: "main", op: "configure", counts: [10, 20, 30, 40], hillorder: 2 })));
    lines.push(attempt("bad-op", () => hillNumber({ name: "main", op: "peek" } as unknown as HillNumberSpec)));
    lines.push(attempt("reconfigure", () => hillNumber({ name: "main", op: "configure", counts: [10, 20, 30, 40], hillorder: 2 })));
    lines.push(attempt("query-before-configure", () => hillNumber({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-counts", () => hillNumber({ name: "other", op: "configure", counts: [], hillorder: 2 } as unknown as HillNumberSpec)));
    lines.push(attempt("bad-hillorder", () => hillNumber({ name: "other", op: "configure", counts: [10, 20, 30, 40], hillorder: 5 } as unknown as HillNumberSpec)));
    lines.push(attempt("bad-probe", () => hillNumber({ name: "main", op: "query", probe: 0 } as unknown as HillNumberSpec)));
    lines.push(attempt("counts-on-query", () => hillNumber({ name: "main", op: "query", counts: [10, 20, 30, 40], probe: 1 } as unknown as HillNumberSpec)));
    lines.push(attempt("secret-name", () => hillNumber({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => hillNumber({ name: "main", op: "status", password: "x" } as unknown as HillNumberSpec)));
    lines.push(attempt("unknown-field", () => hillNumber({ name: "main", op: "status", retries: 3 } as unknown as HillNumberSpec)));
    lines.push(`clean ${describe(hillNumber({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(hillNumber({ name: "main", op: "configure", counts: [10, 20, 30, 40], hillorder: 2 })));
    lines.push(attempt("direct-garbage", () =>
      trap<HillNumberSpec, HillNumberResult>("hillNumber", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<HillNumberSpec, HillNumberResult>("hillNumber", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-hillorder", () =>
      trap<HillNumberSpec, HillNumberResult>("hillNumber", { name: "other", op: "configure", counts: [10, 20, 30, 40], hillorder: 5 })));
    lines.push(`clean ${describe(hillNumber({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(hillNumber({ name: "main", op: "configure", counts: [10, 20, 30, 40], hillorder: 2 })));
    const g = gate({ question: "finish hill-number?" });
    const status = hillNumber({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
