// jackknife-richness trap test workflow (PM 2026-12-25s slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  jackknifeRichness,
  type JackknifeRichnessResult,
  type JackknifeRichnessSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface JackknifeRichnessInput { mode: string; label: string }
export interface JackknifeRichnessOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: JackknifeRichnessResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: JackknifeRichnessInput,
): JackknifeRichnessOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(jackknifeRichness({ name: "main", op: "configure", counts: [1, 1, 2, 10, 20, 30] })));
    lines.push(describe(jackknifeRichness({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(jackknifeRichness({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(jackknifeRichness({ name: "main", op: "configure", counts: [1, 1, 2, 10, 20, 30] })));
    lines.push(attempt("bad-op", () => jackknifeRichness({ name: "main", op: "peek" } as unknown as JackknifeRichnessSpec)));
    lines.push(attempt("reconfigure", () => jackknifeRichness({ name: "main", op: "configure", counts: [1, 1, 2, 10, 20, 30] })));
    lines.push(attempt("query-before-configure", () => jackknifeRichness({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-counts", () => jackknifeRichness({ name: "other", op: "configure", counts: [] } as unknown as JackknifeRichnessSpec)));
    lines.push(attempt("bad-probe", () => jackknifeRichness({ name: "main", op: "query", probe: 0 } as unknown as JackknifeRichnessSpec)));
    lines.push(attempt("counts-on-query", () => jackknifeRichness({ name: "main", op: "query", counts: [1, 1, 2, 10, 20, 30], probe: 1 } as unknown as JackknifeRichnessSpec)));
    lines.push(attempt("secret-name", () => jackknifeRichness({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => jackknifeRichness({ name: "main", op: "status", password: "x" } as unknown as JackknifeRichnessSpec)));
    lines.push(attempt("unknown-field", () => jackknifeRichness({ name: "main", op: "status", retries: 3 } as unknown as JackknifeRichnessSpec)));
    lines.push(`clean ${describe(jackknifeRichness({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(jackknifeRichness({ name: "main", op: "configure", counts: [1, 1, 2, 10, 20, 30] })));
    lines.push(attempt("direct-garbage", () =>
      trap<JackknifeRichnessSpec, JackknifeRichnessResult>("jackknifeRichness", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<JackknifeRichnessSpec, JackknifeRichnessResult>("jackknifeRichness", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-counts", () =>
      trap<JackknifeRichnessSpec, JackknifeRichnessResult>("jackknifeRichness", { name: "other", op: "configure", counts: [] })));
    lines.push(`clean ${describe(jackknifeRichness({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(jackknifeRichness({ name: "main", op: "configure", counts: [1, 1, 2, 10, 20, 30] })));
    const g = gate({ question: "finish jackknife-richness?" });
    const status = jackknifeRichness({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
