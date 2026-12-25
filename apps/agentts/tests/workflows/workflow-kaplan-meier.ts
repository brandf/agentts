// kaplan-meier trap test workflow (PM
// 2026-12-24m slice 3). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  kaplanMeier,
  type KaplanMeierResult,
  type KaplanMeierSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface KaplanMeierInput { mode: string; label: string }
export interface KaplanMeierOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: KaplanMeierResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: KaplanMeierInput,
): KaplanMeierOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(kaplanMeier({ name: "main", op: "configure", durations: [1, 2, 3, 4, 5], events: [1, 1, 0, 1, 1] })));
    lines.push(describe(kaplanMeier({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(kaplanMeier({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(kaplanMeier({ name: "main", op: "configure", durations: [1, 2, 3, 4, 5], events: [1, 1, 0, 1, 1] })));
    lines.push(attempt("bad-op", () => kaplanMeier({ name: "main", op: "peek" } as unknown as KaplanMeierSpec)));
    lines.push(attempt("reconfigure", () => kaplanMeier({ name: "main", op: "configure", durations: [1, 2, 3, 4, 5], events: [1, 1, 0, 1, 1] })));
    lines.push(attempt("query-before-configure", () => kaplanMeier({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-durations", () => kaplanMeier({ name: "other", op: "configure", durations: [1, -2], events: [1, 1] } as unknown as KaplanMeierSpec)));
    lines.push(attempt("bad-events", () => kaplanMeier({ name: "other", op: "configure", durations: [1, 2, 3, 4, 5], events: [1, 2, 0, 1, 1] } as unknown as KaplanMeierSpec)));
    lines.push(attempt("bad-probe", () => kaplanMeier({ name: "main", op: "query", probe: 0 } as unknown as KaplanMeierSpec)));
    lines.push(attempt("durations-on-query", () => kaplanMeier({ name: "main", op: "query", durations: [1, 2, 3, 4, 5], probe: 1 } as unknown as KaplanMeierSpec)));
    lines.push(attempt("secret-name", () => kaplanMeier({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => kaplanMeier({ name: "main", op: "status", password: "x" } as unknown as KaplanMeierSpec)));
    lines.push(attempt("unknown-field", () => kaplanMeier({ name: "main", op: "status", retries: 3 } as unknown as KaplanMeierSpec)));
    lines.push(`clean ${describe(kaplanMeier({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(kaplanMeier({ name: "main", op: "configure", durations: [1, 2, 3, 4, 5], events: [1, 1, 0, 1, 1] })));
    lines.push(attempt("direct-garbage", () =>
      trap<KaplanMeierSpec, KaplanMeierResult>("kaplanMeier", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<KaplanMeierSpec, KaplanMeierResult>("kaplanMeier", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-events", () =>
      trap<KaplanMeierSpec, KaplanMeierResult>("kaplanMeier", { name: "other", op: "configure", durations: [1, 2, 3, 4, 5], events: [0, 0, 0, 0, 0] })));
    lines.push(`clean ${describe(kaplanMeier({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(kaplanMeier({ name: "main", op: "configure", durations: [1, 2, 3, 4, 5], events: [1, 1, 0, 1, 1] })));
    const g = gate({ question: "finish kaplan-meier?" });
    const status = kaplanMeier({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
