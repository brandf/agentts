// provision-coverage-ratio trap test workflow (sequence 2026-12-25am slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  provisionCoverageRatio,
  type ProvisionCoverageRatioResult,
  type ProvisionCoverageRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ProvisionCoverageRatioInput { mode: string; label: string }
export interface ProvisionCoverageRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ProvisionCoverageRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ProvisionCoverageRatioInput,
): ProvisionCoverageRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(provisionCoverageRatio({ name: "main", op: "configure", pcrfigures: [60, 40, 1000] })));
    lines.push(describe(provisionCoverageRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(provisionCoverageRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(provisionCoverageRatio({ name: "main", op: "configure", pcrfigures: [60, 40, 1000] })));
    lines.push(attempt("bad-op", () => provisionCoverageRatio({ name: "main", op: "peek" } as unknown as ProvisionCoverageRatioSpec)));
    lines.push(attempt("reconfigure", () => provisionCoverageRatio({ name: "main", op: "configure", pcrfigures: [60, 40, 1000] })));
    lines.push(attempt("query-before-configure", () => provisionCoverageRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-pcrfigures", () => provisionCoverageRatio({ name: "other", op: "configure", pcrfigures: [] } as unknown as ProvisionCoverageRatioSpec)));
    lines.push(attempt("bad-probe", () => provisionCoverageRatio({ name: "main", op: "query", probe: 0 } as unknown as ProvisionCoverageRatioSpec)));
    lines.push(attempt("pcrfigures-on-query", () => provisionCoverageRatio({ name: "main", op: "query", pcrfigures: [60, 40, 1000], probe: 1 } as unknown as ProvisionCoverageRatioSpec)));
    lines.push(attempt("secret-name", () => provisionCoverageRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => provisionCoverageRatio({ name: "main", op: "status", password: "x" } as unknown as ProvisionCoverageRatioSpec)));
    lines.push(attempt("unknown-field", () => provisionCoverageRatio({ name: "main", op: "status", retries: 3 } as unknown as ProvisionCoverageRatioSpec)));
    lines.push(`clean ${describe(provisionCoverageRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(provisionCoverageRatio({ name: "main", op: "configure", pcrfigures: [60, 40, 1000] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ProvisionCoverageRatioSpec, ProvisionCoverageRatioResult>("provisionCoverageRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ProvisionCoverageRatioSpec, ProvisionCoverageRatioResult>("provisionCoverageRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-pcrfigures", () =>
      trap<ProvisionCoverageRatioSpec, ProvisionCoverageRatioResult>("provisionCoverageRatio", { name: "other", op: "configure", pcrfigures: [] })));
    lines.push(`clean ${describe(provisionCoverageRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(provisionCoverageRatio({ name: "main", op: "configure", pcrfigures: [60, 40, 1000] })));
    const g = gate({ question: "finish provision-coverage-ratio?" });
    const status = provisionCoverageRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
