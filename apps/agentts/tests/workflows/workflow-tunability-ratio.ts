// tunability-ratio trap test workflow (sequence 2026-12-25cq slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  tunabilityRatio,
  type TunabilityRatioResult,
  type TunabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface TunabilityRatioInput { mode: string; label: string }
export interface TunabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: TunabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: TunabilityRatioInput,
): TunabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(tunabilityRatio({ name: "main", op: "configure", tunabilityfigures: [720, 1000, 450] })));
    lines.push(describe(tunabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(tunabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(tunabilityRatio({ name: "main", op: "configure", tunabilityfigures: [720, 1000, 450] })));
    lines.push(attempt("bad-op", () => tunabilityRatio({ name: "main", op: "peek" } as unknown as TunabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => tunabilityRatio({ name: "main", op: "configure", tunabilityfigures: [720, 1000, 450] })));
    lines.push(attempt("query-before-configure", () => tunabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-tunabilityfigures", () => tunabilityRatio({ name: "other", op: "configure", tunabilityfigures: [] } as unknown as TunabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => tunabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as TunabilityRatioSpec)));
    lines.push(attempt("tunabilityfigures-on-query", () => tunabilityRatio({ name: "main", op: "query", tunabilityfigures: [720, 1000, 450], probe: 1 } as unknown as TunabilityRatioSpec)));
    lines.push(attempt("secret-name", () => tunabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => tunabilityRatio({ name: "main", op: "status", password: "x" } as unknown as TunabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => tunabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as TunabilityRatioSpec)));
    lines.push(`clean ${describe(tunabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(tunabilityRatio({ name: "main", op: "configure", tunabilityfigures: [720, 1000, 450] })));
    lines.push(attempt("direct-garbage", () =>
      trap<TunabilityRatioSpec, TunabilityRatioResult>("tunabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<TunabilityRatioSpec, TunabilityRatioResult>("tunabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-tunabilityfigures", () =>
      trap<TunabilityRatioSpec, TunabilityRatioResult>("tunabilityRatio", { name: "other", op: "configure", tunabilityfigures: [] })));
    lines.push(`clean ${describe(tunabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(tunabilityRatio({ name: "main", op: "configure", tunabilityfigures: [720, 1000, 450] })));
    const g = gate({ question: "finish tunability-ratio?" });
    const status = tunabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
