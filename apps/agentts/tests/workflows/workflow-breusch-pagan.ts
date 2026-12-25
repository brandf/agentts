// breusch-pagan trap test workflow (PM 2026-12-24w slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  breuschPagan,
  type BreuschPaganResult,
  type BreuschPaganSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BreuschPaganInput { mode: string; label: string }
export interface BreuschPaganOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BreuschPaganResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: BreuschPaganInput,
): BreuschPaganOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(breuschPagan({ name: "main", op: "configure", inputs: [0, 1, 2, 3, 4, 5, 6, 7], targets: [1, 2, 2, 4, 5, 7, 9, 12], alpha: 0.05 })));
    lines.push(describe(breuschPagan({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(breuschPagan({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(breuschPagan({ name: "main", op: "configure", inputs: [0, 1, 2, 3, 4, 5, 6, 7], targets: [1, 2, 2, 4, 5, 7, 9, 12], alpha: 0.05 })));
    lines.push(attempt("bad-op", () => breuschPagan({ name: "main", op: "peek" } as unknown as BreuschPaganSpec)));
    lines.push(attempt("reconfigure", () => breuschPagan({ name: "main", op: "configure", inputs: [0, 1, 2, 3, 4, 5, 6, 7], targets: [1, 2, 2, 4, 5, 7, 9, 12], alpha: 0.05 })));
    lines.push(attempt("query-before-configure", () => breuschPagan({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-inputs", () => breuschPagan({ name: "other", op: "configure", inputs: [0, 1, 2], targets: [1, 2, 2, 4, 5, 7, 9, 12], alpha: 0.05 } as unknown as BreuschPaganSpec)));
    lines.push(attempt("bad-targets", () => breuschPagan({ name: "other", op: "configure", inputs: [0, 1, 2, 3, 4, 5, 6, 7], targets: [1, 2, 2], alpha: 0.05 } as unknown as BreuschPaganSpec)));
    lines.push(attempt("bad-alpha", () => breuschPagan({ name: "other", op: "configure", inputs: [0, 1, 2, 3, 4, 5, 6, 7], targets: [1, 2, 2, 4, 5, 7, 9, 12], alpha: 0 } as unknown as BreuschPaganSpec)));
    lines.push(attempt("bad-probe", () => breuschPagan({ name: "main", op: "query", probe: 0 } as unknown as BreuschPaganSpec)));
    lines.push(attempt("inputs-on-query", () => breuschPagan({ name: "main", op: "query", inputs: [0, 1, 2, 3, 4, 5, 6, 7], probe: 1 } as unknown as BreuschPaganSpec)));
    lines.push(attempt("secret-name", () => breuschPagan({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => breuschPagan({ name: "main", op: "status", password: "x" } as unknown as BreuschPaganSpec)));
    lines.push(attempt("unknown-field", () => breuschPagan({ name: "main", op: "status", retries: 3 } as unknown as BreuschPaganSpec)));
    lines.push(`clean ${describe(breuschPagan({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(breuschPagan({ name: "main", op: "configure", inputs: [0, 1, 2, 3, 4, 5, 6, 7], targets: [1, 2, 2, 4, 5, 7, 9, 12], alpha: 0.05 })));
    lines.push(attempt("direct-garbage", () =>
      trap<BreuschPaganSpec, BreuschPaganResult>("breuschPagan", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BreuschPaganSpec, BreuschPaganResult>("breuschPagan", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-alpha", () =>
      trap<BreuschPaganSpec, BreuschPaganResult>("breuschPagan", { name: "other", op: "configure", inputs: [0, 1, 2, 3, 4, 5, 6, 7], targets: [1, 2, 2, 4, 5, 7, 9, 12], alpha: 0 })));
    lines.push(`clean ${describe(breuschPagan({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(breuschPagan({ name: "main", op: "configure", inputs: [0, 1, 2, 3, 4, 5, 6, 7], targets: [1, 2, 2, 4, 5, 7, 9, 12], alpha: 0.05 })));
    const g = gate({ question: "finish breusch-pagan?" });
    const status = breuschPagan({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
