// nelson-aalen trap test workflow (PM 2026-12-24v slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  nelsonAalen,
  type NelsonAalenResult,
  type NelsonAalenSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface NelsonAalenInput { mode: string; label: string }
export interface NelsonAalenOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: NelsonAalenResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: NelsonAalenInput,
): NelsonAalenOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(nelsonAalen({ name: "main", op: "configure", times: [1, 2, 2, 3, 4, 5], events: [1, 1, 0, 1, 0, 1] })));
    lines.push(describe(nelsonAalen({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(nelsonAalen({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(nelsonAalen({ name: "main", op: "configure", times: [1, 2, 2, 3, 4, 5], events: [1, 1, 0, 1, 0, 1] })));
    lines.push(attempt("bad-op", () => nelsonAalen({ name: "main", op: "peek" } as unknown as NelsonAalenSpec)));
    lines.push(attempt("reconfigure", () => nelsonAalen({ name: "main", op: "configure", times: [1, 2, 2, 3, 4, 5], events: [1, 1, 0, 1, 0, 1] })));
    lines.push(attempt("query-before-configure", () => nelsonAalen({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-times", () => nelsonAalen({ name: "other", op: "configure", times: [0, 2, 2, 3, 4, 5], events: [1, 1, 0, 1, 0, 1] } as unknown as NelsonAalenSpec)));
    lines.push(attempt("bad-events", () => nelsonAalen({ name: "other", op: "configure", times: [1, 2, 2, 3, 4, 5], events: [1, 2, 0, 1, 0, 1] } as unknown as NelsonAalenSpec)));
    lines.push(attempt("bad-probe", () => nelsonAalen({ name: "main", op: "query", probe: 0 } as unknown as NelsonAalenSpec)));
    lines.push(attempt("times-on-query", () => nelsonAalen({ name: "main", op: "query", times: [1, 2, 2, 3, 4, 5], probe: 1 } as unknown as NelsonAalenSpec)));
    lines.push(attempt("secret-name", () => nelsonAalen({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => nelsonAalen({ name: "main", op: "status", password: "x" } as unknown as NelsonAalenSpec)));
    lines.push(attempt("unknown-field", () => nelsonAalen({ name: "main", op: "status", retries: 3 } as unknown as NelsonAalenSpec)));
    lines.push(`clean ${describe(nelsonAalen({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(nelsonAalen({ name: "main", op: "configure", times: [1, 2, 2, 3, 4, 5], events: [1, 1, 0, 1, 0, 1] })));
    lines.push(attempt("direct-garbage", () =>
      trap<NelsonAalenSpec, NelsonAalenResult>("nelsonAalen", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<NelsonAalenSpec, NelsonAalenResult>("nelsonAalen", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-events", () =>
      trap<NelsonAalenSpec, NelsonAalenResult>("nelsonAalen", { name: "other", op: "configure", times: [1, 2, 2, 3, 4, 5], events: [1, 2, 0, 1, 0, 1] })));
    lines.push(`clean ${describe(nelsonAalen({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(nelsonAalen({ name: "main", op: "configure", times: [1, 2, 2, 3, 4, 5], events: [1, 1, 0, 1, 0, 1] })));
    const g = gate({ question: "finish nelson-aalen?" });
    const status = nelsonAalen({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
