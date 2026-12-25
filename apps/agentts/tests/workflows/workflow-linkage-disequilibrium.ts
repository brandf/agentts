// linkage-disequilibrium trap test workflow (sequence 2026-12-25u slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  linkageDisequilibrium,
  type LinkageDisequilibriumResult,
  type LinkageDisequilibriumSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface LinkageDisequilibriumInput { mode: string; label: string }
export interface LinkageDisequilibriumOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: LinkageDisequilibriumResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: LinkageDisequilibriumInput,
): LinkageDisequilibriumOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(linkageDisequilibrium({ name: "main", op: "configure", haplotypes: [40, 10, 10, 40] })));
    lines.push(describe(linkageDisequilibrium({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(linkageDisequilibrium({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(linkageDisequilibrium({ name: "main", op: "configure", haplotypes: [40, 10, 10, 40] })));
    lines.push(attempt("bad-op", () => linkageDisequilibrium({ name: "main", op: "peek" } as unknown as LinkageDisequilibriumSpec)));
    lines.push(attempt("reconfigure", () => linkageDisequilibrium({ name: "main", op: "configure", haplotypes: [40, 10, 10, 40] })));
    lines.push(attempt("query-before-configure", () => linkageDisequilibrium({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-haplotypes", () => linkageDisequilibrium({ name: "other", op: "configure", haplotypes: [] } as unknown as LinkageDisequilibriumSpec)));
    lines.push(attempt("bad-probe", () => linkageDisequilibrium({ name: "main", op: "query", probe: 0 } as unknown as LinkageDisequilibriumSpec)));
    lines.push(attempt("haplotypes-on-query", () => linkageDisequilibrium({ name: "main", op: "query", haplotypes: [40, 10, 10, 40], probe: 1 } as unknown as LinkageDisequilibriumSpec)));
    lines.push(attempt("secret-name", () => linkageDisequilibrium({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => linkageDisequilibrium({ name: "main", op: "status", password: "x" } as unknown as LinkageDisequilibriumSpec)));
    lines.push(attempt("unknown-field", () => linkageDisequilibrium({ name: "main", op: "status", retries: 3 } as unknown as LinkageDisequilibriumSpec)));
    lines.push(`clean ${describe(linkageDisequilibrium({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(linkageDisequilibrium({ name: "main", op: "configure", haplotypes: [40, 10, 10, 40] })));
    lines.push(attempt("direct-garbage", () =>
      trap<LinkageDisequilibriumSpec, LinkageDisequilibriumResult>("linkageDisequilibrium", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<LinkageDisequilibriumSpec, LinkageDisequilibriumResult>("linkageDisequilibrium", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-haplotypes", () =>
      trap<LinkageDisequilibriumSpec, LinkageDisequilibriumResult>("linkageDisequilibrium", { name: "other", op: "configure", haplotypes: [] })));
    lines.push(`clean ${describe(linkageDisequilibrium({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(linkageDisequilibrium({ name: "main", op: "configure", haplotypes: [40, 10, 10, 40] })));
    const g = gate({ question: "finish linkage-disequilibrium?" });
    const status = linkageDisequilibrium({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
