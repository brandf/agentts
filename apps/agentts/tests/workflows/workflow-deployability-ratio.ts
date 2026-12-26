// deployability-ratio trap test workflow (sequence 2026-12-25bb slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  deployabilityRatio,
  type DeployabilityRatioResult,
  type DeployabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DeployabilityRatioInput { mode: string; label: string }
export interface DeployabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DeployabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DeployabilityRatioInput,
): DeployabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(deployabilityRatio({ name: "main", op: "configure", deployabilityfigures: [840, 1000, 720] })));
    lines.push(describe(deployabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(deployabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(deployabilityRatio({ name: "main", op: "configure", deployabilityfigures: [840, 1000, 720] })));
    lines.push(attempt("bad-op", () => deployabilityRatio({ name: "main", op: "peek" } as unknown as DeployabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => deployabilityRatio({ name: "main", op: "configure", deployabilityfigures: [840, 1000, 720] })));
    lines.push(attempt("query-before-configure", () => deployabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-deployabilityfigures", () => deployabilityRatio({ name: "other", op: "configure", deployabilityfigures: [] } as unknown as DeployabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => deployabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as DeployabilityRatioSpec)));
    lines.push(attempt("deployabilityfigures-on-query", () => deployabilityRatio({ name: "main", op: "query", deployabilityfigures: [840, 1000, 720], probe: 1 } as unknown as DeployabilityRatioSpec)));
    lines.push(attempt("secret-name", () => deployabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => deployabilityRatio({ name: "main", op: "status", password: "x" } as unknown as DeployabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => deployabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as DeployabilityRatioSpec)));
    lines.push(`clean ${describe(deployabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(deployabilityRatio({ name: "main", op: "configure", deployabilityfigures: [840, 1000, 720] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DeployabilityRatioSpec, DeployabilityRatioResult>("deployabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DeployabilityRatioSpec, DeployabilityRatioResult>("deployabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-deployabilityfigures", () =>
      trap<DeployabilityRatioSpec, DeployabilityRatioResult>("deployabilityRatio", { name: "other", op: "configure", deployabilityfigures: [] })));
    lines.push(`clean ${describe(deployabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(deployabilityRatio({ name: "main", op: "configure", deployabilityfigures: [840, 1000, 720] })));
    const g = gate({ question: "finish deployability-ratio?" });
    const status = deployabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
