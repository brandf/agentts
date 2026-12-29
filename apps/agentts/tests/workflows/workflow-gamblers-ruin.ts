// gamblers-ruin trap test workflow (sequence 2026-12-29f slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  gamblersRuin,
  type GamblersRuinResult,
  type GamblersRuinSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface GamblersRuinInput { mode: string; label: string }
export interface GamblersRuinOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: GamblersRuinResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: GamblersRuinInput,
): GamblersRuinOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(gamblersRuin({ name: "main", op: "configure", gamblersfigures: [0.6, 2] })));
    lines.push(describe(gamblersRuin({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(gamblersRuin({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(gamblersRuin({ name: "main", op: "configure", gamblersfigures: [0.6, 2] })));
    lines.push(attempt("bad-op", () => gamblersRuin({ name: "main", op: "peek" } as unknown as GamblersRuinSpec)));
    lines.push(attempt("reconfigure", () => gamblersRuin({ name: "main", op: "configure", gamblersfigures: [0.6, 2] })));
    lines.push(attempt("query-before-configure", () => gamblersRuin({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-gamblersfigures", () => gamblersRuin({ name: "other", op: "configure", gamblersfigures: [] } as unknown as GamblersRuinSpec)));
    lines.push(attempt("bad-probe", () => gamblersRuin({ name: "main", op: "query", probe: 0 } as unknown as GamblersRuinSpec)));
    lines.push(attempt("gamblersfigures-on-query", () => gamblersRuin({ name: "main", op: "query", gamblersfigures: [0.6, 2], probe: 1 } as unknown as GamblersRuinSpec)));
    lines.push(attempt("secret-name", () => gamblersRuin({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => gamblersRuin({ name: "main", op: "status", password: "x" } as unknown as GamblersRuinSpec)));
    lines.push(attempt("unknown-field", () => gamblersRuin({ name: "main", op: "status", retries: 3 } as unknown as GamblersRuinSpec)));
    lines.push(`clean ${describe(gamblersRuin({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(gamblersRuin({ name: "main", op: "configure", gamblersfigures: [0.6, 2] })));
    lines.push(attempt("direct-garbage", () =>
      trap<GamblersRuinSpec, GamblersRuinResult>("gamblersRuin", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<GamblersRuinSpec, GamblersRuinResult>("gamblersRuin", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-gamblersfigures", () =>
      trap<GamblersRuinSpec, GamblersRuinResult>("gamblersRuin", { name: "other", op: "configure", gamblersfigures: [] })));
    lines.push(`clean ${describe(gamblersRuin({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(gamblersRuin({ name: "main", op: "configure", gamblersfigures: [0.6, 2] })));
    const g = gate({ question: "finish gamblers-ruin?" });
    const status = gamblersRuin({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
