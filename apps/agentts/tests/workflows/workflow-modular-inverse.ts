// modular-inverse trap test workflow (PM
// 2026-12-23z slice 3). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  modularInverse,
  type ModularInverseResult,
  type ModularInverseSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ModularInverseInput { mode: string; label: string }
export interface ModularInverseOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ModularInverseResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ModularInverseInput,
): ModularInverseOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(modularInverse({ name: "main", op: "configure", a: 17, modulus: 3120 })));
    lines.push(describe(modularInverse({ name: "main", op: "solve" })));
    lines.push(describe(modularInverse({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(modularInverse({ name: "main", op: "configure", a: 17, modulus: 3120 })));
    lines.push(attempt("bad-op", () => modularInverse({ name: "main", op: "peek" } as unknown as ModularInverseSpec)));
    lines.push(attempt("reconfigure", () => modularInverse({ name: "main", op: "configure", a: 1, modulus: 2 })));
    lines.push(attempt("solve-before-configure", () => modularInverse({ name: "fresh", op: "solve" })));
    lines.push(attempt("bad-modulus", () => modularInverse({ name: "other", op: "configure", a: 1, modulus: 1 })));
    lines.push(describe(modularInverse({ name: "nc", op: "configure", a: 6, modulus: 9 })));
    lines.push(attempt("non-coprime", () => modularInverse({ name: "nc", op: "solve" })));
    lines.push(attempt("a-on-solve", () => modularInverse({ name: "main", op: "solve", a: 1 })));
    lines.push(attempt("secret-name", () => modularInverse({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => modularInverse({ name: "main", op: "status", password: "x" } as unknown as ModularInverseSpec)));
    lines.push(attempt("unknown-field", () => modularInverse({ name: "main", op: "status", retries: 3 } as unknown as ModularInverseSpec)));
    lines.push(`clean ${describe(modularInverse({ name: "main", op: "solve" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(modularInverse({ name: "main", op: "configure", a: 17, modulus: 3120 })));
    lines.push(attempt("direct-garbage", () =>
      trap<ModularInverseSpec, ModularInverseResult>("modularInverse", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ModularInverseSpec, ModularInverseResult>("modularInverse", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-modulus", () =>
      trap<ModularInverseSpec, ModularInverseResult>("modularInverse", { name: "other", op: "configure", a: 1, modulus: 1 })));
    lines.push(`clean ${describe(modularInverse({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(modularInverse({ name: "main", op: "configure", a: 17, modulus: 3120 })));
    const g = gate({ question: "finish modular-inverse?" });
    const status = modularInverse({ name: "main", op: "solve" });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
