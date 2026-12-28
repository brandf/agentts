// steamability-ratio trap test workflow (sequence 2026-12-25dc slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  steamabilityRatio,
  type SteamabilityRatioResult,
  type SteamabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SteamabilityRatioInput { mode: string; label: string }
export interface SteamabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SteamabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SteamabilityRatioInput,
): SteamabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(steamabilityRatio({ name: "main", op: "configure", steamabilityfigures: [780, 1000, 420] })));
    lines.push(describe(steamabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(steamabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(steamabilityRatio({ name: "main", op: "configure", steamabilityfigures: [780, 1000, 420] })));
    lines.push(attempt("bad-op", () => steamabilityRatio({ name: "main", op: "peek" } as unknown as SteamabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => steamabilityRatio({ name: "main", op: "configure", steamabilityfigures: [780, 1000, 420] })));
    lines.push(attempt("query-before-configure", () => steamabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-steamabilityfigures", () => steamabilityRatio({ name: "other", op: "configure", steamabilityfigures: [] } as unknown as SteamabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => steamabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as SteamabilityRatioSpec)));
    lines.push(attempt("steamabilityfigures-on-query", () => steamabilityRatio({ name: "main", op: "query", steamabilityfigures: [780, 1000, 420], probe: 1 } as unknown as SteamabilityRatioSpec)));
    lines.push(attempt("secret-name", () => steamabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => steamabilityRatio({ name: "main", op: "status", password: "x" } as unknown as SteamabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => steamabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as SteamabilityRatioSpec)));
    lines.push(`clean ${describe(steamabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(steamabilityRatio({ name: "main", op: "configure", steamabilityfigures: [780, 1000, 420] })));
    lines.push(attempt("direct-garbage", () =>
      trap<SteamabilityRatioSpec, SteamabilityRatioResult>("steamabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SteamabilityRatioSpec, SteamabilityRatioResult>("steamabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-steamabilityfigures", () =>
      trap<SteamabilityRatioSpec, SteamabilityRatioResult>("steamabilityRatio", { name: "other", op: "configure", steamabilityfigures: [] })));
    lines.push(`clean ${describe(steamabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(steamabilityRatio({ name: "main", op: "configure", steamabilityfigures: [780, 1000, 420] })));
    const g = gate({ question: "finish steamability-ratio?" });
    const status = steamabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
