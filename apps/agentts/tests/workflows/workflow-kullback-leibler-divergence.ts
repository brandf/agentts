// kullback-leibler-divergence trap test workflow (PM 2026-12-25m slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  kullbackLeiblerDivergence,
  type KullbackLeiblerDivergenceResult,
  type KullbackLeiblerDivergenceSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface KullbackLeiblerDivergenceInput { mode: string; label: string }
export interface KullbackLeiblerDivergenceOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: KullbackLeiblerDivergenceResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: KullbackLeiblerDivergenceInput,
): KullbackLeiblerDivergenceOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(kullbackLeiblerDivergence({ name: "main", op: "configure", firstdistribution: [0.6, 0.3, 0.1], seconddistribution: [0.2, 0.3, 0.5] })));
    lines.push(describe(kullbackLeiblerDivergence({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(kullbackLeiblerDivergence({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(kullbackLeiblerDivergence({ name: "main", op: "configure", firstdistribution: [0.6, 0.3, 0.1], seconddistribution: [0.2, 0.3, 0.5] })));
    lines.push(attempt("bad-op", () => kullbackLeiblerDivergence({ name: "main", op: "peek" } as unknown as KullbackLeiblerDivergenceSpec)));
    lines.push(attempt("reconfigure", () => kullbackLeiblerDivergence({ name: "main", op: "configure", firstdistribution: [0.6, 0.3, 0.1], seconddistribution: [0.2, 0.3, 0.5] })));
    lines.push(attempt("query-before-configure", () => kullbackLeiblerDivergence({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-firstdistribution", () => kullbackLeiblerDivergence({ name: "other", op: "configure", firstdistribution: [1], seconddistribution: [0.2, 0.3, 0.5] } as unknown as KullbackLeiblerDivergenceSpec)));
    lines.push(attempt("bad-seconddistribution", () => kullbackLeiblerDivergence({ name: "other", op: "configure", firstdistribution: [0.6, 0.3, 0.1], seconddistribution: [1] } as unknown as KullbackLeiblerDivergenceSpec)));
    lines.push(attempt("bad-probe", () => kullbackLeiblerDivergence({ name: "main", op: "query", probe: 0 } as unknown as KullbackLeiblerDivergenceSpec)));
    lines.push(attempt("firstdistribution-on-query", () => kullbackLeiblerDivergence({ name: "main", op: "query", firstdistribution: [0.6, 0.3, 0.1], probe: 1 } as unknown as KullbackLeiblerDivergenceSpec)));
    lines.push(attempt("secret-name", () => kullbackLeiblerDivergence({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => kullbackLeiblerDivergence({ name: "main", op: "status", password: "x" } as unknown as KullbackLeiblerDivergenceSpec)));
    lines.push(attempt("unknown-field", () => kullbackLeiblerDivergence({ name: "main", op: "status", retries: 3 } as unknown as KullbackLeiblerDivergenceSpec)));
    lines.push(`clean ${describe(kullbackLeiblerDivergence({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(kullbackLeiblerDivergence({ name: "main", op: "configure", firstdistribution: [0.6, 0.3, 0.1], seconddistribution: [0.2, 0.3, 0.5] })));
    lines.push(attempt("direct-garbage", () =>
      trap<KullbackLeiblerDivergenceSpec, KullbackLeiblerDivergenceResult>("kullbackLeiblerDivergence", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<KullbackLeiblerDivergenceSpec, KullbackLeiblerDivergenceResult>("kullbackLeiblerDivergence", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-seconddistribution", () =>
      trap<KullbackLeiblerDivergenceSpec, KullbackLeiblerDivergenceResult>("kullbackLeiblerDivergence", { name: "other", op: "configure", firstdistribution: [0.6, 0.3, 0.1], seconddistribution: [1] })));
    lines.push(`clean ${describe(kullbackLeiblerDivergence({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(kullbackLeiblerDivergence({ name: "main", op: "configure", firstdistribution: [0.6, 0.3, 0.1], seconddistribution: [0.2, 0.3, 0.5] })));
    const g = gate({ question: "finish kullback-leibler-divergence?" });
    const status = kullbackLeiblerDivergence({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
