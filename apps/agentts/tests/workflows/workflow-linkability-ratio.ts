// linkability-ratio trap test workflow (sequence 2026-12-25bk slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  linkabilityRatio,
  type LinkabilityRatioResult,
  type LinkabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface LinkabilityRatioInput { mode: string; label: string }
export interface LinkabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: LinkabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: LinkabilityRatioInput,
): LinkabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(linkabilityRatio({ name: "main", op: "configure", linkabilityfigures: [730, 1000, 510] })));
    lines.push(describe(linkabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(linkabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(linkabilityRatio({ name: "main", op: "configure", linkabilityfigures: [730, 1000, 510] })));
    lines.push(attempt("bad-op", () => linkabilityRatio({ name: "main", op: "peek" } as unknown as LinkabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => linkabilityRatio({ name: "main", op: "configure", linkabilityfigures: [730, 1000, 510] })));
    lines.push(attempt("query-before-configure", () => linkabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-linkabilityfigures", () => linkabilityRatio({ name: "other", op: "configure", linkabilityfigures: [] } as unknown as LinkabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => linkabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as LinkabilityRatioSpec)));
    lines.push(attempt("linkabilityfigures-on-query", () => linkabilityRatio({ name: "main", op: "query", linkabilityfigures: [730, 1000, 510], probe: 1 } as unknown as LinkabilityRatioSpec)));
    lines.push(attempt("secret-name", () => linkabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => linkabilityRatio({ name: "main", op: "status", password: "x" } as unknown as LinkabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => linkabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as LinkabilityRatioSpec)));
    lines.push(`clean ${describe(linkabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(linkabilityRatio({ name: "main", op: "configure", linkabilityfigures: [730, 1000, 510] })));
    lines.push(attempt("direct-garbage", () =>
      trap<LinkabilityRatioSpec, LinkabilityRatioResult>("linkabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<LinkabilityRatioSpec, LinkabilityRatioResult>("linkabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-linkabilityfigures", () =>
      trap<LinkabilityRatioSpec, LinkabilityRatioResult>("linkabilityRatio", { name: "other", op: "configure", linkabilityfigures: [] })));
    lines.push(`clean ${describe(linkabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(linkabilityRatio({ name: "main", op: "configure", linkabilityfigures: [730, 1000, 510] })));
    const g = gate({ question: "finish linkability-ratio?" });
    const status = linkabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
