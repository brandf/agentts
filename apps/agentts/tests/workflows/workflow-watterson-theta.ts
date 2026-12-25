// watterson-theta trap test workflow (sequence 2026-12-25u slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  wattersonTheta,
  type WattersonThetaResult,
  type WattersonThetaSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface WattersonThetaInput { mode: string; label: string }
export interface WattersonThetaOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: WattersonThetaResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: WattersonThetaInput,
): WattersonThetaOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(wattersonTheta({ name: "main", op: "configure", segregating: 18, samplesize: 20, length: 1000 })));
    lines.push(describe(wattersonTheta({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(wattersonTheta({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(wattersonTheta({ name: "main", op: "configure", segregating: 18, samplesize: 20, length: 1000 })));
    lines.push(attempt("bad-op", () => wattersonTheta({ name: "main", op: "peek" } as unknown as WattersonThetaSpec)));
    lines.push(attempt("reconfigure", () => wattersonTheta({ name: "main", op: "configure", segregating: 18, samplesize: 20, length: 1000 })));
    lines.push(attempt("query-before-configure", () => wattersonTheta({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-segregating", () => wattersonTheta({ name: "other", op: "configure", segregating: 0, samplesize: 20, length: 1000 } as unknown as WattersonThetaSpec)));
    lines.push(attempt("bad-samplesize", () => wattersonTheta({ name: "other", op: "configure", segregating: 18, samplesize: 0, length: 1000 } as unknown as WattersonThetaSpec)));
    lines.push(attempt("bad-length", () => wattersonTheta({ name: "other", op: "configure", segregating: 18, samplesize: 20, length: 0 } as unknown as WattersonThetaSpec)));
    lines.push(attempt("bad-probe", () => wattersonTheta({ name: "main", op: "query", probe: 0 } as unknown as WattersonThetaSpec)));
    lines.push(attempt("segregating-on-query", () => wattersonTheta({ name: "main", op: "query", segregating: 18, probe: 1 } as unknown as WattersonThetaSpec)));
    lines.push(attempt("secret-name", () => wattersonTheta({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => wattersonTheta({ name: "main", op: "status", password: "x" } as unknown as WattersonThetaSpec)));
    lines.push(attempt("unknown-field", () => wattersonTheta({ name: "main", op: "status", retries: 3 } as unknown as WattersonThetaSpec)));
    lines.push(`clean ${describe(wattersonTheta({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(wattersonTheta({ name: "main", op: "configure", segregating: 18, samplesize: 20, length: 1000 })));
    lines.push(attempt("direct-garbage", () =>
      trap<WattersonThetaSpec, WattersonThetaResult>("wattersonTheta", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<WattersonThetaSpec, WattersonThetaResult>("wattersonTheta", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-length", () =>
      trap<WattersonThetaSpec, WattersonThetaResult>("wattersonTheta", { name: "other", op: "configure", segregating: 18, samplesize: 20, length: 0 })));
    lines.push(`clean ${describe(wattersonTheta({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(wattersonTheta({ name: "main", op: "configure", segregating: 18, samplesize: 20, length: 1000 })));
    const g = gate({ question: "finish watterson-theta?" });
    const status = wattersonTheta({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
