// nernst-potential trap test workflow (sequence 2026-12-25x slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  nernstPotential,
  type NernstPotentialResult,
  type NernstPotentialSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface NernstPotentialInput { mode: string; label: string }
export interface NernstPotentialOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: NernstPotentialResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: NernstPotentialInput,
): NernstPotentialOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(nernstPotential({ name: "main", op: "configure", gradient: [1, 310, 100, 10] })));
    lines.push(describe(nernstPotential({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(nernstPotential({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(nernstPotential({ name: "main", op: "configure", gradient: [1, 310, 100, 10] })));
    lines.push(attempt("bad-op", () => nernstPotential({ name: "main", op: "peek" } as unknown as NernstPotentialSpec)));
    lines.push(attempt("reconfigure", () => nernstPotential({ name: "main", op: "configure", gradient: [1, 310, 100, 10] })));
    lines.push(attempt("query-before-configure", () => nernstPotential({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-gradient", () => nernstPotential({ name: "other", op: "configure", gradient: [] } as unknown as NernstPotentialSpec)));
    lines.push(attempt("bad-probe", () => nernstPotential({ name: "main", op: "query", probe: 0 } as unknown as NernstPotentialSpec)));
    lines.push(attempt("gradient-on-query", () => nernstPotential({ name: "main", op: "query", gradient: [1, 310, 100, 10], probe: 1 } as unknown as NernstPotentialSpec)));
    lines.push(attempt("secret-name", () => nernstPotential({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => nernstPotential({ name: "main", op: "status", password: "x" } as unknown as NernstPotentialSpec)));
    lines.push(attempt("unknown-field", () => nernstPotential({ name: "main", op: "status", retries: 3 } as unknown as NernstPotentialSpec)));
    lines.push(`clean ${describe(nernstPotential({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(nernstPotential({ name: "main", op: "configure", gradient: [1, 310, 100, 10] })));
    lines.push(attempt("direct-garbage", () =>
      trap<NernstPotentialSpec, NernstPotentialResult>("nernstPotential", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<NernstPotentialSpec, NernstPotentialResult>("nernstPotential", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-gradient", () =>
      trap<NernstPotentialSpec, NernstPotentialResult>("nernstPotential", { name: "other", op: "configure", gradient: [] })));
    lines.push(`clean ${describe(nernstPotential({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(nernstPotential({ name: "main", op: "configure", gradient: [1, 310, 100, 10] })));
    const g = gate({ question: "finish nernst-potential?" });
    const status = nernstPotential({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
