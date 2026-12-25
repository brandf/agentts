// restricted-mean-survival trap test workflow (PM 2026-12-25i slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  restrictedMeanSurvival,
  type RestrictedMeanSurvivalResult,
  type RestrictedMeanSurvivalSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RestrictedMeanSurvivalInput { mode: string; label: string }
export interface RestrictedMeanSurvivalOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RestrictedMeanSurvivalResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RestrictedMeanSurvivalInput,
): RestrictedMeanSurvivalOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(restrictedMeanSurvival({ name: "main", op: "configure", times: [1, 2, 3, 4, 5, 6], events: [1, 1, 0, 1, 1, 0], tau: 5 })));
    lines.push(describe(restrictedMeanSurvival({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(restrictedMeanSurvival({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(restrictedMeanSurvival({ name: "main", op: "configure", times: [1, 2, 3, 4, 5, 6], events: [1, 1, 0, 1, 1, 0], tau: 5 })));
    lines.push(attempt("bad-op", () => restrictedMeanSurvival({ name: "main", op: "peek" } as unknown as RestrictedMeanSurvivalSpec)));
    lines.push(attempt("reconfigure", () => restrictedMeanSurvival({ name: "main", op: "configure", times: [1, 2, 3, 4, 5, 6], events: [1, 1, 0, 1, 1, 0], tau: 5 })));
    lines.push(attempt("query-before-configure", () => restrictedMeanSurvival({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-times", () => restrictedMeanSurvival({ name: "other", op: "configure", times: [1], events: [1, 1, 0, 1, 1, 0], tau: 5 } as unknown as RestrictedMeanSurvivalSpec)));
    lines.push(attempt("bad-events", () => restrictedMeanSurvival({ name: "other", op: "configure", times: [1, 2, 3, 4, 5, 6], events: [1], tau: 5 } as unknown as RestrictedMeanSurvivalSpec)));
    lines.push(attempt("bad-tau", () => restrictedMeanSurvival({ name: "other", op: "configure", times: [1, 2, 3, 4, 5, 6], events: [1, 1, 0, 1, 1, 0], tau: 0 } as unknown as RestrictedMeanSurvivalSpec)));
    lines.push(attempt("bad-probe", () => restrictedMeanSurvival({ name: "main", op: "query", probe: 0 } as unknown as RestrictedMeanSurvivalSpec)));
    lines.push(attempt("times-on-query", () => restrictedMeanSurvival({ name: "main", op: "query", times: [1, 2, 3, 4, 5, 6], probe: 1 } as unknown as RestrictedMeanSurvivalSpec)));
    lines.push(attempt("secret-name", () => restrictedMeanSurvival({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => restrictedMeanSurvival({ name: "main", op: "status", password: "x" } as unknown as RestrictedMeanSurvivalSpec)));
    lines.push(attempt("unknown-field", () => restrictedMeanSurvival({ name: "main", op: "status", retries: 3 } as unknown as RestrictedMeanSurvivalSpec)));
    lines.push(`clean ${describe(restrictedMeanSurvival({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(restrictedMeanSurvival({ name: "main", op: "configure", times: [1, 2, 3, 4, 5, 6], events: [1, 1, 0, 1, 1, 0], tau: 5 })));
    lines.push(attempt("direct-garbage", () =>
      trap<RestrictedMeanSurvivalSpec, RestrictedMeanSurvivalResult>("restrictedMeanSurvival", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RestrictedMeanSurvivalSpec, RestrictedMeanSurvivalResult>("restrictedMeanSurvival", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-tau", () =>
      trap<RestrictedMeanSurvivalSpec, RestrictedMeanSurvivalResult>("restrictedMeanSurvival", { name: "other", op: "configure", times: [1, 2, 3, 4, 5, 6], events: [1, 1, 0, 1, 1, 0], tau: 0 })));
    lines.push(`clean ${describe(restrictedMeanSurvival({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(restrictedMeanSurvival({ name: "main", op: "configure", times: [1, 2, 3, 4, 5, 6], events: [1, 1, 0, 1, 1, 0], tau: 5 })));
    const g = gate({ question: "finish restricted-mean-survival?" });
    const status = restrictedMeanSurvival({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
