// streamability-ratio trap test workflow (sequence 2026-12-25bg slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  streamabilityRatio,
  type StreamabilityRatioResult,
  type StreamabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface StreamabilityRatioInput { mode: string; label: string }
export interface StreamabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: StreamabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: StreamabilityRatioInput,
): StreamabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(streamabilityRatio({ name: "main", op: "configure", streamabilityfigures: [820, 1000, 600] })));
    lines.push(describe(streamabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(streamabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(streamabilityRatio({ name: "main", op: "configure", streamabilityfigures: [820, 1000, 600] })));
    lines.push(attempt("bad-op", () => streamabilityRatio({ name: "main", op: "peek" } as unknown as StreamabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => streamabilityRatio({ name: "main", op: "configure", streamabilityfigures: [820, 1000, 600] })));
    lines.push(attempt("query-before-configure", () => streamabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-streamabilityfigures", () => streamabilityRatio({ name: "other", op: "configure", streamabilityfigures: [] } as unknown as StreamabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => streamabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as StreamabilityRatioSpec)));
    lines.push(attempt("streamabilityfigures-on-query", () => streamabilityRatio({ name: "main", op: "query", streamabilityfigures: [820, 1000, 600], probe: 1 } as unknown as StreamabilityRatioSpec)));
    lines.push(attempt("secret-name", () => streamabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => streamabilityRatio({ name: "main", op: "status", password: "x" } as unknown as StreamabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => streamabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as StreamabilityRatioSpec)));
    lines.push(`clean ${describe(streamabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(streamabilityRatio({ name: "main", op: "configure", streamabilityfigures: [820, 1000, 600] })));
    lines.push(attempt("direct-garbage", () =>
      trap<StreamabilityRatioSpec, StreamabilityRatioResult>("streamabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<StreamabilityRatioSpec, StreamabilityRatioResult>("streamabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-streamabilityfigures", () =>
      trap<StreamabilityRatioSpec, StreamabilityRatioResult>("streamabilityRatio", { name: "other", op: "configure", streamabilityfigures: [] })));
    lines.push(`clean ${describe(streamabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(streamabilityRatio({ name: "main", op: "configure", streamabilityfigures: [820, 1000, 600] })));
    const g = gate({ question: "finish streamability-ratio?" });
    const status = streamabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
