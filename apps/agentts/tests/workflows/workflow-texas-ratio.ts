// texas-ratio trap test workflow (sequence 2026-12-25am slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  texasRatio,
  type TexasRatioResult,
  type TexasRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface TexasRatioInput { mode: string; label: string }
export interface TexasRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: TexasRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: TexasRatioInput,
): TexasRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(texasRatio({ name: "main", op: "configure", texasfigures: [72, 90, 30] })));
    lines.push(describe(texasRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(texasRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(texasRatio({ name: "main", op: "configure", texasfigures: [72, 90, 30] })));
    lines.push(attempt("bad-op", () => texasRatio({ name: "main", op: "peek" } as unknown as TexasRatioSpec)));
    lines.push(attempt("reconfigure", () => texasRatio({ name: "main", op: "configure", texasfigures: [72, 90, 30] })));
    lines.push(attempt("query-before-configure", () => texasRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-texasfigures", () => texasRatio({ name: "other", op: "configure", texasfigures: [] } as unknown as TexasRatioSpec)));
    lines.push(attempt("bad-probe", () => texasRatio({ name: "main", op: "query", probe: 0 } as unknown as TexasRatioSpec)));
    lines.push(attempt("texasfigures-on-query", () => texasRatio({ name: "main", op: "query", texasfigures: [72, 90, 30], probe: 1 } as unknown as TexasRatioSpec)));
    lines.push(attempt("secret-name", () => texasRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => texasRatio({ name: "main", op: "status", password: "x" } as unknown as TexasRatioSpec)));
    lines.push(attempt("unknown-field", () => texasRatio({ name: "main", op: "status", retries: 3 } as unknown as TexasRatioSpec)));
    lines.push(`clean ${describe(texasRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(texasRatio({ name: "main", op: "configure", texasfigures: [72, 90, 30] })));
    lines.push(attempt("direct-garbage", () =>
      trap<TexasRatioSpec, TexasRatioResult>("texasRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<TexasRatioSpec, TexasRatioResult>("texasRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-texasfigures", () =>
      trap<TexasRatioSpec, TexasRatioResult>("texasRatio", { name: "other", op: "configure", texasfigures: [] })));
    lines.push(`clean ${describe(texasRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(texasRatio({ name: "main", op: "configure", texasfigures: [72, 90, 30] })));
    const g = gate({ question: "finish texas-ratio?" });
    const status = texasRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
