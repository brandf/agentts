// misra-gries trap test workflow (PM
// 2026-12-24g slice 3). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  misraGries,
  type MisraGriesResult,
  type MisraGriesSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface MisraGriesInput { mode: string; label: string }
export interface MisraGriesOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: MisraGriesResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: MisraGriesInput,
): MisraGriesOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(misraGries({ name: "main", op: "configure", capacity: 3, events: ["alpha", "beta", "alpha", "gamma", "alpha", "beta", "delta", "alpha", "epsilon", "beta", "alpha", "zeta"] })));
    lines.push(describe(misraGries({ name: "main", op: "query", probe: "alpha" })));
    lines.push(describe(misraGries({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(misraGries({ name: "main", op: "configure", capacity: 3, events: ["alpha", "beta", "alpha", "gamma", "alpha", "beta", "delta", "alpha", "epsilon", "beta", "alpha", "zeta"] })));
    lines.push(attempt("bad-op", () => misraGries({ name: "main", op: "peek" } as unknown as MisraGriesSpec)));
    lines.push(attempt("reconfigure", () => misraGries({ name: "main", op: "configure", capacity: 3, events: ["alpha", "beta", "alpha", "gamma", "alpha", "beta", "delta", "alpha", "epsilon", "beta", "alpha", "zeta"] })));
    lines.push(attempt("query-before-configure", () => misraGries({ name: "fresh", op: "query", probe: "alpha" })));
    lines.push(attempt("bad-capacity", () => misraGries({ name: "other", op: "configure", capacity: 0, events: ["alpha"] })));
    lines.push(attempt("bad-events", () => misraGries({ name: "other", op: "configure", capacity: 3, events: ["Alpha"] })));
    lines.push(attempt("bad-probe", () => misraGries({ name: "main", op: "query", probe: "Alpha!" })));
    lines.push(attempt("capacity-on-query", () => misraGries({ name: "main", op: "query", capacity: 3, probe: "alpha" })));
    lines.push(attempt("secret-name", () => misraGries({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => misraGries({ name: "main", op: "status", password: "x" } as unknown as MisraGriesSpec)));
    lines.push(attempt("unknown-field", () => misraGries({ name: "main", op: "status", retries: 3 } as unknown as MisraGriesSpec)));
    lines.push(`clean ${describe(misraGries({ name: "main", op: "query", probe: "alpha" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(misraGries({ name: "main", op: "configure", capacity: 3, events: ["alpha", "beta", "alpha", "gamma", "alpha", "beta", "delta", "alpha", "epsilon", "beta", "alpha", "zeta"] })));
    lines.push(attempt("direct-garbage", () =>
      trap<MisraGriesSpec, MisraGriesResult>("misraGries", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<MisraGriesSpec, MisraGriesResult>("misraGries", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-capacity", () =>
      trap<MisraGriesSpec, MisraGriesResult>("misraGries", { name: "other", op: "configure", capacity: 0, events: ["alpha"] })));
    lines.push(`clean ${describe(misraGries({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(misraGries({ name: "main", op: "configure", capacity: 3, events: ["alpha", "beta", "alpha", "gamma", "alpha", "beta", "delta", "alpha", "epsilon", "beta", "alpha", "zeta"] })));
    const g = gate({ question: "finish misra-gries?" });
    const status = misraGries({ name: "main", op: "query", probe: "alpha" });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
