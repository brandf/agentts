// waitlistability-ratio trap test workflow (sequence 2026-12-25cv slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  waitlistabilityRatio,
  type WaitlistabilityRatioResult,
  type WaitlistabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface WaitlistabilityRatioInput { mode: string; label: string }
export interface WaitlistabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: WaitlistabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: WaitlistabilityRatioInput,
): WaitlistabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(waitlistabilityRatio({ name: "main", op: "configure", waitlistabilityfigures: [580, 1000, 260] })));
    lines.push(describe(waitlistabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(waitlistabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(waitlistabilityRatio({ name: "main", op: "configure", waitlistabilityfigures: [580, 1000, 260] })));
    lines.push(attempt("bad-op", () => waitlistabilityRatio({ name: "main", op: "peek" } as unknown as WaitlistabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => waitlistabilityRatio({ name: "main", op: "configure", waitlistabilityfigures: [580, 1000, 260] })));
    lines.push(attempt("query-before-configure", () => waitlistabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-waitlistabilityfigures", () => waitlistabilityRatio({ name: "other", op: "configure", waitlistabilityfigures: [] } as unknown as WaitlistabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => waitlistabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as WaitlistabilityRatioSpec)));
    lines.push(attempt("waitlistabilityfigures-on-query", () => waitlistabilityRatio({ name: "main", op: "query", waitlistabilityfigures: [580, 1000, 260], probe: 1 } as unknown as WaitlistabilityRatioSpec)));
    lines.push(attempt("secret-name", () => waitlistabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => waitlistabilityRatio({ name: "main", op: "status", password: "x" } as unknown as WaitlistabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => waitlistabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as WaitlistabilityRatioSpec)));
    lines.push(`clean ${describe(waitlistabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(waitlistabilityRatio({ name: "main", op: "configure", waitlistabilityfigures: [580, 1000, 260] })));
    lines.push(attempt("direct-garbage", () =>
      trap<WaitlistabilityRatioSpec, WaitlistabilityRatioResult>("waitlistabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<WaitlistabilityRatioSpec, WaitlistabilityRatioResult>("waitlistabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-waitlistabilityfigures", () =>
      trap<WaitlistabilityRatioSpec, WaitlistabilityRatioResult>("waitlistabilityRatio", { name: "other", op: "configure", waitlistabilityfigures: [] })));
    lines.push(`clean ${describe(waitlistabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(waitlistabilityRatio({ name: "main", op: "configure", waitlistabilityfigures: [580, 1000, 260] })));
    const g = gate({ question: "finish waitlistability-ratio?" });
    const status = waitlistabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
