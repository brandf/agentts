// margalef-index trap test workflow (PM 2026-12-25n slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  margalefIndex,
  type MargalefIndexResult,
  type MargalefIndexSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface MargalefIndexInput { mode: string; label: string }
export interface MargalefIndexOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: MargalefIndexResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: MargalefIndexInput,
): MargalefIndexOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(margalefIndex({ name: "main", op: "configure", counts: [5, 15, 25, 35, 20] })));
    lines.push(describe(margalefIndex({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(margalefIndex({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(margalefIndex({ name: "main", op: "configure", counts: [5, 15, 25, 35, 20] })));
    lines.push(attempt("bad-op", () => margalefIndex({ name: "main", op: "peek" } as unknown as MargalefIndexSpec)));
    lines.push(attempt("reconfigure", () => margalefIndex({ name: "main", op: "configure", counts: [5, 15, 25, 35, 20] })));
    lines.push(attempt("query-before-configure", () => margalefIndex({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-counts", () => margalefIndex({ name: "other", op: "configure", counts: [] } as unknown as MargalefIndexSpec)));
    lines.push(attempt("bad-probe", () => margalefIndex({ name: "main", op: "query", probe: 0 } as unknown as MargalefIndexSpec)));
    lines.push(attempt("counts-on-query", () => margalefIndex({ name: "main", op: "query", counts: [5, 15, 25, 35, 20], probe: 1 } as unknown as MargalefIndexSpec)));
    lines.push(attempt("secret-name", () => margalefIndex({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => margalefIndex({ name: "main", op: "status", password: "x" } as unknown as MargalefIndexSpec)));
    lines.push(attempt("unknown-field", () => margalefIndex({ name: "main", op: "status", retries: 3 } as unknown as MargalefIndexSpec)));
    lines.push(`clean ${describe(margalefIndex({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(margalefIndex({ name: "main", op: "configure", counts: [5, 15, 25, 35, 20] })));
    lines.push(attempt("direct-garbage", () =>
      trap<MargalefIndexSpec, MargalefIndexResult>("margalefIndex", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<MargalefIndexSpec, MargalefIndexResult>("margalefIndex", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-counts", () =>
      trap<MargalefIndexSpec, MargalefIndexResult>("margalefIndex", { name: "other", op: "configure", counts: [] })));
    lines.push(`clean ${describe(margalefIndex({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(margalefIndex({ name: "main", op: "configure", counts: [5, 15, 25, 35, 20] })));
    const g = gate({ question: "finish margalef-index?" });
    const status = margalefIndex({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
