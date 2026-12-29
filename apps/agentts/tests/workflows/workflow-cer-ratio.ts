// cer-ratio trap test workflow (sequence 2026-12-29d slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  cerRatio,
  type CerRatioResult,
  type CerRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CerRatioInput { mode: string; label: string }
export interface CerRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CerRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CerRatioInput,
): CerRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(cerRatio({ name: "main", op: "configure", cerfigures: [0.12, 0.06] })));
    lines.push(describe(cerRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(cerRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(cerRatio({ name: "main", op: "configure", cerfigures: [0.12, 0.06] })));
    lines.push(attempt("bad-op", () => cerRatio({ name: "main", op: "peek" } as unknown as CerRatioSpec)));
    lines.push(attempt("reconfigure", () => cerRatio({ name: "main", op: "configure", cerfigures: [0.12, 0.06] })));
    lines.push(attempt("query-before-configure", () => cerRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-cerfigures", () => cerRatio({ name: "other", op: "configure", cerfigures: [] } as unknown as CerRatioSpec)));
    lines.push(attempt("bad-probe", () => cerRatio({ name: "main", op: "query", probe: 0 } as unknown as CerRatioSpec)));
    lines.push(attempt("cerfigures-on-query", () => cerRatio({ name: "main", op: "query", cerfigures: [0.12, 0.06], probe: 1 } as unknown as CerRatioSpec)));
    lines.push(attempt("secret-name", () => cerRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => cerRatio({ name: "main", op: "status", password: "x" } as unknown as CerRatioSpec)));
    lines.push(attempt("unknown-field", () => cerRatio({ name: "main", op: "status", retries: 3 } as unknown as CerRatioSpec)));
    lines.push(`clean ${describe(cerRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(cerRatio({ name: "main", op: "configure", cerfigures: [0.12, 0.06] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CerRatioSpec, CerRatioResult>("cerRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CerRatioSpec, CerRatioResult>("cerRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-cerfigures", () =>
      trap<CerRatioSpec, CerRatioResult>("cerRatio", { name: "other", op: "configure", cerfigures: [] })));
    lines.push(`clean ${describe(cerRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(cerRatio({ name: "main", op: "configure", cerfigures: [0.12, 0.06] })));
    const g = gate({ question: "finish cer-ratio?" });
    const status = cerRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
