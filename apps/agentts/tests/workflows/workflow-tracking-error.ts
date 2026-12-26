// tracking-error trap test workflow (sequence 2026-12-25ad slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  trackingError,
  type TrackingErrorResult,
  type TrackingErrorSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface TrackingErrorInput { mode: string; label: string }
export interface TrackingErrorOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: TrackingErrorResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: TrackingErrorInput,
): TrackingErrorOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(trackingError({ name: "main", op: "configure", trackinginputs: [0.06, 0.03, 0.02] })));
    lines.push(describe(trackingError({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(trackingError({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(trackingError({ name: "main", op: "configure", trackinginputs: [0.06, 0.03, 0.02] })));
    lines.push(attempt("bad-op", () => trackingError({ name: "main", op: "peek" } as unknown as TrackingErrorSpec)));
    lines.push(attempt("reconfigure", () => trackingError({ name: "main", op: "configure", trackinginputs: [0.06, 0.03, 0.02] })));
    lines.push(attempt("query-before-configure", () => trackingError({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-trackinginputs", () => trackingError({ name: "other", op: "configure", trackinginputs: [] } as unknown as TrackingErrorSpec)));
    lines.push(attempt("bad-probe", () => trackingError({ name: "main", op: "query", probe: 0 } as unknown as TrackingErrorSpec)));
    lines.push(attempt("trackinginputs-on-query", () => trackingError({ name: "main", op: "query", trackinginputs: [0.06, 0.03, 0.02], probe: 1 } as unknown as TrackingErrorSpec)));
    lines.push(attempt("secret-name", () => trackingError({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => trackingError({ name: "main", op: "status", password: "x" } as unknown as TrackingErrorSpec)));
    lines.push(attempt("unknown-field", () => trackingError({ name: "main", op: "status", retries: 3 } as unknown as TrackingErrorSpec)));
    lines.push(`clean ${describe(trackingError({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(trackingError({ name: "main", op: "configure", trackinginputs: [0.06, 0.03, 0.02] })));
    lines.push(attempt("direct-garbage", () =>
      trap<TrackingErrorSpec, TrackingErrorResult>("trackingError", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<TrackingErrorSpec, TrackingErrorResult>("trackingError", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-trackinginputs", () =>
      trap<TrackingErrorSpec, TrackingErrorResult>("trackingError", { name: "other", op: "configure", trackinginputs: [] })));
    lines.push(`clean ${describe(trackingError({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(trackingError({ name: "main", op: "configure", trackinginputs: [0.06, 0.03, 0.02] })));
    const g = gate({ question: "finish tracking-error?" });
    const status = trackingError({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
