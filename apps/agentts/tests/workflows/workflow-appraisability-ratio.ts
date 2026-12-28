// appraisability-ratio trap test workflow (sequence 2026-12-25cn slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  appraisabilityRatio,
  type AppraisabilityRatioResult,
  type AppraisabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface AppraisabilityRatioInput { mode: string; label: string }
export interface AppraisabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: AppraisabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: AppraisabilityRatioInput,
): AppraisabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(appraisabilityRatio({ name: "main", op: "configure", appraisabilityfigures: [580, 1000, 290] })));
    lines.push(describe(appraisabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(appraisabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(appraisabilityRatio({ name: "main", op: "configure", appraisabilityfigures: [580, 1000, 290] })));
    lines.push(attempt("bad-op", () => appraisabilityRatio({ name: "main", op: "peek" } as unknown as AppraisabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => appraisabilityRatio({ name: "main", op: "configure", appraisabilityfigures: [580, 1000, 290] })));
    lines.push(attempt("query-before-configure", () => appraisabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-appraisabilityfigures", () => appraisabilityRatio({ name: "other", op: "configure", appraisabilityfigures: [] } as unknown as AppraisabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => appraisabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as AppraisabilityRatioSpec)));
    lines.push(attempt("appraisabilityfigures-on-query", () => appraisabilityRatio({ name: "main", op: "query", appraisabilityfigures: [580, 1000, 290], probe: 1 } as unknown as AppraisabilityRatioSpec)));
    lines.push(attempt("secret-name", () => appraisabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => appraisabilityRatio({ name: "main", op: "status", password: "x" } as unknown as AppraisabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => appraisabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as AppraisabilityRatioSpec)));
    lines.push(`clean ${describe(appraisabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(appraisabilityRatio({ name: "main", op: "configure", appraisabilityfigures: [580, 1000, 290] })));
    lines.push(attempt("direct-garbage", () =>
      trap<AppraisabilityRatioSpec, AppraisabilityRatioResult>("appraisabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<AppraisabilityRatioSpec, AppraisabilityRatioResult>("appraisabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-appraisabilityfigures", () =>
      trap<AppraisabilityRatioSpec, AppraisabilityRatioResult>("appraisabilityRatio", { name: "other", op: "configure", appraisabilityfigures: [] })));
    lines.push(`clean ${describe(appraisabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(appraisabilityRatio({ name: "main", op: "configure", appraisabilityfigures: [580, 1000, 290] })));
    const g = gate({ question: "finish appraisability-ratio?" });
    const status = appraisabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
