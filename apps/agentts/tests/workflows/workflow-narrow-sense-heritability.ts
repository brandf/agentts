// narrow-sense-heritability trap test workflow (sequence 2026-12-25v slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  narrowSenseHeritability,
  type NarrowSenseHeritabilityResult,
  type NarrowSenseHeritabilitySpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface NarrowSenseHeritabilityInput { mode: string; label: string }
export interface NarrowSenseHeritabilityOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: NarrowSenseHeritabilityResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: NarrowSenseHeritabilityInput,
): NarrowSenseHeritabilityOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(narrowSenseHeritability({ name: "main", op: "configure", variances: [30, 10, 60] })));
    lines.push(describe(narrowSenseHeritability({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(narrowSenseHeritability({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(narrowSenseHeritability({ name: "main", op: "configure", variances: [30, 10, 60] })));
    lines.push(attempt("bad-op", () => narrowSenseHeritability({ name: "main", op: "peek" } as unknown as NarrowSenseHeritabilitySpec)));
    lines.push(attempt("reconfigure", () => narrowSenseHeritability({ name: "main", op: "configure", variances: [30, 10, 60] })));
    lines.push(attempt("query-before-configure", () => narrowSenseHeritability({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-variances", () => narrowSenseHeritability({ name: "other", op: "configure", variances: [] } as unknown as NarrowSenseHeritabilitySpec)));
    lines.push(attempt("bad-probe", () => narrowSenseHeritability({ name: "main", op: "query", probe: 0 } as unknown as NarrowSenseHeritabilitySpec)));
    lines.push(attempt("variances-on-query", () => narrowSenseHeritability({ name: "main", op: "query", variances: [30, 10, 60], probe: 1 } as unknown as NarrowSenseHeritabilitySpec)));
    lines.push(attempt("secret-name", () => narrowSenseHeritability({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => narrowSenseHeritability({ name: "main", op: "status", password: "x" } as unknown as NarrowSenseHeritabilitySpec)));
    lines.push(attempt("unknown-field", () => narrowSenseHeritability({ name: "main", op: "status", retries: 3 } as unknown as NarrowSenseHeritabilitySpec)));
    lines.push(`clean ${describe(narrowSenseHeritability({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(narrowSenseHeritability({ name: "main", op: "configure", variances: [30, 10, 60] })));
    lines.push(attempt("direct-garbage", () =>
      trap<NarrowSenseHeritabilitySpec, NarrowSenseHeritabilityResult>("narrowSenseHeritability", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<NarrowSenseHeritabilitySpec, NarrowSenseHeritabilityResult>("narrowSenseHeritability", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-variances", () =>
      trap<NarrowSenseHeritabilitySpec, NarrowSenseHeritabilityResult>("narrowSenseHeritability", { name: "other", op: "configure", variances: [] })));
    lines.push(`clean ${describe(narrowSenseHeritability({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(narrowSenseHeritability({ name: "main", op: "configure", variances: [30, 10, 60] })));
    const g = gate({ question: "finish narrow-sense-heritability?" });
    const status = narrowSenseHeritability({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
