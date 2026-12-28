// packagability-ratio trap test workflow (sequence 2026-12-25da slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  packagabilityRatio,
  type PackagabilityRatioResult,
  type PackagabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PackagabilityRatioInput { mode: string; label: string }
export interface PackagabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PackagabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: PackagabilityRatioInput,
): PackagabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(packagabilityRatio({ name: "main", op: "configure", packagabilityfigures: [770, 1000, 390] })));
    lines.push(describe(packagabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(packagabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(packagabilityRatio({ name: "main", op: "configure", packagabilityfigures: [770, 1000, 390] })));
    lines.push(attempt("bad-op", () => packagabilityRatio({ name: "main", op: "peek" } as unknown as PackagabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => packagabilityRatio({ name: "main", op: "configure", packagabilityfigures: [770, 1000, 390] })));
    lines.push(attempt("query-before-configure", () => packagabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-packagabilityfigures", () => packagabilityRatio({ name: "other", op: "configure", packagabilityfigures: [] } as unknown as PackagabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => packagabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as PackagabilityRatioSpec)));
    lines.push(attempt("packagabilityfigures-on-query", () => packagabilityRatio({ name: "main", op: "query", packagabilityfigures: [770, 1000, 390], probe: 1 } as unknown as PackagabilityRatioSpec)));
    lines.push(attempt("secret-name", () => packagabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => packagabilityRatio({ name: "main", op: "status", password: "x" } as unknown as PackagabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => packagabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as PackagabilityRatioSpec)));
    lines.push(`clean ${describe(packagabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(packagabilityRatio({ name: "main", op: "configure", packagabilityfigures: [770, 1000, 390] })));
    lines.push(attempt("direct-garbage", () =>
      trap<PackagabilityRatioSpec, PackagabilityRatioResult>("packagabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PackagabilityRatioSpec, PackagabilityRatioResult>("packagabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-packagabilityfigures", () =>
      trap<PackagabilityRatioSpec, PackagabilityRatioResult>("packagabilityRatio", { name: "other", op: "configure", packagabilityfigures: [] })));
    lines.push(`clean ${describe(packagabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(packagabilityRatio({ name: "main", op: "configure", packagabilityfigures: [770, 1000, 390] })));
    const g = gate({ question: "finish packagability-ratio?" });
    const status = packagabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
