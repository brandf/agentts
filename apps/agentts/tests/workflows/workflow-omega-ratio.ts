// omega-ratio trap test workflow (sequence 2026-12-25ab slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  omegaRatio,
  type OmegaRatioResult,
  type OmegaRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface OmegaRatioInput { mode: string; label: string }
export interface OmegaRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: OmegaRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: OmegaRatioInput,
): OmegaRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(omegaRatio({ name: "main", op: "configure", threshold: [0.24, 0.16, 0.04] })));
    lines.push(describe(omegaRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(omegaRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(omegaRatio({ name: "main", op: "configure", threshold: [0.24, 0.16, 0.04] })));
    lines.push(attempt("bad-op", () => omegaRatio({ name: "main", op: "peek" } as unknown as OmegaRatioSpec)));
    lines.push(attempt("reconfigure", () => omegaRatio({ name: "main", op: "configure", threshold: [0.24, 0.16, 0.04] })));
    lines.push(attempt("query-before-configure", () => omegaRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-threshold", () => omegaRatio({ name: "other", op: "configure", threshold: [] } as unknown as OmegaRatioSpec)));
    lines.push(attempt("bad-probe", () => omegaRatio({ name: "main", op: "query", probe: 0 } as unknown as OmegaRatioSpec)));
    lines.push(attempt("threshold-on-query", () => omegaRatio({ name: "main", op: "query", threshold: [0.24, 0.16, 0.04], probe: 1 } as unknown as OmegaRatioSpec)));
    lines.push(attempt("secret-name", () => omegaRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => omegaRatio({ name: "main", op: "status", password: "x" } as unknown as OmegaRatioSpec)));
    lines.push(attempt("unknown-field", () => omegaRatio({ name: "main", op: "status", retries: 3 } as unknown as OmegaRatioSpec)));
    lines.push(`clean ${describe(omegaRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(omegaRatio({ name: "main", op: "configure", threshold: [0.24, 0.16, 0.04] })));
    lines.push(attempt("direct-garbage", () =>
      trap<OmegaRatioSpec, OmegaRatioResult>("omegaRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<OmegaRatioSpec, OmegaRatioResult>("omegaRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-threshold", () =>
      trap<OmegaRatioSpec, OmegaRatioResult>("omegaRatio", { name: "other", op: "configure", threshold: [] })));
    lines.push(`clean ${describe(omegaRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(omegaRatio({ name: "main", op: "configure", threshold: [0.24, 0.16, 0.04] })));
    const g = gate({ question: "finish omega-ratio?" });
    const status = omegaRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
