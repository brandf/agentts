// omega-lpm-ratio trap test workflow (sequence 2026-12-29d slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  omegaLpmRatio,
  type OmegaLpmRatioResult,
  type OmegaLpmRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface OmegaLpmRatioInput { mode: string; label: string }
export interface OmegaLpmRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: OmegaLpmRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: OmegaLpmRatioInput,
): OmegaLpmRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(omegaLpmRatio({ name: "main", op: "configure", omegalpmfigures: [0.15, 0.05] })));
    lines.push(describe(omegaLpmRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(omegaLpmRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(omegaLpmRatio({ name: "main", op: "configure", omegalpmfigures: [0.15, 0.05] })));
    lines.push(attempt("bad-op", () => omegaLpmRatio({ name: "main", op: "peek" } as unknown as OmegaLpmRatioSpec)));
    lines.push(attempt("reconfigure", () => omegaLpmRatio({ name: "main", op: "configure", omegalpmfigures: [0.15, 0.05] })));
    lines.push(attempt("query-before-configure", () => omegaLpmRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-omegalpmfigures", () => omegaLpmRatio({ name: "other", op: "configure", omegalpmfigures: [] } as unknown as OmegaLpmRatioSpec)));
    lines.push(attempt("bad-probe", () => omegaLpmRatio({ name: "main", op: "query", probe: 0 } as unknown as OmegaLpmRatioSpec)));
    lines.push(attempt("omegalpmfigures-on-query", () => omegaLpmRatio({ name: "main", op: "query", omegalpmfigures: [0.15, 0.05], probe: 1 } as unknown as OmegaLpmRatioSpec)));
    lines.push(attempt("secret-name", () => omegaLpmRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => omegaLpmRatio({ name: "main", op: "status", password: "x" } as unknown as OmegaLpmRatioSpec)));
    lines.push(attempt("unknown-field", () => omegaLpmRatio({ name: "main", op: "status", retries: 3 } as unknown as OmegaLpmRatioSpec)));
    lines.push(`clean ${describe(omegaLpmRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(omegaLpmRatio({ name: "main", op: "configure", omegalpmfigures: [0.15, 0.05] })));
    lines.push(attempt("direct-garbage", () =>
      trap<OmegaLpmRatioSpec, OmegaLpmRatioResult>("omegaLpmRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<OmegaLpmRatioSpec, OmegaLpmRatioResult>("omegaLpmRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-omegalpmfigures", () =>
      trap<OmegaLpmRatioSpec, OmegaLpmRatioResult>("omegaLpmRatio", { name: "other", op: "configure", omegalpmfigures: [] })));
    lines.push(`clean ${describe(omegaLpmRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(omegaLpmRatio({ name: "main", op: "configure", omegalpmfigures: [0.15, 0.05] })));
    const g = gate({ question: "finish omega-lpm-ratio?" });
    const status = omegaLpmRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
