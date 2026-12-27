// taggability-ratio trap test workflow (sequence 2026-12-25bl slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  taggabilityRatio,
  type TaggabilityRatioResult,
  type TaggabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface TaggabilityRatioInput { mode: string; label: string }
export interface TaggabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: TaggabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: TaggabilityRatioInput,
): TaggabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(taggabilityRatio({ name: "main", op: "configure", taggabilityfigures: [710, 1000, 480] })));
    lines.push(describe(taggabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(taggabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(taggabilityRatio({ name: "main", op: "configure", taggabilityfigures: [710, 1000, 480] })));
    lines.push(attempt("bad-op", () => taggabilityRatio({ name: "main", op: "peek" } as unknown as TaggabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => taggabilityRatio({ name: "main", op: "configure", taggabilityfigures: [710, 1000, 480] })));
    lines.push(attempt("query-before-configure", () => taggabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-taggabilityfigures", () => taggabilityRatio({ name: "other", op: "configure", taggabilityfigures: [] } as unknown as TaggabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => taggabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as TaggabilityRatioSpec)));
    lines.push(attempt("taggabilityfigures-on-query", () => taggabilityRatio({ name: "main", op: "query", taggabilityfigures: [710, 1000, 480], probe: 1 } as unknown as TaggabilityRatioSpec)));
    lines.push(attempt("secret-name", () => taggabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => taggabilityRatio({ name: "main", op: "status", password: "x" } as unknown as TaggabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => taggabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as TaggabilityRatioSpec)));
    lines.push(`clean ${describe(taggabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(taggabilityRatio({ name: "main", op: "configure", taggabilityfigures: [710, 1000, 480] })));
    lines.push(attempt("direct-garbage", () =>
      trap<TaggabilityRatioSpec, TaggabilityRatioResult>("taggabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<TaggabilityRatioSpec, TaggabilityRatioResult>("taggabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-taggabilityfigures", () =>
      trap<TaggabilityRatioSpec, TaggabilityRatioResult>("taggabilityRatio", { name: "other", op: "configure", taggabilityfigures: [] })));
    lines.push(`clean ${describe(taggabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(taggabilityRatio({ name: "main", op: "configure", taggabilityfigures: [710, 1000, 480] })));
    const g = gate({ question: "finish taggability-ratio?" });
    const status = taggabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
