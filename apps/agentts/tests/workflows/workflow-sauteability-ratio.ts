// sauteability-ratio trap test workflow (sequence 2026-12-25dd slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  sauteabilityRatio,
  type SauteabilityRatioResult,
  type SauteabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SauteabilityRatioInput { mode: string; label: string }
export interface SauteabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SauteabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SauteabilityRatioInput,
): SauteabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(sauteabilityRatio({ name: "main", op: "configure", sauteabilityfigures: [800, 1000, 450] })));
    lines.push(describe(sauteabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(sauteabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(sauteabilityRatio({ name: "main", op: "configure", sauteabilityfigures: [800, 1000, 450] })));
    lines.push(attempt("bad-op", () => sauteabilityRatio({ name: "main", op: "peek" } as unknown as SauteabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => sauteabilityRatio({ name: "main", op: "configure", sauteabilityfigures: [800, 1000, 450] })));
    lines.push(attempt("query-before-configure", () => sauteabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-sauteabilityfigures", () => sauteabilityRatio({ name: "other", op: "configure", sauteabilityfigures: [] } as unknown as SauteabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => sauteabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as SauteabilityRatioSpec)));
    lines.push(attempt("sauteabilityfigures-on-query", () => sauteabilityRatio({ name: "main", op: "query", sauteabilityfigures: [800, 1000, 450], probe: 1 } as unknown as SauteabilityRatioSpec)));
    lines.push(attempt("secret-name", () => sauteabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => sauteabilityRatio({ name: "main", op: "status", password: "x" } as unknown as SauteabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => sauteabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as SauteabilityRatioSpec)));
    lines.push(`clean ${describe(sauteabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(sauteabilityRatio({ name: "main", op: "configure", sauteabilityfigures: [800, 1000, 450] })));
    lines.push(attempt("direct-garbage", () =>
      trap<SauteabilityRatioSpec, SauteabilityRatioResult>("sauteabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SauteabilityRatioSpec, SauteabilityRatioResult>("sauteabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-sauteabilityfigures", () =>
      trap<SauteabilityRatioSpec, SauteabilityRatioResult>("sauteabilityRatio", { name: "other", op: "configure", sauteabilityfigures: [] })));
    lines.push(`clean ${describe(sauteabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(sauteabilityRatio({ name: "main", op: "configure", sauteabilityfigures: [800, 1000, 450] })));
    const g = gate({ question: "finish sauteability-ratio?" });
    const status = sauteabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
