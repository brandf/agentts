// simhash trap test workflow (PM
// 2026-12-24g slice 1). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  simhash,
  type SimhashResult,
  type SimhashSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SimhashInput { mode: string; label: string }
export interface SimhashOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SimhashResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SimhashInput,
): SimhashOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(simhash({ name: "main", op: "configure", documents: ["alpha:agent memory journal replay durable", "beta:agent memory journal replay durable state", "gamma:cnc spindle toolpath stock fixture", "delta:garden tomato basil watering sunlight"] })));
    lines.push(describe(simhash({ name: "main", op: "query", probe: "agent memory journal replay" })));
    lines.push(describe(simhash({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(simhash({ name: "main", op: "configure", documents: ["alpha:agent memory journal replay durable", "beta:agent memory journal replay durable state", "gamma:cnc spindle toolpath stock fixture", "delta:garden tomato basil watering sunlight"] })));
    lines.push(attempt("bad-op", () => simhash({ name: "main", op: "peek" } as unknown as SimhashSpec)));
    lines.push(attempt("reconfigure", () => simhash({ name: "main", op: "configure", documents: ["alpha:agent memory journal replay durable", "beta:agent memory journal replay durable state", "gamma:cnc spindle toolpath stock fixture", "delta:garden tomato basil watering sunlight"] })));
    lines.push(attempt("query-before-configure", () => simhash({ name: "fresh", op: "query", probe: "agent memory journal replay" })));
    lines.push(attempt("bad-documents", () => simhash({ name: "other", op: "configure", documents: ["alpha:agent memory", "alpha:agent journal"] })));
    lines.push(attempt("bad-probe", () => simhash({ name: "main", op: "query", probe: "Agent!" })));
    lines.push(attempt("documents-on-query", () => simhash({ name: "main", op: "query", documents: ["alpha:agent memory", "beta:agent journal"], probe: "agent memory" })));
    lines.push(attempt("secret-name", () => simhash({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => simhash({ name: "main", op: "status", password: "x" } as unknown as SimhashSpec)));
    lines.push(attempt("unknown-field", () => simhash({ name: "main", op: "status", retries: 3 } as unknown as SimhashSpec)));
    lines.push(`clean ${describe(simhash({ name: "main", op: "query", probe: "agent memory journal replay" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(simhash({ name: "main", op: "configure", documents: ["alpha:agent memory journal replay durable", "beta:agent memory journal replay durable state", "gamma:cnc spindle toolpath stock fixture", "delta:garden tomato basil watering sunlight"] })));
    lines.push(attempt("direct-garbage", () =>
      trap<SimhashSpec, SimhashResult>("simhash", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SimhashSpec, SimhashResult>("simhash", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-documents", () =>
      trap<SimhashSpec, SimhashResult>("simhash", { name: "other", op: "configure", documents: ["alpha:agent memory"] })));
    lines.push(`clean ${describe(simhash({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(simhash({ name: "main", op: "configure", documents: ["alpha:agent memory journal replay durable", "beta:agent memory journal replay durable state", "gamma:cnc spindle toolpath stock fixture", "delta:garden tomato basil watering sunlight"] })));
    const g = gate({ question: "finish simhash?" });
    const status = simhash({ name: "main", op: "query", probe: "agent memory journal replay" });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
