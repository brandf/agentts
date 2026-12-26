// return-on-capital-employed trap test workflow (sequence 2026-12-25ah slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  returnOnCapitalEmployed,
  type ReturnOnCapitalEmployedResult,
  type ReturnOnCapitalEmployedSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ReturnOnCapitalEmployedInput { mode: string; label: string }
export interface ReturnOnCapitalEmployedOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ReturnOnCapitalEmployedResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ReturnOnCapitalEmployedInput,
): ReturnOnCapitalEmployedOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(returnOnCapitalEmployed({ name: "main", op: "configure", rocefigures: [54, 360, 18] })));
    lines.push(describe(returnOnCapitalEmployed({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(returnOnCapitalEmployed({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(returnOnCapitalEmployed({ name: "main", op: "configure", rocefigures: [54, 360, 18] })));
    lines.push(attempt("bad-op", () => returnOnCapitalEmployed({ name: "main", op: "peek" } as unknown as ReturnOnCapitalEmployedSpec)));
    lines.push(attempt("reconfigure", () => returnOnCapitalEmployed({ name: "main", op: "configure", rocefigures: [54, 360, 18] })));
    lines.push(attempt("query-before-configure", () => returnOnCapitalEmployed({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-rocefigures", () => returnOnCapitalEmployed({ name: "other", op: "configure", rocefigures: [] } as unknown as ReturnOnCapitalEmployedSpec)));
    lines.push(attempt("bad-probe", () => returnOnCapitalEmployed({ name: "main", op: "query", probe: 0 } as unknown as ReturnOnCapitalEmployedSpec)));
    lines.push(attempt("rocefigures-on-query", () => returnOnCapitalEmployed({ name: "main", op: "query", rocefigures: [54, 360, 18], probe: 1 } as unknown as ReturnOnCapitalEmployedSpec)));
    lines.push(attempt("secret-name", () => returnOnCapitalEmployed({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => returnOnCapitalEmployed({ name: "main", op: "status", password: "x" } as unknown as ReturnOnCapitalEmployedSpec)));
    lines.push(attempt("unknown-field", () => returnOnCapitalEmployed({ name: "main", op: "status", retries: 3 } as unknown as ReturnOnCapitalEmployedSpec)));
    lines.push(`clean ${describe(returnOnCapitalEmployed({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(returnOnCapitalEmployed({ name: "main", op: "configure", rocefigures: [54, 360, 18] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ReturnOnCapitalEmployedSpec, ReturnOnCapitalEmployedResult>("returnOnCapitalEmployed", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ReturnOnCapitalEmployedSpec, ReturnOnCapitalEmployedResult>("returnOnCapitalEmployed", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-rocefigures", () =>
      trap<ReturnOnCapitalEmployedSpec, ReturnOnCapitalEmployedResult>("returnOnCapitalEmployed", { name: "other", op: "configure", rocefigures: [] })));
    lines.push(`clean ${describe(returnOnCapitalEmployed({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(returnOnCapitalEmployed({ name: "main", op: "configure", rocefigures: [54, 360, 18] })));
    const g = gate({ question: "finish return-on-capital-employed?" });
    const status = returnOnCapitalEmployed({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
