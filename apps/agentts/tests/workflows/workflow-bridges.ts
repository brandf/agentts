// bridges trap test workflow (PM
// 2026-12-23y slice 6). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  bridges,
  type BridgesResult,
  type BridgesSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BridgesInput { mode: string; label: string }
export interface BridgesOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BridgesResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: BridgesInput,
): BridgesOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(bridges({ name: "main", op: "configure", edges: ["a-b", "b-c", "c-a", "c-d", "d-e"] })));
    lines.push(describe(bridges({ name: "main", op: "compute" })));
    lines.push(describe(bridges({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(bridges({ name: "main", op: "configure", edges: ["a-b", "b-c", "c-a", "c-d", "d-e"] })));
    lines.push(attempt("bad-op", () => bridges({ name: "main", op: "peek" } as unknown as BridgesSpec)));
    lines.push(attempt("reconfigure", () => bridges({ name: "main", op: "configure", edges: ["a-b"] })));
    lines.push(attempt("compute-before-configure", () => bridges({ name: "fresh", op: "compute" })));
    lines.push(attempt("self-loop", () => bridges({ name: "other", op: "configure", edges: ["a-a"] })));
    lines.push(attempt("duplicate-edge", () => bridges({ name: "other", op: "configure", edges: ["a-b", "b-a"] })));
    lines.push(attempt("bad-edge", () => bridges({ name: "other", op: "configure", edges: ["ab"] })));
    lines.push(attempt("edges-on-compute", () => bridges({ name: "main", op: "compute", edges: ["a-b"] })));
    lines.push(attempt("secret-name", () => bridges({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => bridges({ name: "main", op: "status", password: "x" } as unknown as BridgesSpec)));
    lines.push(attempt("unknown-field", () => bridges({ name: "main", op: "status", retries: 3 } as unknown as BridgesSpec)));
    lines.push(`clean ${describe(bridges({ name: "main", op: "compute" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(bridges({ name: "main", op: "configure", edges: ["a-b", "b-c", "c-a", "c-d", "d-e"] })));
    lines.push(attempt("direct-garbage", () =>
      trap<BridgesSpec, BridgesResult>("bridges", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BridgesSpec, BridgesResult>("bridges", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-self-loop", () =>
      trap<BridgesSpec, BridgesResult>("bridges", { name: "other", op: "configure", edges: ["a-a"] })));
    lines.push(`clean ${describe(bridges({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(bridges({ name: "main", op: "configure", edges: ["a-b", "b-c", "c-a", "c-d", "d-e"] })));
    const g = gate({ question: "finish bridges?" });
    const status = bridges({ name: "main", op: "compute" });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
