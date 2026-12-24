// autocorrelation trap test workflow (PM
// 2026-12-23w slice 3). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  autocorrelation,
  type AutocorrelationResult,
  type AutocorrelationSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface AutocorrelationInput { mode: string; label: string }
export interface AutocorrelationOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: AutocorrelationResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: AutocorrelationInput,
): AutocorrelationOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(autocorrelation({ name: "main", op: "configure", series: [1, 0, 1, 0, 1, 0], maxLag: 3 })));
    lines.push(describe(autocorrelation({ name: "main", op: "compute" })));
    lines.push(describe(autocorrelation({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(autocorrelation({ name: "main", op: "configure", series: [1, 0, 1, 0, 1, 0], maxLag: 3 })));
    lines.push(attempt("bad-op", () => autocorrelation({ name: "main", op: "peek" } as unknown as AutocorrelationSpec)));
    lines.push(attempt("reconfigure", () => autocorrelation({ name: "main", op: "configure", series: [1, 2], maxLag: 1 })));
    lines.push(attempt("compute-before-configure", () => autocorrelation({ name: "fresh", op: "compute" })));
    lines.push(attempt("empty-series", () => autocorrelation({ name: "other", op: "configure", series: [], maxLag: 1 })));
    lines.push(attempt("constant-series", () => autocorrelation({ name: "other", op: "configure", series: [2, 2, 2], maxLag: 1 })));
    lines.push(attempt("bad-max-lag", () => autocorrelation({ name: "other", op: "configure", series: [1, 2, 3], maxLag: 3 })));
    lines.push(attempt("series-on-compute", () => autocorrelation({ name: "main", op: "compute", series: [1, 2] })));
    lines.push(attempt("secret-name", () => autocorrelation({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => autocorrelation({ name: "main", op: "status", password: "x" } as unknown as AutocorrelationSpec)));
    lines.push(attempt("unknown-field", () => autocorrelation({ name: "main", op: "status", retries: 3 } as unknown as AutocorrelationSpec)));

    lines.push(`clean ${describe(autocorrelation({ name: "main", op: "compute" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(autocorrelation({ name: "main", op: "configure", series: [1, 0, 1, 0, 1, 0], maxLag: 3 })));
    lines.push(attempt("direct-garbage", () =>
      trap<AutocorrelationSpec, AutocorrelationResult>("autocorrelation", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<AutocorrelationSpec, AutocorrelationResult>("autocorrelation", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-series", () =>
      trap<AutocorrelationSpec, AutocorrelationResult>("autocorrelation", { name: "other", op: "configure", series: "many", maxLag: 1 })));
    lines.push(`clean ${describe(autocorrelation({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(autocorrelation({ name: "main", op: "configure", series: [1, 0, 1, 0, 1, 0], maxLag: 3 })));
    const g = gate({ question: "finish autocorrelation?" });
    const status = autocorrelation({ name: "main", op: "compute" });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
