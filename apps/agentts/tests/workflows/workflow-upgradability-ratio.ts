// upgradability-ratio trap test workflow (sequence 2026-12-25bb slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  upgradabilityRatio,
  type UpgradabilityRatioResult,
  type UpgradabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface UpgradabilityRatioInput { mode: string; label: string }
export interface UpgradabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: UpgradabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: UpgradabilityRatioInput,
): UpgradabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(upgradabilityRatio({ name: "main", op: "configure", upgradabilityfigures: [770, 1000, 640] })));
    lines.push(describe(upgradabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(upgradabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(upgradabilityRatio({ name: "main", op: "configure", upgradabilityfigures: [770, 1000, 640] })));
    lines.push(attempt("bad-op", () => upgradabilityRatio({ name: "main", op: "peek" } as unknown as UpgradabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => upgradabilityRatio({ name: "main", op: "configure", upgradabilityfigures: [770, 1000, 640] })));
    lines.push(attempt("query-before-configure", () => upgradabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-upgradabilityfigures", () => upgradabilityRatio({ name: "other", op: "configure", upgradabilityfigures: [] } as unknown as UpgradabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => upgradabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as UpgradabilityRatioSpec)));
    lines.push(attempt("upgradabilityfigures-on-query", () => upgradabilityRatio({ name: "main", op: "query", upgradabilityfigures: [770, 1000, 640], probe: 1 } as unknown as UpgradabilityRatioSpec)));
    lines.push(attempt("secret-name", () => upgradabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => upgradabilityRatio({ name: "main", op: "status", password: "x" } as unknown as UpgradabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => upgradabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as UpgradabilityRatioSpec)));
    lines.push(`clean ${describe(upgradabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(upgradabilityRatio({ name: "main", op: "configure", upgradabilityfigures: [770, 1000, 640] })));
    lines.push(attempt("direct-garbage", () =>
      trap<UpgradabilityRatioSpec, UpgradabilityRatioResult>("upgradabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<UpgradabilityRatioSpec, UpgradabilityRatioResult>("upgradabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-upgradabilityfigures", () =>
      trap<UpgradabilityRatioSpec, UpgradabilityRatioResult>("upgradabilityRatio", { name: "other", op: "configure", upgradabilityfigures: [] })));
    lines.push(`clean ${describe(upgradabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(upgradabilityRatio({ name: "main", op: "configure", upgradabilityfigures: [770, 1000, 640] })));
    const g = gate({ question: "finish upgradability-ratio?" });
    const status = upgradabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
