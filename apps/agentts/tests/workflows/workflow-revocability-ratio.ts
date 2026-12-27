// revocability-ratio trap test workflow (sequence 2026-12-25ca slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  revocabilityRatio,
  type RevocabilityRatioResult,
  type RevocabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RevocabilityRatioInput { mode: string; label: string }
export interface RevocabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RevocabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RevocabilityRatioInput,
): RevocabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(revocabilityRatio({ name: "main", op: "configure", revocabilityfigures: [770, 1000, 490] })));
    lines.push(describe(revocabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(revocabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(revocabilityRatio({ name: "main", op: "configure", revocabilityfigures: [770, 1000, 490] })));
    lines.push(attempt("bad-op", () => revocabilityRatio({ name: "main", op: "peek" } as unknown as RevocabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => revocabilityRatio({ name: "main", op: "configure", revocabilityfigures: [770, 1000, 490] })));
    lines.push(attempt("query-before-configure", () => revocabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-revocabilityfigures", () => revocabilityRatio({ name: "other", op: "configure", revocabilityfigures: [] } as unknown as RevocabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => revocabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as RevocabilityRatioSpec)));
    lines.push(attempt("revocabilityfigures-on-query", () => revocabilityRatio({ name: "main", op: "query", revocabilityfigures: [770, 1000, 490], probe: 1 } as unknown as RevocabilityRatioSpec)));
    lines.push(attempt("secret-name", () => revocabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => revocabilityRatio({ name: "main", op: "status", password: "x" } as unknown as RevocabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => revocabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as RevocabilityRatioSpec)));
    lines.push(`clean ${describe(revocabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(revocabilityRatio({ name: "main", op: "configure", revocabilityfigures: [770, 1000, 490] })));
    lines.push(attempt("direct-garbage", () =>
      trap<RevocabilityRatioSpec, RevocabilityRatioResult>("revocabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RevocabilityRatioSpec, RevocabilityRatioResult>("revocabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-revocabilityfigures", () =>
      trap<RevocabilityRatioSpec, RevocabilityRatioResult>("revocabilityRatio", { name: "other", op: "configure", revocabilityfigures: [] })));
    lines.push(`clean ${describe(revocabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(revocabilityRatio({ name: "main", op: "configure", revocabilityfigures: [770, 1000, 490] })));
    const g = gate({ question: "finish revocability-ratio?" });
    const status = revocabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
