// digestibility-ratio trap test workflow (sequence 2026-12-25cs slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  digestibilityRatio,
  type DigestibilityRatioResult,
  type DigestibilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DigestibilityRatioInput { mode: string; label: string }
export interface DigestibilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DigestibilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DigestibilityRatioInput,
): DigestibilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(digestibilityRatio({ name: "main", op: "configure", digestibilityfigures: [680, 1000, 390] })));
    lines.push(describe(digestibilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(digestibilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(digestibilityRatio({ name: "main", op: "configure", digestibilityfigures: [680, 1000, 390] })));
    lines.push(attempt("bad-op", () => digestibilityRatio({ name: "main", op: "peek" } as unknown as DigestibilityRatioSpec)));
    lines.push(attempt("reconfigure", () => digestibilityRatio({ name: "main", op: "configure", digestibilityfigures: [680, 1000, 390] })));
    lines.push(attempt("query-before-configure", () => digestibilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-digestibilityfigures", () => digestibilityRatio({ name: "other", op: "configure", digestibilityfigures: [] } as unknown as DigestibilityRatioSpec)));
    lines.push(attempt("bad-probe", () => digestibilityRatio({ name: "main", op: "query", probe: 0 } as unknown as DigestibilityRatioSpec)));
    lines.push(attempt("digestibilityfigures-on-query", () => digestibilityRatio({ name: "main", op: "query", digestibilityfigures: [680, 1000, 390], probe: 1 } as unknown as DigestibilityRatioSpec)));
    lines.push(attempt("secret-name", () => digestibilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => digestibilityRatio({ name: "main", op: "status", password: "x" } as unknown as DigestibilityRatioSpec)));
    lines.push(attempt("unknown-field", () => digestibilityRatio({ name: "main", op: "status", retries: 3 } as unknown as DigestibilityRatioSpec)));
    lines.push(`clean ${describe(digestibilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(digestibilityRatio({ name: "main", op: "configure", digestibilityfigures: [680, 1000, 390] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DigestibilityRatioSpec, DigestibilityRatioResult>("digestibilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DigestibilityRatioSpec, DigestibilityRatioResult>("digestibilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-digestibilityfigures", () =>
      trap<DigestibilityRatioSpec, DigestibilityRatioResult>("digestibilityRatio", { name: "other", op: "configure", digestibilityfigures: [] })));
    lines.push(`clean ${describe(digestibilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(digestibilityRatio({ name: "main", op: "configure", digestibilityfigures: [680, 1000, 390] })));
    const g = gate({ question: "finish digestibility-ratio?" });
    const status = digestibilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
