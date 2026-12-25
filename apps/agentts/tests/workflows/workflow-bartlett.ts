// bartlett trap test workflow (PM 2026-12-24x slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  bartlett,
  type BartlettResult,
  type BartlettSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BartlettInput { mode: string; label: string }
export interface BartlettOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BartlettResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: BartlettInput,
): BartlettOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(bartlett({ name: "main", op: "configure", groups: [[2, 4, 4, 6], [1, 3, 5, 7], [10, 12, 14, 16]], alpha: 0.05 })));
    lines.push(describe(bartlett({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(bartlett({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(bartlett({ name: "main", op: "configure", groups: [[2, 4, 4, 6], [1, 3, 5, 7], [10, 12, 14, 16]], alpha: 0.05 })));
    lines.push(attempt("bad-op", () => bartlett({ name: "main", op: "peek" } as unknown as BartlettSpec)));
    lines.push(attempt("reconfigure", () => bartlett({ name: "main", op: "configure", groups: [[2, 4, 4, 6], [1, 3, 5, 7], [10, 12, 14, 16]], alpha: 0.05 })));
    lines.push(attempt("query-before-configure", () => bartlett({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-groups", () => bartlett({ name: "other", op: "configure", groups: [[1, 2]], alpha: 0.05 } as unknown as BartlettSpec)));
    lines.push(attempt("bad-alpha", () => bartlett({ name: "other", op: "configure", groups: [[2, 4, 4, 6], [1, 3, 5, 7], [10, 12, 14, 16]], alpha: 2 } as unknown as BartlettSpec)));
    lines.push(attempt("bad-probe", () => bartlett({ name: "main", op: "query", probe: 0 } as unknown as BartlettSpec)));
    lines.push(attempt("groups-on-query", () => bartlett({ name: "main", op: "query", groups: [[2, 4, 4, 6], [1, 3, 5, 7], [10, 12, 14, 16]], probe: 1 } as unknown as BartlettSpec)));
    lines.push(attempt("secret-name", () => bartlett({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => bartlett({ name: "main", op: "status", password: "x" } as unknown as BartlettSpec)));
    lines.push(attempt("unknown-field", () => bartlett({ name: "main", op: "status", retries: 3 } as unknown as BartlettSpec)));
    lines.push(`clean ${describe(bartlett({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(bartlett({ name: "main", op: "configure", groups: [[2, 4, 4, 6], [1, 3, 5, 7], [10, 12, 14, 16]], alpha: 0.05 })));
    lines.push(attempt("direct-garbage", () =>
      trap<BartlettSpec, BartlettResult>("bartlett", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BartlettSpec, BartlettResult>("bartlett", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-alpha", () =>
      trap<BartlettSpec, BartlettResult>("bartlett", { name: "other", op: "configure", groups: [[2, 4, 4, 6], [1, 3, 5, 7], [10, 12, 14, 16]], alpha: 2 })));
    lines.push(`clean ${describe(bartlett({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(bartlett({ name: "main", op: "configure", groups: [[2, 4, 4, 6], [1, 3, 5, 7], [10, 12, 14, 16]], alpha: 0.05 })));
    const g = gate({ question: "finish bartlett?" });
    const status = bartlett({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
