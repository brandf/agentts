// principal-component trap test workflow (PM
// 2026-12-23u slice 3). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  principalComponent,
  type PrincipalComponentResult,
  type PrincipalComponentSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PrincipalComponentInput { mode: string; label: string }
export interface PrincipalComponentOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PrincipalComponentResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:points=${r.points.join(";") || "-"}:components=${r.components.join(";") || "-"}`;
}

export default function run(
  input: PrincipalComponentInput,
): PrincipalComponentOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(principalComponent({ name: "emb", op: "add-point", id: "a", x: 2, y: 1 })));
    lines.push(describe(principalComponent({ name: "emb", op: "add-point", id: "b", x: 1, y: 2 })));
    lines.push(describe(principalComponent({ name: "emb", op: "add-point", id: "c", x: -1, y: -2 })));
    lines.push(describe(principalComponent({ name: "emb", op: "add-point", id: "d", x: -2, y: -1 })));
    lines.push(describe(principalComponent({ name: "emb", op: "compute" })));
    lines.push(describe(principalComponent({ name: "emb", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(principalComponent({ name: "emb", op: "add-point", id: "a", x: 2, y: 1 })));
    lines.push(describe(principalComponent({ name: "emb", op: "add-point", id: "b", x: 1, y: 2 })));
    lines.push(describe(principalComponent({ name: "flat", op: "add-point", id: "a", x: 1, y: 1 })));
    lines.push(describe(principalComponent({ name: "flat", op: "add-point", id: "b", x: 1, y: 1 })));
    lines.push(attempt("bad-op", () => principalComponent({ name: "emb", op: "peek" } as unknown as PrincipalComponentSpec)));
    lines.push(attempt("duplicate-point", () => principalComponent({ name: "emb", op: "add-point", id: "a", x: 0, y: 0 })));
    lines.push(attempt("compute-too-few", () => principalComponent({ name: "fresh", op: "compute" })));
    lines.push(attempt("zero-variance", () => principalComponent({ name: "flat", op: "compute" })));
    lines.push(attempt("bad-x", () => principalComponent({ name: "emb", op: "add-point", id: "q", x: "east", y: 0 } as unknown as PrincipalComponentSpec)));
    lines.push(attempt("x-on-compute", () => principalComponent({ name: "emb", op: "compute", x: 1 })));
    lines.push(attempt("secret-name", () => principalComponent({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => principalComponent({ name: "emb", op: "status", password: "x" } as unknown as PrincipalComponentSpec)));
    lines.push(attempt("unknown-field", () => principalComponent({ name: "emb", op: "status", retries: 3 } as unknown as PrincipalComponentSpec)));
    lines.push(`clean ${describe(principalComponent({ name: "emb", op: "compute" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(principalComponent({ name: "emb", op: "add-point", id: "a", x: 2, y: 1 })));
    lines.push(attempt("direct-garbage", () =>
      trap<PrincipalComponentSpec, PrincipalComponentResult>("principalComponent", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PrincipalComponentSpec, PrincipalComponentResult>("principalComponent", { name: "emb", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-x", () =>
      trap<PrincipalComponentSpec, PrincipalComponentResult>("principalComponent", { name: "emb", op: "add-point", id: "q", x: "east", y: 0 })));
    lines.push(`clean ${describe(principalComponent({ name: "emb", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(principalComponent({ name: "emb", op: "add-point", id: "a", x: 2, y: 1 })));
    lines.push(describe(principalComponent({ name: "emb", op: "add-point", id: "b", x: -2, y: -1 })));
    const g = gate({ question: "finish principal-component?" });
    const status = principalComponent({ name: "emb", op: "compute" });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
