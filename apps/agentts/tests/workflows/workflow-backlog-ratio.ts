// backlog-ratio trap test workflow (sequence 2026-12-25aw slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  backlogRatio,
  type BacklogRatioResult,
  type BacklogRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BacklogRatioInput { mode: string; label: string }
export interface BacklogRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BacklogRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: BacklogRatioInput,
): BacklogRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(backlogRatio({ name: "main", op: "configure", backlogfigures: [260, 1000, 170] })));
    lines.push(describe(backlogRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(backlogRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(backlogRatio({ name: "main", op: "configure", backlogfigures: [260, 1000, 170] })));
    lines.push(attempt("bad-op", () => backlogRatio({ name: "main", op: "peek" } as unknown as BacklogRatioSpec)));
    lines.push(attempt("reconfigure", () => backlogRatio({ name: "main", op: "configure", backlogfigures: [260, 1000, 170] })));
    lines.push(attempt("query-before-configure", () => backlogRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-backlogfigures", () => backlogRatio({ name: "other", op: "configure", backlogfigures: [] } as unknown as BacklogRatioSpec)));
    lines.push(attempt("bad-probe", () => backlogRatio({ name: "main", op: "query", probe: 0 } as unknown as BacklogRatioSpec)));
    lines.push(attempt("backlogfigures-on-query", () => backlogRatio({ name: "main", op: "query", backlogfigures: [260, 1000, 170], probe: 1 } as unknown as BacklogRatioSpec)));
    lines.push(attempt("secret-name", () => backlogRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => backlogRatio({ name: "main", op: "status", password: "x" } as unknown as BacklogRatioSpec)));
    lines.push(attempt("unknown-field", () => backlogRatio({ name: "main", op: "status", retries: 3 } as unknown as BacklogRatioSpec)));
    lines.push(`clean ${describe(backlogRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(backlogRatio({ name: "main", op: "configure", backlogfigures: [260, 1000, 170] })));
    lines.push(attempt("direct-garbage", () =>
      trap<BacklogRatioSpec, BacklogRatioResult>("backlogRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BacklogRatioSpec, BacklogRatioResult>("backlogRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-backlogfigures", () =>
      trap<BacklogRatioSpec, BacklogRatioResult>("backlogRatio", { name: "other", op: "configure", backlogfigures: [] })));
    lines.push(`clean ${describe(backlogRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(backlogRatio({ name: "main", op: "configure", backlogfigures: [260, 1000, 170] })));
    const g = gate({ question: "finish backlog-ratio?" });
    const status = backlogRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
