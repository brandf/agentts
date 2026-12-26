// licensing-ratio trap test workflow (sequence 2026-12-25aw slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  licensingRatio,
  type LicensingRatioResult,
  type LicensingRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface LicensingRatioInput { mode: string; label: string }
export interface LicensingRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: LicensingRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: LicensingRatioInput,
): LicensingRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(licensingRatio({ name: "main", op: "configure", licensingfigures: [880, 1000, 790] })));
    lines.push(describe(licensingRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(licensingRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(licensingRatio({ name: "main", op: "configure", licensingfigures: [880, 1000, 790] })));
    lines.push(attempt("bad-op", () => licensingRatio({ name: "main", op: "peek" } as unknown as LicensingRatioSpec)));
    lines.push(attempt("reconfigure", () => licensingRatio({ name: "main", op: "configure", licensingfigures: [880, 1000, 790] })));
    lines.push(attempt("query-before-configure", () => licensingRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-licensingfigures", () => licensingRatio({ name: "other", op: "configure", licensingfigures: [] } as unknown as LicensingRatioSpec)));
    lines.push(attempt("bad-probe", () => licensingRatio({ name: "main", op: "query", probe: 0 } as unknown as LicensingRatioSpec)));
    lines.push(attempt("licensingfigures-on-query", () => licensingRatio({ name: "main", op: "query", licensingfigures: [880, 1000, 790], probe: 1 } as unknown as LicensingRatioSpec)));
    lines.push(attempt("secret-name", () => licensingRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => licensingRatio({ name: "main", op: "status", password: "x" } as unknown as LicensingRatioSpec)));
    lines.push(attempt("unknown-field", () => licensingRatio({ name: "main", op: "status", retries: 3 } as unknown as LicensingRatioSpec)));
    lines.push(`clean ${describe(licensingRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(licensingRatio({ name: "main", op: "configure", licensingfigures: [880, 1000, 790] })));
    lines.push(attempt("direct-garbage", () =>
      trap<LicensingRatioSpec, LicensingRatioResult>("licensingRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<LicensingRatioSpec, LicensingRatioResult>("licensingRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-licensingfigures", () =>
      trap<LicensingRatioSpec, LicensingRatioResult>("licensingRatio", { name: "other", op: "configure", licensingfigures: [] })));
    lines.push(`clean ${describe(licensingRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(licensingRatio({ name: "main", op: "configure", licensingfigures: [880, 1000, 790] })));
    const g = gate({ question: "finish licensing-ratio?" });
    const status = licensingRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
