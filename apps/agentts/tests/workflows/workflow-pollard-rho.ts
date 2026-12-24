// pollard-rho trap test workflow (PM
// 2026-12-24k slice 5). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  pollardRho,
  type PollardRhoResult,
  type PollardRhoSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PollardRhoInput { mode: string; label: string }
export interface PollardRhoOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PollardRhoResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: PollardRhoInput,
): PollardRhoOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(pollardRho({ name: "main", op: "configure", number: 10403 })));
    lines.push(describe(pollardRho({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(pollardRho({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(pollardRho({ name: "main", op: "configure", number: 10403 })));
    lines.push(attempt("bad-op", () => pollardRho({ name: "main", op: "peek" } as unknown as PollardRhoSpec)));
    lines.push(attempt("reconfigure", () => pollardRho({ name: "main", op: "configure", number: 10403 })));
    lines.push(attempt("query-before-configure", () => pollardRho({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-number", () => pollardRho({ name: "other", op: "configure", number: 97 } as unknown as PollardRhoSpec)));
    lines.push(attempt("bad-probe", () => pollardRho({ name: "main", op: "query", probe: 0 } as unknown as PollardRhoSpec)));
    lines.push(attempt("number-on-query", () => pollardRho({ name: "main", op: "query", number: 10403, probe: 1 } as unknown as PollardRhoSpec)));
    lines.push(attempt("secret-name", () => pollardRho({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => pollardRho({ name: "main", op: "status", password: "x" } as unknown as PollardRhoSpec)));
    lines.push(attempt("unknown-field", () => pollardRho({ name: "main", op: "status", retries: 3 } as unknown as PollardRhoSpec)));
    lines.push(`clean ${describe(pollardRho({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(pollardRho({ name: "main", op: "configure", number: 10403 })));
    lines.push(attempt("direct-garbage", () =>
      trap<PollardRhoSpec, PollardRhoResult>("pollardRho", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PollardRhoSpec, PollardRhoResult>("pollardRho", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-number", () =>
      trap<PollardRhoSpec, PollardRhoResult>("pollardRho", { name: "other", op: "configure", number: 1 })));
    lines.push(`clean ${describe(pollardRho({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(pollardRho({ name: "main", op: "configure", number: 10403 })));
    const g = gate({ question: "finish pollard-rho?" });
    const status = pollardRho({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
