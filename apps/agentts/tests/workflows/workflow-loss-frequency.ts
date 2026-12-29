// loss-frequency trap test workflow (sequence 2026-12-29h slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  lossFrequency,
  type LossFrequencyResult,
  type LossFrequencySpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface LossFrequencyInput { mode: string; label: string }
export interface LossFrequencyOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: LossFrequencyResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: LossFrequencyInput,
): LossFrequencyOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(lossFrequency({ name: "main", op: "configure", lossfreqfigures: [30, 120] })));
    lines.push(describe(lossFrequency({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(lossFrequency({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(lossFrequency({ name: "main", op: "configure", lossfreqfigures: [30, 120] })));
    lines.push(attempt("bad-op", () => lossFrequency({ name: "main", op: "peek" } as unknown as LossFrequencySpec)));
    lines.push(attempt("reconfigure", () => lossFrequency({ name: "main", op: "configure", lossfreqfigures: [30, 120] })));
    lines.push(attempt("query-before-configure", () => lossFrequency({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-lossfreqfigures", () => lossFrequency({ name: "other", op: "configure", lossfreqfigures: [] } as unknown as LossFrequencySpec)));
    lines.push(attempt("bad-probe", () => lossFrequency({ name: "main", op: "query", probe: 0 } as unknown as LossFrequencySpec)));
    lines.push(attempt("lossfreqfigures-on-query", () => lossFrequency({ name: "main", op: "query", lossfreqfigures: [30, 120], probe: 1 } as unknown as LossFrequencySpec)));
    lines.push(attempt("secret-name", () => lossFrequency({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => lossFrequency({ name: "main", op: "status", password: "x" } as unknown as LossFrequencySpec)));
    lines.push(attempt("unknown-field", () => lossFrequency({ name: "main", op: "status", retries: 3 } as unknown as LossFrequencySpec)));
    lines.push(`clean ${describe(lossFrequency({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(lossFrequency({ name: "main", op: "configure", lossfreqfigures: [30, 120] })));
    lines.push(attempt("direct-garbage", () =>
      trap<LossFrequencySpec, LossFrequencyResult>("lossFrequency", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<LossFrequencySpec, LossFrequencyResult>("lossFrequency", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-lossfreqfigures", () =>
      trap<LossFrequencySpec, LossFrequencyResult>("lossFrequency", { name: "other", op: "configure", lossfreqfigures: [] })));
    lines.push(`clean ${describe(lossFrequency({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(lossFrequency({ name: "main", op: "configure", lossfreqfigures: [30, 120] })));
    const g = gate({ question: "finish loss-frequency?" });
    const status = lossFrequency({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
