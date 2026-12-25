// homogeneity-score trap test workflow (PM 2026-12-25l slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  homogeneityScore,
  type HomogeneityScoreResult,
  type HomogeneityScoreSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface HomogeneityScoreInput { mode: string; label: string }
export interface HomogeneityScoreOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: HomogeneityScoreResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: HomogeneityScoreInput,
): HomogeneityScoreOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(homogeneityScore({ name: "main", op: "configure", firstlabels: [1, 1, 2, 2, 3, 3], secondlabels: [1, 1, 1, 2, 3, 3] })));
    lines.push(describe(homogeneityScore({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(homogeneityScore({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(homogeneityScore({ name: "main", op: "configure", firstlabels: [1, 1, 2, 2, 3, 3], secondlabels: [1, 1, 1, 2, 3, 3] })));
    lines.push(attempt("bad-op", () => homogeneityScore({ name: "main", op: "peek" } as unknown as HomogeneityScoreSpec)));
    lines.push(attempt("reconfigure", () => homogeneityScore({ name: "main", op: "configure", firstlabels: [1, 1, 2, 2, 3, 3], secondlabels: [1, 1, 1, 2, 3, 3] })));
    lines.push(attempt("query-before-configure", () => homogeneityScore({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-firstlabels", () => homogeneityScore({ name: "other", op: "configure", firstlabels: [1], secondlabels: [1, 1, 1, 2, 3, 3] } as unknown as HomogeneityScoreSpec)));
    lines.push(attempt("bad-secondlabels", () => homogeneityScore({ name: "other", op: "configure", firstlabels: [1, 1, 2, 2, 3, 3], secondlabels: [1] } as unknown as HomogeneityScoreSpec)));
    lines.push(attempt("bad-probe", () => homogeneityScore({ name: "main", op: "query", probe: 0 } as unknown as HomogeneityScoreSpec)));
    lines.push(attempt("firstlabels-on-query", () => homogeneityScore({ name: "main", op: "query", firstlabels: [1, 1, 2, 2, 3, 3], probe: 1 } as unknown as HomogeneityScoreSpec)));
    lines.push(attempt("secret-name", () => homogeneityScore({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => homogeneityScore({ name: "main", op: "status", password: "x" } as unknown as HomogeneityScoreSpec)));
    lines.push(attempt("unknown-field", () => homogeneityScore({ name: "main", op: "status", retries: 3 } as unknown as HomogeneityScoreSpec)));
    lines.push(`clean ${describe(homogeneityScore({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(homogeneityScore({ name: "main", op: "configure", firstlabels: [1, 1, 2, 2, 3, 3], secondlabels: [1, 1, 1, 2, 3, 3] })));
    lines.push(attempt("direct-garbage", () =>
      trap<HomogeneityScoreSpec, HomogeneityScoreResult>("homogeneityScore", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<HomogeneityScoreSpec, HomogeneityScoreResult>("homogeneityScore", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-secondlabels", () =>
      trap<HomogeneityScoreSpec, HomogeneityScoreResult>("homogeneityScore", { name: "other", op: "configure", firstlabels: [1, 1, 2, 2, 3, 3], secondlabels: [1] })));
    lines.push(`clean ${describe(homogeneityScore({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(homogeneityScore({ name: "main", op: "configure", firstlabels: [1, 1, 2, 2, 3, 3], secondlabels: [1, 1, 1, 2, 3, 3] })));
    const g = gate({ question: "finish homogeneity-score?" });
    const status = homogeneityScore({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
