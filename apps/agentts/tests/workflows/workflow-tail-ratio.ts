// tail-ratio trap test workflow (sequence 2026-12-29h slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  tailRatio,
  type TailRatioResult,
  type TailRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface TailRatioInput { mode: string; label: string }
export interface TailRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: TailRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: TailRatioInput,
): TailRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(tailRatio({ name: "main", op: "configure", tailratiofigures: [0.24, 0.12] })));
    lines.push(describe(tailRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(tailRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(tailRatio({ name: "main", op: "configure", tailratiofigures: [0.24, 0.12] })));
    lines.push(attempt("bad-op", () => tailRatio({ name: "main", op: "peek" } as unknown as TailRatioSpec)));
    lines.push(attempt("reconfigure", () => tailRatio({ name: "main", op: "configure", tailratiofigures: [0.24, 0.12] })));
    lines.push(attempt("query-before-configure", () => tailRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-tailratiofigures", () => tailRatio({ name: "other", op: "configure", tailratiofigures: [] } as unknown as TailRatioSpec)));
    lines.push(attempt("bad-probe", () => tailRatio({ name: "main", op: "query", probe: 0 } as unknown as TailRatioSpec)));
    lines.push(attempt("tailratiofigures-on-query", () => tailRatio({ name: "main", op: "query", tailratiofigures: [0.24, 0.12], probe: 1 } as unknown as TailRatioSpec)));
    lines.push(attempt("secret-name", () => tailRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => tailRatio({ name: "main", op: "status", password: "x" } as unknown as TailRatioSpec)));
    lines.push(attempt("unknown-field", () => tailRatio({ name: "main", op: "status", retries: 3 } as unknown as TailRatioSpec)));
    lines.push(`clean ${describe(tailRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(tailRatio({ name: "main", op: "configure", tailratiofigures: [0.24, 0.12] })));
    lines.push(attempt("direct-garbage", () =>
      trap<TailRatioSpec, TailRatioResult>("tailRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<TailRatioSpec, TailRatioResult>("tailRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-tailratiofigures", () =>
      trap<TailRatioSpec, TailRatioResult>("tailRatio", { name: "other", op: "configure", tailratiofigures: [] })));
    lines.push(`clean ${describe(tailRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(tailRatio({ name: "main", op: "configure", tailratiofigures: [0.24, 0.12] })));
    const g = gate({ question: "finish tail-ratio?" });
    const status = tailRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
