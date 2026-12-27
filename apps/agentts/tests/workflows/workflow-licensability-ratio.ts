// licensability-ratio trap test workflow (sequence 2026-12-25cb slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  licensabilityRatio,
  type LicensabilityRatioResult,
  type LicensabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface LicensabilityRatioInput { mode: string; label: string }
export interface LicensabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: LicensabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: LicensabilityRatioInput,
): LicensabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(licensabilityRatio({ name: "main", op: "configure", licensabilityfigures: [660, 1000, 380] })));
    lines.push(describe(licensabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(licensabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(licensabilityRatio({ name: "main", op: "configure", licensabilityfigures: [660, 1000, 380] })));
    lines.push(attempt("bad-op", () => licensabilityRatio({ name: "main", op: "peek" } as unknown as LicensabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => licensabilityRatio({ name: "main", op: "configure", licensabilityfigures: [660, 1000, 380] })));
    lines.push(attempt("query-before-configure", () => licensabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-licensabilityfigures", () => licensabilityRatio({ name: "other", op: "configure", licensabilityfigures: [] } as unknown as LicensabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => licensabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as LicensabilityRatioSpec)));
    lines.push(attempt("licensabilityfigures-on-query", () => licensabilityRatio({ name: "main", op: "query", licensabilityfigures: [660, 1000, 380], probe: 1 } as unknown as LicensabilityRatioSpec)));
    lines.push(attempt("secret-name", () => licensabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => licensabilityRatio({ name: "main", op: "status", password: "x" } as unknown as LicensabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => licensabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as LicensabilityRatioSpec)));
    lines.push(`clean ${describe(licensabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(licensabilityRatio({ name: "main", op: "configure", licensabilityfigures: [660, 1000, 380] })));
    lines.push(attempt("direct-garbage", () =>
      trap<LicensabilityRatioSpec, LicensabilityRatioResult>("licensabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<LicensabilityRatioSpec, LicensabilityRatioResult>("licensabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-licensabilityfigures", () =>
      trap<LicensabilityRatioSpec, LicensabilityRatioResult>("licensabilityRatio", { name: "other", op: "configure", licensabilityfigures: [] })));
    lines.push(`clean ${describe(licensabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(licensabilityRatio({ name: "main", op: "configure", licensabilityfigures: [660, 1000, 380] })));
    const g = gate({ question: "finish licensability-ratio?" });
    const status = licensabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
