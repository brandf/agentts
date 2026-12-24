// baby-step-giant-step trap test workflow (PM
// 2026-12-24k slice 7). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  babyStepGiantStep,
  type BabyStepGiantStepResult,
  type BabyStepGiantStepSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BabyStepGiantStepInput { mode: string; label: string }
export interface BabyStepGiantStepOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BabyStepGiantStepResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: BabyStepGiantStepInput,
): BabyStepGiantStepOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(babyStepGiantStep({ name: "main", op: "configure", base: 4, target: 20, modulus: 101 })));
    lines.push(describe(babyStepGiantStep({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(babyStepGiantStep({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(babyStepGiantStep({ name: "main", op: "configure", base: 4, target: 20, modulus: 101 })));
    lines.push(attempt("bad-op", () => babyStepGiantStep({ name: "main", op: "peek" } as unknown as BabyStepGiantStepSpec)));
    lines.push(attempt("reconfigure", () => babyStepGiantStep({ name: "main", op: "configure", base: 4, target: 20, modulus: 101 })));
    lines.push(attempt("query-before-configure", () => babyStepGiantStep({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-base", () => babyStepGiantStep({ name: "other", op: "configure", base: 1, target: 20, modulus: 101 } as unknown as BabyStepGiantStepSpec)));
    lines.push(attempt("bad-target", () => babyStepGiantStep({ name: "other", op: "configure", base: 4, target: 0, modulus: 101 } as unknown as BabyStepGiantStepSpec)));
    lines.push(attempt("bad-modulus", () => babyStepGiantStep({ name: "other", op: "configure", base: 4, target: 20, modulus: 100 } as unknown as BabyStepGiantStepSpec)));
    lines.push(attempt("bad-probe", () => babyStepGiantStep({ name: "main", op: "query", probe: 0 } as unknown as BabyStepGiantStepSpec)));
    lines.push(attempt("base-on-query", () => babyStepGiantStep({ name: "main", op: "query", base: 4, probe: 1 } as unknown as BabyStepGiantStepSpec)));
    lines.push(attempt("secret-name", () => babyStepGiantStep({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => babyStepGiantStep({ name: "main", op: "status", password: "x" } as unknown as BabyStepGiantStepSpec)));
    lines.push(attempt("unknown-field", () => babyStepGiantStep({ name: "main", op: "status", retries: 3 } as unknown as BabyStepGiantStepSpec)));
    lines.push(`clean ${describe(babyStepGiantStep({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(babyStepGiantStep({ name: "main", op: "configure", base: 4, target: 20, modulus: 101 })));
    lines.push(attempt("direct-garbage", () =>
      trap<BabyStepGiantStepSpec, BabyStepGiantStepResult>("babyStepGiantStep", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BabyStepGiantStepSpec, BabyStepGiantStepResult>("babyStepGiantStep", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-target", () =>
      trap<BabyStepGiantStepSpec, BabyStepGiantStepResult>("babyStepGiantStep", { name: "other", op: "configure", base: 4, target: 2, modulus: 101 })));
    lines.push(`clean ${describe(babyStepGiantStep({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(babyStepGiantStep({ name: "main", op: "configure", base: 4, target: 20, modulus: 101 })));
    const g = gate({ question: "finish baby-step-giant-step?" });
    const status = babyStepGiantStep({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
