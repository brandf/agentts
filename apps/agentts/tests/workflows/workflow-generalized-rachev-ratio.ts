// generalized-rachev-ratio trap test workflow (sequence 2026-12-29c slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  generalizedRachevRatio,
  type GeneralizedRachevRatioResult,
  type GeneralizedRachevRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface GeneralizedRachevRatioInput { mode: string; label: string }
export interface GeneralizedRachevRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: GeneralizedRachevRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: GeneralizedRachevRatioInput,
): GeneralizedRachevRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(generalizedRachevRatio({ name: "main", op: "configure", rachevfigures: [0.18, 0.09] })));
    lines.push(describe(generalizedRachevRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(generalizedRachevRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(generalizedRachevRatio({ name: "main", op: "configure", rachevfigures: [0.18, 0.09] })));
    lines.push(attempt("bad-op", () => generalizedRachevRatio({ name: "main", op: "peek" } as unknown as GeneralizedRachevRatioSpec)));
    lines.push(attempt("reconfigure", () => generalizedRachevRatio({ name: "main", op: "configure", rachevfigures: [0.18, 0.09] })));
    lines.push(attempt("query-before-configure", () => generalizedRachevRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-rachevfigures", () => generalizedRachevRatio({ name: "other", op: "configure", rachevfigures: [] } as unknown as GeneralizedRachevRatioSpec)));
    lines.push(attempt("bad-probe", () => generalizedRachevRatio({ name: "main", op: "query", probe: 0 } as unknown as GeneralizedRachevRatioSpec)));
    lines.push(attempt("rachevfigures-on-query", () => generalizedRachevRatio({ name: "main", op: "query", rachevfigures: [0.18, 0.09], probe: 1 } as unknown as GeneralizedRachevRatioSpec)));
    lines.push(attempt("secret-name", () => generalizedRachevRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => generalizedRachevRatio({ name: "main", op: "status", password: "x" } as unknown as GeneralizedRachevRatioSpec)));
    lines.push(attempt("unknown-field", () => generalizedRachevRatio({ name: "main", op: "status", retries: 3 } as unknown as GeneralizedRachevRatioSpec)));
    lines.push(`clean ${describe(generalizedRachevRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(generalizedRachevRatio({ name: "main", op: "configure", rachevfigures: [0.18, 0.09] })));
    lines.push(attempt("direct-garbage", () =>
      trap<GeneralizedRachevRatioSpec, GeneralizedRachevRatioResult>("generalizedRachevRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<GeneralizedRachevRatioSpec, GeneralizedRachevRatioResult>("generalizedRachevRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-rachevfigures", () =>
      trap<GeneralizedRachevRatioSpec, GeneralizedRachevRatioResult>("generalizedRachevRatio", { name: "other", op: "configure", rachevfigures: [] })));
    lines.push(`clean ${describe(generalizedRachevRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(generalizedRachevRatio({ name: "main", op: "configure", rachevfigures: [0.18, 0.09] })));
    const g = gate({ question: "finish generalized-rachev-ratio?" });
    const status = generalizedRachevRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
