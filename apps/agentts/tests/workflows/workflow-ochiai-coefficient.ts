// ochiai-coefficient trap test workflow (PM 2026-12-25m slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  ochiaiCoefficient,
  type OchiaiCoefficientResult,
  type OchiaiCoefficientSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface OchiaiCoefficientInput { mode: string; label: string }
export interface OchiaiCoefficientOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: OchiaiCoefficientResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: OchiaiCoefficientInput,
): OchiaiCoefficientOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(ochiaiCoefficient({ name: "main", op: "configure", firstset: [1, 2, 3, 4], secondset: [3, 4, 5, 6, 7, 8] })));
    lines.push(describe(ochiaiCoefficient({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(ochiaiCoefficient({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(ochiaiCoefficient({ name: "main", op: "configure", firstset: [1, 2, 3, 4], secondset: [3, 4, 5, 6, 7, 8] })));
    lines.push(attempt("bad-op", () => ochiaiCoefficient({ name: "main", op: "peek" } as unknown as OchiaiCoefficientSpec)));
    lines.push(attempt("reconfigure", () => ochiaiCoefficient({ name: "main", op: "configure", firstset: [1, 2, 3, 4], secondset: [3, 4, 5, 6, 7, 8] })));
    lines.push(attempt("query-before-configure", () => ochiaiCoefficient({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-firstset", () => ochiaiCoefficient({ name: "other", op: "configure", firstset: [], secondset: [3, 4, 5, 6, 7, 8] } as unknown as OchiaiCoefficientSpec)));
    lines.push(attempt("bad-secondset", () => ochiaiCoefficient({ name: "other", op: "configure", firstset: [1, 2, 3, 4], secondset: [] } as unknown as OchiaiCoefficientSpec)));
    lines.push(attempt("bad-probe", () => ochiaiCoefficient({ name: "main", op: "query", probe: 0 } as unknown as OchiaiCoefficientSpec)));
    lines.push(attempt("firstset-on-query", () => ochiaiCoefficient({ name: "main", op: "query", firstset: [1, 2, 3, 4], probe: 1 } as unknown as OchiaiCoefficientSpec)));
    lines.push(attempt("secret-name", () => ochiaiCoefficient({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => ochiaiCoefficient({ name: "main", op: "status", password: "x" } as unknown as OchiaiCoefficientSpec)));
    lines.push(attempt("unknown-field", () => ochiaiCoefficient({ name: "main", op: "status", retries: 3 } as unknown as OchiaiCoefficientSpec)));
    lines.push(`clean ${describe(ochiaiCoefficient({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(ochiaiCoefficient({ name: "main", op: "configure", firstset: [1, 2, 3, 4], secondset: [3, 4, 5, 6, 7, 8] })));
    lines.push(attempt("direct-garbage", () =>
      trap<OchiaiCoefficientSpec, OchiaiCoefficientResult>("ochiaiCoefficient", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<OchiaiCoefficientSpec, OchiaiCoefficientResult>("ochiaiCoefficient", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-secondset", () =>
      trap<OchiaiCoefficientSpec, OchiaiCoefficientResult>("ochiaiCoefficient", { name: "other", op: "configure", firstset: [1, 2, 3, 4], secondset: [] })));
    lines.push(`clean ${describe(ochiaiCoefficient({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(ochiaiCoefficient({ name: "main", op: "configure", firstset: [1, 2, 3, 4], secondset: [3, 4, 5, 6, 7, 8] })));
    const g = gate({ question: "finish ochiai-coefficient?" });
    const status = ochiaiCoefficient({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
