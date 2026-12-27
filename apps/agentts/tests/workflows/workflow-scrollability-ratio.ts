// scrollability-ratio trap test workflow (sequence 2026-12-25bn slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  scrollabilityRatio,
  type ScrollabilityRatioResult,
  type ScrollabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ScrollabilityRatioInput { mode: string; label: string }
export interface ScrollabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ScrollabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ScrollabilityRatioInput,
): ScrollabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(scrollabilityRatio({ name: "main", op: "configure", scrollabilityfigures: [830, 1000, 610] })));
    lines.push(describe(scrollabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(scrollabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(scrollabilityRatio({ name: "main", op: "configure", scrollabilityfigures: [830, 1000, 610] })));
    lines.push(attempt("bad-op", () => scrollabilityRatio({ name: "main", op: "peek" } as unknown as ScrollabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => scrollabilityRatio({ name: "main", op: "configure", scrollabilityfigures: [830, 1000, 610] })));
    lines.push(attempt("query-before-configure", () => scrollabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-scrollabilityfigures", () => scrollabilityRatio({ name: "other", op: "configure", scrollabilityfigures: [] } as unknown as ScrollabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => scrollabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ScrollabilityRatioSpec)));
    lines.push(attempt("scrollabilityfigures-on-query", () => scrollabilityRatio({ name: "main", op: "query", scrollabilityfigures: [830, 1000, 610], probe: 1 } as unknown as ScrollabilityRatioSpec)));
    lines.push(attempt("secret-name", () => scrollabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => scrollabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ScrollabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => scrollabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ScrollabilityRatioSpec)));
    lines.push(`clean ${describe(scrollabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(scrollabilityRatio({ name: "main", op: "configure", scrollabilityfigures: [830, 1000, 610] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ScrollabilityRatioSpec, ScrollabilityRatioResult>("scrollabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ScrollabilityRatioSpec, ScrollabilityRatioResult>("scrollabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-scrollabilityfigures", () =>
      trap<ScrollabilityRatioSpec, ScrollabilityRatioResult>("scrollabilityRatio", { name: "other", op: "configure", scrollabilityfigures: [] })));
    lines.push(`clean ${describe(scrollabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(scrollabilityRatio({ name: "main", op: "configure", scrollabilityfigures: [830, 1000, 610] })));
    const g = gate({ question: "finish scrollability-ratio?" });
    const status = scrollabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
