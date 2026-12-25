// beverton-holt-recruitment trap test workflow (sequence 2026-12-25x slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  bevertonHoltRecruitment,
  type BevertonHoltRecruitmentResult,
  type BevertonHoltRecruitmentSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BevertonHoltRecruitmentInput { mode: string; label: string }
export interface BevertonHoltRecruitmentOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BevertonHoltRecruitmentResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: BevertonHoltRecruitmentInput,
): BevertonHoltRecruitmentOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(bevertonHoltRecruitment({ name: "main", op: "configure", stock: [4, 100, 0.01] })));
    lines.push(describe(bevertonHoltRecruitment({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(bevertonHoltRecruitment({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(bevertonHoltRecruitment({ name: "main", op: "configure", stock: [4, 100, 0.01] })));
    lines.push(attempt("bad-op", () => bevertonHoltRecruitment({ name: "main", op: "peek" } as unknown as BevertonHoltRecruitmentSpec)));
    lines.push(attempt("reconfigure", () => bevertonHoltRecruitment({ name: "main", op: "configure", stock: [4, 100, 0.01] })));
    lines.push(attempt("query-before-configure", () => bevertonHoltRecruitment({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-stock", () => bevertonHoltRecruitment({ name: "other", op: "configure", stock: [] } as unknown as BevertonHoltRecruitmentSpec)));
    lines.push(attempt("bad-probe", () => bevertonHoltRecruitment({ name: "main", op: "query", probe: 0 } as unknown as BevertonHoltRecruitmentSpec)));
    lines.push(attempt("stock-on-query", () => bevertonHoltRecruitment({ name: "main", op: "query", stock: [4, 100, 0.01], probe: 1 } as unknown as BevertonHoltRecruitmentSpec)));
    lines.push(attempt("secret-name", () => bevertonHoltRecruitment({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => bevertonHoltRecruitment({ name: "main", op: "status", password: "x" } as unknown as BevertonHoltRecruitmentSpec)));
    lines.push(attempt("unknown-field", () => bevertonHoltRecruitment({ name: "main", op: "status", retries: 3 } as unknown as BevertonHoltRecruitmentSpec)));
    lines.push(`clean ${describe(bevertonHoltRecruitment({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(bevertonHoltRecruitment({ name: "main", op: "configure", stock: [4, 100, 0.01] })));
    lines.push(attempt("direct-garbage", () =>
      trap<BevertonHoltRecruitmentSpec, BevertonHoltRecruitmentResult>("bevertonHoltRecruitment", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BevertonHoltRecruitmentSpec, BevertonHoltRecruitmentResult>("bevertonHoltRecruitment", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-stock", () =>
      trap<BevertonHoltRecruitmentSpec, BevertonHoltRecruitmentResult>("bevertonHoltRecruitment", { name: "other", op: "configure", stock: [] })));
    lines.push(`clean ${describe(bevertonHoltRecruitment({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(bevertonHoltRecruitment({ name: "main", op: "configure", stock: [4, 100, 0.01] })));
    const g = gate({ question: "finish beverton-holt-recruitment?" });
    const status = bevertonHoltRecruitment({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
