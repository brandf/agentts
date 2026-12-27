// commentability-ratio trap test workflow (sequence 2026-12-25bk slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  commentabilityRatio,
  type CommentabilityRatioResult,
  type CommentabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CommentabilityRatioInput { mode: string; label: string }
export interface CommentabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CommentabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CommentabilityRatioInput,
): CommentabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(commentabilityRatio({ name: "main", op: "configure", commentabilityfigures: [690, 1000, 460] })));
    lines.push(describe(commentabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(commentabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(commentabilityRatio({ name: "main", op: "configure", commentabilityfigures: [690, 1000, 460] })));
    lines.push(attempt("bad-op", () => commentabilityRatio({ name: "main", op: "peek" } as unknown as CommentabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => commentabilityRatio({ name: "main", op: "configure", commentabilityfigures: [690, 1000, 460] })));
    lines.push(attempt("query-before-configure", () => commentabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-commentabilityfigures", () => commentabilityRatio({ name: "other", op: "configure", commentabilityfigures: [] } as unknown as CommentabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => commentabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as CommentabilityRatioSpec)));
    lines.push(attempt("commentabilityfigures-on-query", () => commentabilityRatio({ name: "main", op: "query", commentabilityfigures: [690, 1000, 460], probe: 1 } as unknown as CommentabilityRatioSpec)));
    lines.push(attempt("secret-name", () => commentabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => commentabilityRatio({ name: "main", op: "status", password: "x" } as unknown as CommentabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => commentabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as CommentabilityRatioSpec)));
    lines.push(`clean ${describe(commentabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(commentabilityRatio({ name: "main", op: "configure", commentabilityfigures: [690, 1000, 460] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CommentabilityRatioSpec, CommentabilityRatioResult>("commentabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CommentabilityRatioSpec, CommentabilityRatioResult>("commentabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-commentabilityfigures", () =>
      trap<CommentabilityRatioSpec, CommentabilityRatioResult>("commentabilityRatio", { name: "other", op: "configure", commentabilityfigures: [] })));
    lines.push(`clean ${describe(commentabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(commentabilityRatio({ name: "main", op: "configure", commentabilityfigures: [690, 1000, 460] })));
    const g = gate({ question: "finish commentability-ratio?" });
    const status = commentabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
