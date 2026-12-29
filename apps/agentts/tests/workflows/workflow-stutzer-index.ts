// stutzer-index trap test workflow (sequence 2026-12-29b slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  stutzerIndex,
  type StutzerIndexResult,
  type StutzerIndexSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface StutzerIndexInput { mode: string; label: string }
export interface StutzerIndexOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: StutzerIndexResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: StutzerIndexInput,
): StutzerIndexOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(stutzerIndex({ name: "main", op: "configure", stutzerfigures: [0.08, 0.04] })));
    lines.push(describe(stutzerIndex({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(stutzerIndex({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(stutzerIndex({ name: "main", op: "configure", stutzerfigures: [0.08, 0.04] })));
    lines.push(attempt("bad-op", () => stutzerIndex({ name: "main", op: "peek" } as unknown as StutzerIndexSpec)));
    lines.push(attempt("reconfigure", () => stutzerIndex({ name: "main", op: "configure", stutzerfigures: [0.08, 0.04] })));
    lines.push(attempt("query-before-configure", () => stutzerIndex({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-stutzerfigures", () => stutzerIndex({ name: "other", op: "configure", stutzerfigures: [] } as unknown as StutzerIndexSpec)));
    lines.push(attempt("bad-probe", () => stutzerIndex({ name: "main", op: "query", probe: 0 } as unknown as StutzerIndexSpec)));
    lines.push(attempt("stutzerfigures-on-query", () => stutzerIndex({ name: "main", op: "query", stutzerfigures: [0.08, 0.04], probe: 1 } as unknown as StutzerIndexSpec)));
    lines.push(attempt("secret-name", () => stutzerIndex({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => stutzerIndex({ name: "main", op: "status", password: "x" } as unknown as StutzerIndexSpec)));
    lines.push(attempt("unknown-field", () => stutzerIndex({ name: "main", op: "status", retries: 3 } as unknown as StutzerIndexSpec)));
    lines.push(`clean ${describe(stutzerIndex({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(stutzerIndex({ name: "main", op: "configure", stutzerfigures: [0.08, 0.04] })));
    lines.push(attempt("direct-garbage", () =>
      trap<StutzerIndexSpec, StutzerIndexResult>("stutzerIndex", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<StutzerIndexSpec, StutzerIndexResult>("stutzerIndex", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-stutzerfigures", () =>
      trap<StutzerIndexSpec, StutzerIndexResult>("stutzerIndex", { name: "other", op: "configure", stutzerfigures: [] })));
    lines.push(`clean ${describe(stutzerIndex({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(stutzerIndex({ name: "main", op: "configure", stutzerfigures: [0.08, 0.04] })));
    const g = gate({ question: "finish stutzer-index?" });
    const status = stutzerIndex({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
