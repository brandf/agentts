// enterprise-value-multiple trap test workflow (sequence 2026-12-25ai slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  enterpriseValueMultiple,
  type EnterpriseValueMultipleResult,
  type EnterpriseValueMultipleSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface EnterpriseValueMultipleInput { mode: string; label: string }
export interface EnterpriseValueMultipleOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: EnterpriseValueMultipleResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: EnterpriseValueMultipleInput,
): EnterpriseValueMultipleOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(enterpriseValueMultiple({ name: "main", op: "configure", evfigures: [900, 100, 300] })));
    lines.push(describe(enterpriseValueMultiple({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(enterpriseValueMultiple({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(enterpriseValueMultiple({ name: "main", op: "configure", evfigures: [900, 100, 300] })));
    lines.push(attempt("bad-op", () => enterpriseValueMultiple({ name: "main", op: "peek" } as unknown as EnterpriseValueMultipleSpec)));
    lines.push(attempt("reconfigure", () => enterpriseValueMultiple({ name: "main", op: "configure", evfigures: [900, 100, 300] })));
    lines.push(attempt("query-before-configure", () => enterpriseValueMultiple({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-evfigures", () => enterpriseValueMultiple({ name: "other", op: "configure", evfigures: [] } as unknown as EnterpriseValueMultipleSpec)));
    lines.push(attempt("bad-probe", () => enterpriseValueMultiple({ name: "main", op: "query", probe: 0 } as unknown as EnterpriseValueMultipleSpec)));
    lines.push(attempt("evfigures-on-query", () => enterpriseValueMultiple({ name: "main", op: "query", evfigures: [900, 100, 300], probe: 1 } as unknown as EnterpriseValueMultipleSpec)));
    lines.push(attempt("secret-name", () => enterpriseValueMultiple({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => enterpriseValueMultiple({ name: "main", op: "status", password: "x" } as unknown as EnterpriseValueMultipleSpec)));
    lines.push(attempt("unknown-field", () => enterpriseValueMultiple({ name: "main", op: "status", retries: 3 } as unknown as EnterpriseValueMultipleSpec)));
    lines.push(`clean ${describe(enterpriseValueMultiple({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(enterpriseValueMultiple({ name: "main", op: "configure", evfigures: [900, 100, 300] })));
    lines.push(attempt("direct-garbage", () =>
      trap<EnterpriseValueMultipleSpec, EnterpriseValueMultipleResult>("enterpriseValueMultiple", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<EnterpriseValueMultipleSpec, EnterpriseValueMultipleResult>("enterpriseValueMultiple", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-evfigures", () =>
      trap<EnterpriseValueMultipleSpec, EnterpriseValueMultipleResult>("enterpriseValueMultiple", { name: "other", op: "configure", evfigures: [] })));
    lines.push(`clean ${describe(enterpriseValueMultiple({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(enterpriseValueMultiple({ name: "main", op: "configure", evfigures: [900, 100, 300] })));
    const g = gate({ question: "finish enterprise-value-multiple?" });
    const status = enterpriseValueMultiple({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
