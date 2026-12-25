// mcintosh-index trap test workflow (PM 2026-12-25q slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  mcintoshIndex,
  type McintoshIndexResult,
  type McintoshIndexSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface McintoshIndexInput { mode: string; label: string }
export interface McintoshIndexOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: McintoshIndexResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: McintoshIndexInput,
): McintoshIndexOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(mcintoshIndex({ name: "main", op: "configure", counts: [10, 20, 30, 40] })));
    lines.push(describe(mcintoshIndex({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(mcintoshIndex({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(mcintoshIndex({ name: "main", op: "configure", counts: [10, 20, 30, 40] })));
    lines.push(attempt("bad-op", () => mcintoshIndex({ name: "main", op: "peek" } as unknown as McintoshIndexSpec)));
    lines.push(attempt("reconfigure", () => mcintoshIndex({ name: "main", op: "configure", counts: [10, 20, 30, 40] })));
    lines.push(attempt("query-before-configure", () => mcintoshIndex({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-counts", () => mcintoshIndex({ name: "other", op: "configure", counts: [] } as unknown as McintoshIndexSpec)));
    lines.push(attempt("bad-probe", () => mcintoshIndex({ name: "main", op: "query", probe: 0 } as unknown as McintoshIndexSpec)));
    lines.push(attempt("counts-on-query", () => mcintoshIndex({ name: "main", op: "query", counts: [10, 20, 30, 40], probe: 1 } as unknown as McintoshIndexSpec)));
    lines.push(attempt("secret-name", () => mcintoshIndex({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => mcintoshIndex({ name: "main", op: "status", password: "x" } as unknown as McintoshIndexSpec)));
    lines.push(attempt("unknown-field", () => mcintoshIndex({ name: "main", op: "status", retries: 3 } as unknown as McintoshIndexSpec)));
    lines.push(`clean ${describe(mcintoshIndex({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(mcintoshIndex({ name: "main", op: "configure", counts: [10, 20, 30, 40] })));
    lines.push(attempt("direct-garbage", () =>
      trap<McintoshIndexSpec, McintoshIndexResult>("mcintoshIndex", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<McintoshIndexSpec, McintoshIndexResult>("mcintoshIndex", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-counts", () =>
      trap<McintoshIndexSpec, McintoshIndexResult>("mcintoshIndex", { name: "other", op: "configure", counts: [] })));
    lines.push(`clean ${describe(mcintoshIndex({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(mcintoshIndex({ name: "main", op: "configure", counts: [10, 20, 30, 40] })));
    const g = gate({ question: "finish mcintosh-index?" });
    const status = mcintoshIndex({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
