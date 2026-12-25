// gwet-ac1 trap test workflow (PM 2026-12-25i slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  gwetAc1,
  type GwetAc1Result,
  type GwetAc1Spec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface GwetAc1Input { mode: string; label: string }
export interface GwetAc1Out { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: GwetAc1Result): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: GwetAc1Input,
): GwetAc1Out {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(gwetAc1({ name: "main", op: "configure", bothpositive: 40, firstonly: 10, secondonly: 5, bothnegative: 45 })));
    lines.push(describe(gwetAc1({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(gwetAc1({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(gwetAc1({ name: "main", op: "configure", bothpositive: 40, firstonly: 10, secondonly: 5, bothnegative: 45 })));
    lines.push(attempt("bad-op", () => gwetAc1({ name: "main", op: "peek" } as unknown as GwetAc1Spec)));
    lines.push(attempt("reconfigure", () => gwetAc1({ name: "main", op: "configure", bothpositive: 40, firstonly: 10, secondonly: 5, bothnegative: 45 })));
    lines.push(attempt("query-before-configure", () => gwetAc1({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-bothpositive", () => gwetAc1({ name: "other", op: "configure", bothpositive: -1, firstonly: 10, secondonly: 5, bothnegative: 45 } as unknown as GwetAc1Spec)));
    lines.push(attempt("bad-firstonly", () => gwetAc1({ name: "other", op: "configure", bothpositive: 40, firstonly: -1, secondonly: 5, bothnegative: 45 } as unknown as GwetAc1Spec)));
    lines.push(attempt("bad-secondonly", () => gwetAc1({ name: "other", op: "configure", bothpositive: 40, firstonly: 10, secondonly: -1, bothnegative: 45 } as unknown as GwetAc1Spec)));
    lines.push(attempt("bad-bothnegative", () => gwetAc1({ name: "other", op: "configure", bothpositive: 40, firstonly: 10, secondonly: 5, bothnegative: -1 } as unknown as GwetAc1Spec)));
    lines.push(attempt("bad-probe", () => gwetAc1({ name: "main", op: "query", probe: 0 } as unknown as GwetAc1Spec)));
    lines.push(attempt("bothpositive-on-query", () => gwetAc1({ name: "main", op: "query", bothpositive: 40, probe: 1 } as unknown as GwetAc1Spec)));
    lines.push(attempt("secret-name", () => gwetAc1({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => gwetAc1({ name: "main", op: "status", password: "x" } as unknown as GwetAc1Spec)));
    lines.push(attempt("unknown-field", () => gwetAc1({ name: "main", op: "status", retries: 3 } as unknown as GwetAc1Spec)));
    lines.push(`clean ${describe(gwetAc1({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(gwetAc1({ name: "main", op: "configure", bothpositive: 40, firstonly: 10, secondonly: 5, bothnegative: 45 })));
    lines.push(attempt("direct-garbage", () =>
      trap<GwetAc1Spec, GwetAc1Result>("gwetAc1", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<GwetAc1Spec, GwetAc1Result>("gwetAc1", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-bothnegative", () =>
      trap<GwetAc1Spec, GwetAc1Result>("gwetAc1", { name: "other", op: "configure", bothpositive: 40, firstonly: 10, secondonly: 5, bothnegative: -1 })));
    lines.push(`clean ${describe(gwetAc1({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(gwetAc1({ name: "main", op: "configure", bothpositive: 40, firstonly: 10, secondonly: 5, bothnegative: 45 })));
    const g = gate({ question: "finish gwet-ac1?" });
    const status = gwetAc1({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
