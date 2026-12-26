// jensen-alpha trap test workflow (sequence 2026-12-25aa slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  jensenAlpha,
  type JensenAlphaResult,
  type JensenAlphaSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface JensenAlphaInput { mode: string; label: string }
export interface JensenAlphaOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: JensenAlphaResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: JensenAlphaInput,
): JensenAlphaOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(jensenAlpha({ name: "main", op: "configure", performance: [0.15, 0.03, 1.2, 0.11] })));
    lines.push(describe(jensenAlpha({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(jensenAlpha({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(jensenAlpha({ name: "main", op: "configure", performance: [0.15, 0.03, 1.2, 0.11] })));
    lines.push(attempt("bad-op", () => jensenAlpha({ name: "main", op: "peek" } as unknown as JensenAlphaSpec)));
    lines.push(attempt("reconfigure", () => jensenAlpha({ name: "main", op: "configure", performance: [0.15, 0.03, 1.2, 0.11] })));
    lines.push(attempt("query-before-configure", () => jensenAlpha({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-performance", () => jensenAlpha({ name: "other", op: "configure", performance: [] } as unknown as JensenAlphaSpec)));
    lines.push(attempt("bad-probe", () => jensenAlpha({ name: "main", op: "query", probe: 0 } as unknown as JensenAlphaSpec)));
    lines.push(attempt("performance-on-query", () => jensenAlpha({ name: "main", op: "query", performance: [0.15, 0.03, 1.2, 0.11], probe: 1 } as unknown as JensenAlphaSpec)));
    lines.push(attempt("secret-name", () => jensenAlpha({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => jensenAlpha({ name: "main", op: "status", password: "x" } as unknown as JensenAlphaSpec)));
    lines.push(attempt("unknown-field", () => jensenAlpha({ name: "main", op: "status", retries: 3 } as unknown as JensenAlphaSpec)));
    lines.push(`clean ${describe(jensenAlpha({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(jensenAlpha({ name: "main", op: "configure", performance: [0.15, 0.03, 1.2, 0.11] })));
    lines.push(attempt("direct-garbage", () =>
      trap<JensenAlphaSpec, JensenAlphaResult>("jensenAlpha", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<JensenAlphaSpec, JensenAlphaResult>("jensenAlpha", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-performance", () =>
      trap<JensenAlphaSpec, JensenAlphaResult>("jensenAlpha", { name: "other", op: "configure", performance: [] })));
    lines.push(`clean ${describe(jensenAlpha({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(jensenAlpha({ name: "main", op: "configure", performance: [0.15, 0.03, 1.2, 0.11] })));
    const g = gate({ question: "finish jensen-alpha?" });
    const status = jensenAlpha({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
