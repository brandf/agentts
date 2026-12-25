// youden-index trap test workflow (PM 2026-12-25c slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  youdenIndex,
  type YoudenIndexResult,
  type YoudenIndexSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface YoudenIndexInput { mode: string; label: string }
export interface YoudenIndexOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: YoudenIndexResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: YoudenIndexInput,
): YoudenIndexOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(youdenIndex({ name: "main", op: "configure", sensitivities: [0.6, 0.8, 0.9, 0.95], specificities: [0.95, 0.85, 0.7, 0.5] })));
    lines.push(describe(youdenIndex({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(youdenIndex({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(youdenIndex({ name: "main", op: "configure", sensitivities: [0.6, 0.8, 0.9, 0.95], specificities: [0.95, 0.85, 0.7, 0.5] })));
    lines.push(attempt("bad-op", () => youdenIndex({ name: "main", op: "peek" } as unknown as YoudenIndexSpec)));
    lines.push(attempt("reconfigure", () => youdenIndex({ name: "main", op: "configure", sensitivities: [0.6, 0.8, 0.9, 0.95], specificities: [0.95, 0.85, 0.7, 0.5] })));
    lines.push(attempt("query-before-configure", () => youdenIndex({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-sensitivities", () => youdenIndex({ name: "other", op: "configure", sensitivities: [0.6], specificities: [0.95, 0.85, 0.7, 0.5] } as unknown as YoudenIndexSpec)));
    lines.push(attempt("bad-specificities", () => youdenIndex({ name: "other", op: "configure", sensitivities: [0.6, 0.8, 0.9, 0.95], specificities: [0.95] } as unknown as YoudenIndexSpec)));
    lines.push(attempt("bad-probe", () => youdenIndex({ name: "main", op: "query", probe: 0 } as unknown as YoudenIndexSpec)));
    lines.push(attempt("sensitivities-on-query", () => youdenIndex({ name: "main", op: "query", sensitivities: [0.6, 0.8, 0.9, 0.95], probe: 1 } as unknown as YoudenIndexSpec)));
    lines.push(attempt("secret-name", () => youdenIndex({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => youdenIndex({ name: "main", op: "status", password: "x" } as unknown as YoudenIndexSpec)));
    lines.push(attempt("unknown-field", () => youdenIndex({ name: "main", op: "status", retries: 3 } as unknown as YoudenIndexSpec)));
    lines.push(`clean ${describe(youdenIndex({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(youdenIndex({ name: "main", op: "configure", sensitivities: [0.6, 0.8, 0.9, 0.95], specificities: [0.95, 0.85, 0.7, 0.5] })));
    lines.push(attempt("direct-garbage", () =>
      trap<YoudenIndexSpec, YoudenIndexResult>("youdenIndex", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<YoudenIndexSpec, YoudenIndexResult>("youdenIndex", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-specificities", () =>
      trap<YoudenIndexSpec, YoudenIndexResult>("youdenIndex", { name: "other", op: "configure", sensitivities: [0.6, 0.8, 0.9, 0.95], specificities: [0.95] })));
    lines.push(`clean ${describe(youdenIndex({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(youdenIndex({ name: "main", op: "configure", sensitivities: [0.6, 0.8, 0.9, 0.95], specificities: [0.95, 0.85, 0.7, 0.5] })));
    const g = gate({ question: "finish youden-index?" });
    const status = youdenIndex({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
