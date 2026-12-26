// information-ratio trap test workflow (sequence 2026-12-25aa slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  informationRatio,
  type InformationRatioResult,
  type InformationRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface InformationRatioInput { mode: string; label: string }
export interface InformationRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: InformationRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: InformationRatioInput,
): InformationRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(informationRatio({ name: "main", op: "configure", benchmark: [0.13, 0.09, 0.08] })));
    lines.push(describe(informationRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(informationRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(informationRatio({ name: "main", op: "configure", benchmark: [0.13, 0.09, 0.08] })));
    lines.push(attempt("bad-op", () => informationRatio({ name: "main", op: "peek" } as unknown as InformationRatioSpec)));
    lines.push(attempt("reconfigure", () => informationRatio({ name: "main", op: "configure", benchmark: [0.13, 0.09, 0.08] })));
    lines.push(attempt("query-before-configure", () => informationRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-benchmark", () => informationRatio({ name: "other", op: "configure", benchmark: [] } as unknown as InformationRatioSpec)));
    lines.push(attempt("bad-probe", () => informationRatio({ name: "main", op: "query", probe: 0 } as unknown as InformationRatioSpec)));
    lines.push(attempt("benchmark-on-query", () => informationRatio({ name: "main", op: "query", benchmark: [0.13, 0.09, 0.08], probe: 1 } as unknown as InformationRatioSpec)));
    lines.push(attempt("secret-name", () => informationRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => informationRatio({ name: "main", op: "status", password: "x" } as unknown as InformationRatioSpec)));
    lines.push(attempt("unknown-field", () => informationRatio({ name: "main", op: "status", retries: 3 } as unknown as InformationRatioSpec)));
    lines.push(`clean ${describe(informationRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(informationRatio({ name: "main", op: "configure", benchmark: [0.13, 0.09, 0.08] })));
    lines.push(attempt("direct-garbage", () =>
      trap<InformationRatioSpec, InformationRatioResult>("informationRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<InformationRatioSpec, InformationRatioResult>("informationRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-benchmark", () =>
      trap<InformationRatioSpec, InformationRatioResult>("informationRatio", { name: "other", op: "configure", benchmark: [] })));
    lines.push(`clean ${describe(informationRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(informationRatio({ name: "main", op: "configure", benchmark: [0.13, 0.09, 0.08] })));
    const g = gate({ question: "finish information-ratio?" });
    const status = informationRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
