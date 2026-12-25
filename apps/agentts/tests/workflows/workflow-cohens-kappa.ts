// cohens-kappa trap test workflow (PM
// 2026-12-24n slice 1). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  cohensKappa,
  type CohensKappaResult,
  type CohensKappaSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CohensKappaInput { mode: string; label: string }
export interface CohensKappaOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CohensKappaResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CohensKappaInput,
): CohensKappaOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(cohensKappa({ name: "main", op: "configure", raterA: [0, 0, 1, 1, 2, 2, 0, 1], raterB: [0, 1, 1, 1, 2, 0, 0, 1], categories: 3 })));
    lines.push(describe(cohensKappa({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(cohensKappa({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(cohensKappa({ name: "main", op: "configure", raterA: [0, 0, 1, 1, 2, 2, 0, 1], raterB: [0, 1, 1, 1, 2, 0, 0, 1], categories: 3 })));
    lines.push(attempt("bad-op", () => cohensKappa({ name: "main", op: "peek" } as unknown as CohensKappaSpec)));
    lines.push(attempt("reconfigure", () => cohensKappa({ name: "main", op: "configure", raterA: [0, 0, 1, 1, 2, 2, 0, 1], raterB: [0, 1, 1, 1, 2, 0, 0, 1], categories: 3 })));
    lines.push(attempt("query-before-configure", () => cohensKappa({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-raterA", () => cohensKappa({ name: "other", op: "configure", raterA: [0, "x"], raterB: [0, 1], categories: 3 } as unknown as CohensKappaSpec)));
    lines.push(attempt("bad-raterB", () => cohensKappa({ name: "other", op: "configure", raterA: [0, 1], raterB: [0], categories: 3 } as unknown as CohensKappaSpec)));
    lines.push(attempt("bad-probe", () => cohensKappa({ name: "main", op: "query", probe: 0 } as unknown as CohensKappaSpec)));
    lines.push(attempt("raterA-on-query", () => cohensKappa({ name: "main", op: "query", raterA: [0, 1], probe: 1 } as unknown as CohensKappaSpec)));
    lines.push(attempt("secret-name", () => cohensKappa({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => cohensKappa({ name: "main", op: "status", password: "x" } as unknown as CohensKappaSpec)));
    lines.push(attempt("unknown-field", () => cohensKappa({ name: "main", op: "status", retries: 3 } as unknown as CohensKappaSpec)));
    lines.push(`clean ${describe(cohensKappa({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(cohensKappa({ name: "main", op: "configure", raterA: [0, 0, 1, 1, 2, 2, 0, 1], raterB: [0, 1, 1, 1, 2, 0, 0, 1], categories: 3 })));
    lines.push(attempt("direct-garbage", () =>
      trap<CohensKappaSpec, CohensKappaResult>("cohensKappa", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CohensKappaSpec, CohensKappaResult>("cohensKappa", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-categories", () =>
      trap<CohensKappaSpec, CohensKappaResult>("cohensKappa", { name: "other", op: "configure", raterA: [0, 1], raterB: [0, 1], categories: 1 })));
    lines.push(`clean ${describe(cohensKappa({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(cohensKappa({ name: "main", op: "configure", raterA: [0, 0, 1, 1, 2, 2, 0, 1], raterB: [0, 1, 1, 1, 2, 0, 0, 1], categories: 3 })));
    const g = gate({ question: "finish cohens-kappa?" });
    const status = cohensKappa({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
