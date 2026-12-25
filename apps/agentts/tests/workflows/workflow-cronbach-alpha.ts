// cronbach-alpha trap test workflow (PM 2026-12-24x slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  cronbachAlpha,
  type CronbachAlphaResult,
  type CronbachAlphaSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CronbachAlphaInput { mode: string; label: string }
export interface CronbachAlphaOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CronbachAlphaResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CronbachAlphaInput,
): CronbachAlphaOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(cronbachAlpha({ name: "main", op: "configure", items: [[4, 5, 4], [3, 3, 4], [5, 5, 5], [2, 3, 2], [4, 4, 3], [1, 2, 1]] })));
    lines.push(describe(cronbachAlpha({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(cronbachAlpha({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(cronbachAlpha({ name: "main", op: "configure", items: [[4, 5, 4], [3, 3, 4], [5, 5, 5], [2, 3, 2], [4, 4, 3], [1, 2, 1]] })));
    lines.push(attempt("bad-op", () => cronbachAlpha({ name: "main", op: "peek" } as unknown as CronbachAlphaSpec)));
    lines.push(attempt("reconfigure", () => cronbachAlpha({ name: "main", op: "configure", items: [[4, 5, 4], [3, 3, 4], [5, 5, 5], [2, 3, 2], [4, 4, 3], [1, 2, 1]] })));
    lines.push(attempt("query-before-configure", () => cronbachAlpha({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-items", () => cronbachAlpha({ name: "other", op: "configure", items: [[1, 2]] } as unknown as CronbachAlphaSpec)));
    lines.push(attempt("bad-probe", () => cronbachAlpha({ name: "main", op: "query", probe: 0 } as unknown as CronbachAlphaSpec)));
    lines.push(attempt("items-on-query", () => cronbachAlpha({ name: "main", op: "query", items: [[4, 5, 4], [3, 3, 4], [5, 5, 5], [2, 3, 2], [4, 4, 3], [1, 2, 1]], probe: 1 } as unknown as CronbachAlphaSpec)));
    lines.push(attempt("secret-name", () => cronbachAlpha({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => cronbachAlpha({ name: "main", op: "status", password: "x" } as unknown as CronbachAlphaSpec)));
    lines.push(attempt("unknown-field", () => cronbachAlpha({ name: "main", op: "status", retries: 3 } as unknown as CronbachAlphaSpec)));
    lines.push(`clean ${describe(cronbachAlpha({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(cronbachAlpha({ name: "main", op: "configure", items: [[4, 5, 4], [3, 3, 4], [5, 5, 5], [2, 3, 2], [4, 4, 3], [1, 2, 1]] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CronbachAlphaSpec, CronbachAlphaResult>("cronbachAlpha", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CronbachAlphaSpec, CronbachAlphaResult>("cronbachAlpha", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-items", () =>
      trap<CronbachAlphaSpec, CronbachAlphaResult>("cronbachAlpha", { name: "other", op: "configure", items: [[1, 2]] })));
    lines.push(`clean ${describe(cronbachAlpha({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(cronbachAlpha({ name: "main", op: "configure", items: [[4, 5, 4], [3, 3, 4], [5, 5, 5], [2, 3, 2], [4, 4, 3], [1, 2, 1]] })));
    const g = gate({ question: "finish cronbach-alpha?" });
    const status = cronbachAlpha({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
