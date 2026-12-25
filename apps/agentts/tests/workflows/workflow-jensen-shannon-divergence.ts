// jensen-shannon-divergence trap test workflow (PM 2026-12-25k slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  jensenShannonDivergence,
  type JensenShannonDivergenceResult,
  type JensenShannonDivergenceSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface JensenShannonDivergenceInput { mode: string; label: string }
export interface JensenShannonDivergenceOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: JensenShannonDivergenceResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: JensenShannonDivergenceInput,
): JensenShannonDivergenceOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(jensenShannonDivergence({ name: "main", op: "configure", firstdistribution: [0.5, 0.25, 0.25], seconddistribution: [0.25, 0.5, 0.25] })));
    lines.push(describe(jensenShannonDivergence({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(jensenShannonDivergence({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(jensenShannonDivergence({ name: "main", op: "configure", firstdistribution: [0.5, 0.25, 0.25], seconddistribution: [0.25, 0.5, 0.25] })));
    lines.push(attempt("bad-op", () => jensenShannonDivergence({ name: "main", op: "peek" } as unknown as JensenShannonDivergenceSpec)));
    lines.push(attempt("reconfigure", () => jensenShannonDivergence({ name: "main", op: "configure", firstdistribution: [0.5, 0.25, 0.25], seconddistribution: [0.25, 0.5, 0.25] })));
    lines.push(attempt("query-before-configure", () => jensenShannonDivergence({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-firstdistribution", () => jensenShannonDivergence({ name: "other", op: "configure", firstdistribution: [0.5], seconddistribution: [0.25, 0.5, 0.25] } as unknown as JensenShannonDivergenceSpec)));
    lines.push(attempt("bad-seconddistribution", () => jensenShannonDivergence({ name: "other", op: "configure", firstdistribution: [0.5, 0.25, 0.25], seconddistribution: [0.25] } as unknown as JensenShannonDivergenceSpec)));
    lines.push(attempt("bad-probe", () => jensenShannonDivergence({ name: "main", op: "query", probe: 0 } as unknown as JensenShannonDivergenceSpec)));
    lines.push(attempt("firstdistribution-on-query", () => jensenShannonDivergence({ name: "main", op: "query", firstdistribution: [0.5, 0.25, 0.25], probe: 1 } as unknown as JensenShannonDivergenceSpec)));
    lines.push(attempt("secret-name", () => jensenShannonDivergence({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => jensenShannonDivergence({ name: "main", op: "status", password: "x" } as unknown as JensenShannonDivergenceSpec)));
    lines.push(attempt("unknown-field", () => jensenShannonDivergence({ name: "main", op: "status", retries: 3 } as unknown as JensenShannonDivergenceSpec)));
    lines.push(`clean ${describe(jensenShannonDivergence({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(jensenShannonDivergence({ name: "main", op: "configure", firstdistribution: [0.5, 0.25, 0.25], seconddistribution: [0.25, 0.5, 0.25] })));
    lines.push(attempt("direct-garbage", () =>
      trap<JensenShannonDivergenceSpec, JensenShannonDivergenceResult>("jensenShannonDivergence", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<JensenShannonDivergenceSpec, JensenShannonDivergenceResult>("jensenShannonDivergence", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-seconddistribution", () =>
      trap<JensenShannonDivergenceSpec, JensenShannonDivergenceResult>("jensenShannonDivergence", { name: "other", op: "configure", firstdistribution: [0.5, 0.25, 0.25], seconddistribution: [0.25] })));
    lines.push(`clean ${describe(jensenShannonDivergence({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(jensenShannonDivergence({ name: "main", op: "configure", firstdistribution: [0.5, 0.25, 0.25], seconddistribution: [0.25, 0.5, 0.25] })));
    const g = gate({ question: "finish jensen-shannon-divergence?" });
    const status = jensenShannonDivergence({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
