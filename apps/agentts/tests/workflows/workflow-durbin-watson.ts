// durbin-watson trap test workflow (PM 2026-12-24w slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  durbinWatson,
  type DurbinWatsonResult,
  type DurbinWatsonSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DurbinWatsonInput { mode: string; label: string }
export interface DurbinWatsonOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DurbinWatsonResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DurbinWatsonInput,
): DurbinWatsonOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(durbinWatson({ name: "main", op: "configure", residuals: [0.5, -0.2, 0.3, 0.8, -0.4, 0.1, -0.6, 0.2] })));
    lines.push(describe(durbinWatson({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(durbinWatson({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(durbinWatson({ name: "main", op: "configure", residuals: [0.5, -0.2, 0.3, 0.8, -0.4, 0.1, -0.6, 0.2] })));
    lines.push(attempt("bad-op", () => durbinWatson({ name: "main", op: "peek" } as unknown as DurbinWatsonSpec)));
    lines.push(attempt("reconfigure", () => durbinWatson({ name: "main", op: "configure", residuals: [0.5, -0.2, 0.3, 0.8, -0.4, 0.1, -0.6, 0.2] })));
    lines.push(attempt("query-before-configure", () => durbinWatson({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-residuals", () => durbinWatson({ name: "other", op: "configure", residuals: [0.5, -0.2] } as unknown as DurbinWatsonSpec)));
    lines.push(attempt("bad-probe", () => durbinWatson({ name: "main", op: "query", probe: 0 } as unknown as DurbinWatsonSpec)));
    lines.push(attempt("residuals-on-query", () => durbinWatson({ name: "main", op: "query", residuals: [0.5, -0.2, 0.3, 0.8, -0.4, 0.1, -0.6, 0.2], probe: 1 } as unknown as DurbinWatsonSpec)));
    lines.push(attempt("secret-name", () => durbinWatson({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => durbinWatson({ name: "main", op: "status", password: "x" } as unknown as DurbinWatsonSpec)));
    lines.push(attempt("unknown-field", () => durbinWatson({ name: "main", op: "status", retries: 3 } as unknown as DurbinWatsonSpec)));
    lines.push(`clean ${describe(durbinWatson({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(durbinWatson({ name: "main", op: "configure", residuals: [0.5, -0.2, 0.3, 0.8, -0.4, 0.1, -0.6, 0.2] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DurbinWatsonSpec, DurbinWatsonResult>("durbinWatson", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DurbinWatsonSpec, DurbinWatsonResult>("durbinWatson", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-residuals", () =>
      trap<DurbinWatsonSpec, DurbinWatsonResult>("durbinWatson", { name: "other", op: "configure", residuals: [0.5, -0.2] })));
    lines.push(`clean ${describe(durbinWatson({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(durbinWatson({ name: "main", op: "configure", residuals: [0.5, -0.2, 0.3, 0.8, -0.4, 0.1, -0.6, 0.2] })));
    const g = gate({ question: "finish durbin-watson?" });
    const status = durbinWatson({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
