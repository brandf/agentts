// commission-ratio trap test workflow (sequence 2026-12-25as slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  commissionRatio,
  type CommissionRatioResult,
  type CommissionRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CommissionRatioInput { mode: string; label: string }
export interface CommissionRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CommissionRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CommissionRatioInput,
): CommissionRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(commissionRatio({ name: "main", op: "configure", commissionfigures: [220, 1000, 150] })));
    lines.push(describe(commissionRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(commissionRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(commissionRatio({ name: "main", op: "configure", commissionfigures: [220, 1000, 150] })));
    lines.push(attempt("bad-op", () => commissionRatio({ name: "main", op: "peek" } as unknown as CommissionRatioSpec)));
    lines.push(attempt("reconfigure", () => commissionRatio({ name: "main", op: "configure", commissionfigures: [220, 1000, 150] })));
    lines.push(attempt("query-before-configure", () => commissionRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-commissionfigures", () => commissionRatio({ name: "other", op: "configure", commissionfigures: [] } as unknown as CommissionRatioSpec)));
    lines.push(attempt("bad-probe", () => commissionRatio({ name: "main", op: "query", probe: 0 } as unknown as CommissionRatioSpec)));
    lines.push(attempt("commissionfigures-on-query", () => commissionRatio({ name: "main", op: "query", commissionfigures: [220, 1000, 150], probe: 1 } as unknown as CommissionRatioSpec)));
    lines.push(attempt("secret-name", () => commissionRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => commissionRatio({ name: "main", op: "status", password: "x" } as unknown as CommissionRatioSpec)));
    lines.push(attempt("unknown-field", () => commissionRatio({ name: "main", op: "status", retries: 3 } as unknown as CommissionRatioSpec)));
    lines.push(`clean ${describe(commissionRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(commissionRatio({ name: "main", op: "configure", commissionfigures: [220, 1000, 150] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CommissionRatioSpec, CommissionRatioResult>("commissionRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CommissionRatioSpec, CommissionRatioResult>("commissionRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-commissionfigures", () =>
      trap<CommissionRatioSpec, CommissionRatioResult>("commissionRatio", { name: "other", op: "configure", commissionfigures: [] })));
    lines.push(`clean ${describe(commissionRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(commissionRatio({ name: "main", op: "configure", commissionfigures: [220, 1000, 150] })));
    const g = gate({ question: "finish commission-ratio?" });
    const status = commissionRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
