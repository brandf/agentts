// splay-tree trap test workflow (PM
// 2026-12-24c slice 2). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  splayTree,
  type SplayTreeResult,
  type SplayTreeSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SplayTreeInput { mode: string; label: string }
export interface SplayTreeOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SplayTreeResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SplayTreeInput,
): SplayTreeOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(splayTree({ name: "main", op: "configure", keys: [8, 3, 10, 1, 6, 14, 4, 7, 13] })));
    lines.push(describe(splayTree({ name: "main", op: "query", target: 6 })));
    lines.push(describe(splayTree({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(splayTree({ name: "main", op: "configure", keys: [8, 3, 10, 1, 6, 14, 4, 7, 13] })));
    lines.push(attempt("bad-op", () => splayTree({ name: "main", op: "peek" } as unknown as SplayTreeSpec)));
    lines.push(attempt("reconfigure", () => splayTree({ name: "main", op: "configure", keys: [1] })));
    lines.push(attempt("query-before-configure", () => splayTree({ name: "fresh", op: "query", target: 1 })));
    lines.push(attempt("duplicate-key", () => splayTree({ name: "other", op: "configure", keys: [1, 1] })));
    lines.push(attempt("empty-keys", () => splayTree({ name: "other", op: "configure", keys: [] })));
    lines.push(attempt("missing-target", () => splayTree({ name: "main", op: "query", target: 99 })));
    lines.push(attempt("keys-on-query", () => splayTree({ name: "main", op: "query", target: 6, keys: [6] })));
    lines.push(attempt("secret-name", () => splayTree({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => splayTree({ name: "main", op: "status", password: "x" } as unknown as SplayTreeSpec)));
    lines.push(attempt("unknown-field", () => splayTree({ name: "main", op: "status", retries: 3 } as unknown as SplayTreeSpec)));
    lines.push(`clean ${describe(splayTree({ name: "main", op: "query", target: 6 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(splayTree({ name: "main", op: "configure", keys: [8, 3, 10, 1, 6, 14, 4, 7, 13] })));
    lines.push(attempt("direct-garbage", () =>
      trap<SplayTreeSpec, SplayTreeResult>("splayTree", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SplayTreeSpec, SplayTreeResult>("splayTree", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-duplicate", () =>
      trap<SplayTreeSpec, SplayTreeResult>("splayTree", { name: "other", op: "configure", keys: [1, 1] })));
    lines.push(`clean ${describe(splayTree({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(splayTree({ name: "main", op: "configure", keys: [8, 3, 10, 1, 6, 14, 4, 7, 13] })));
    const g = gate({ question: "finish splay-tree?" });
    const status = splayTree({ name: "main", op: "query", target: 6 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
