// macaulay-duration trap test workflow (sequence 2026-12-25z slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  macaulayDuration,
  type MacaulayDurationResult,
  type MacaulayDurationSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface MacaulayDurationInput { mode: string; label: string }
export interface MacaulayDurationOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: MacaulayDurationResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: MacaulayDurationInput,
): MacaulayDurationOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(macaulayDuration({ name: "main", op: "configure", bond: [100, 0.05, 0.05, 3] })));
    lines.push(describe(macaulayDuration({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(macaulayDuration({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(macaulayDuration({ name: "main", op: "configure", bond: [100, 0.05, 0.05, 3] })));
    lines.push(attempt("bad-op", () => macaulayDuration({ name: "main", op: "peek" } as unknown as MacaulayDurationSpec)));
    lines.push(attempt("reconfigure", () => macaulayDuration({ name: "main", op: "configure", bond: [100, 0.05, 0.05, 3] })));
    lines.push(attempt("query-before-configure", () => macaulayDuration({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-bond", () => macaulayDuration({ name: "other", op: "configure", bond: [] } as unknown as MacaulayDurationSpec)));
    lines.push(attempt("bad-probe", () => macaulayDuration({ name: "main", op: "query", probe: 0 } as unknown as MacaulayDurationSpec)));
    lines.push(attempt("bond-on-query", () => macaulayDuration({ name: "main", op: "query", bond: [100, 0.05, 0.05, 3], probe: 1 } as unknown as MacaulayDurationSpec)));
    lines.push(attempt("secret-name", () => macaulayDuration({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => macaulayDuration({ name: "main", op: "status", password: "x" } as unknown as MacaulayDurationSpec)));
    lines.push(attempt("unknown-field", () => macaulayDuration({ name: "main", op: "status", retries: 3 } as unknown as MacaulayDurationSpec)));
    lines.push(`clean ${describe(macaulayDuration({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(macaulayDuration({ name: "main", op: "configure", bond: [100, 0.05, 0.05, 3] })));
    lines.push(attempt("direct-garbage", () =>
      trap<MacaulayDurationSpec, MacaulayDurationResult>("macaulayDuration", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<MacaulayDurationSpec, MacaulayDurationResult>("macaulayDuration", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-bond", () =>
      trap<MacaulayDurationSpec, MacaulayDurationResult>("macaulayDuration", { name: "other", op: "configure", bond: [] })));
    lines.push(`clean ${describe(macaulayDuration({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(macaulayDuration({ name: "main", op: "configure", bond: [100, 0.05, 0.05, 3] })));
    const g = gate({ question: "finish macaulay-duration?" });
    const status = macaulayDuration({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
