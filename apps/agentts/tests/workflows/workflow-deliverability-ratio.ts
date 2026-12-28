// deliverability-ratio trap test workflow (sequence 2026-12-25da slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  deliverabilityRatio,
  type DeliverabilityRatioResult,
  type DeliverabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DeliverabilityRatioInput { mode: string; label: string }
export interface DeliverabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DeliverabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DeliverabilityRatioInput,
): DeliverabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(deliverabilityRatio({ name: "main", op: "configure", deliverabilityfigures: [820, 1000, 460] })));
    lines.push(describe(deliverabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(deliverabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(deliverabilityRatio({ name: "main", op: "configure", deliverabilityfigures: [820, 1000, 460] })));
    lines.push(attempt("bad-op", () => deliverabilityRatio({ name: "main", op: "peek" } as unknown as DeliverabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => deliverabilityRatio({ name: "main", op: "configure", deliverabilityfigures: [820, 1000, 460] })));
    lines.push(attempt("query-before-configure", () => deliverabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-deliverabilityfigures", () => deliverabilityRatio({ name: "other", op: "configure", deliverabilityfigures: [] } as unknown as DeliverabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => deliverabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as DeliverabilityRatioSpec)));
    lines.push(attempt("deliverabilityfigures-on-query", () => deliverabilityRatio({ name: "main", op: "query", deliverabilityfigures: [820, 1000, 460], probe: 1 } as unknown as DeliverabilityRatioSpec)));
    lines.push(attempt("secret-name", () => deliverabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => deliverabilityRatio({ name: "main", op: "status", password: "x" } as unknown as DeliverabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => deliverabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as DeliverabilityRatioSpec)));
    lines.push(`clean ${describe(deliverabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(deliverabilityRatio({ name: "main", op: "configure", deliverabilityfigures: [820, 1000, 460] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DeliverabilityRatioSpec, DeliverabilityRatioResult>("deliverabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DeliverabilityRatioSpec, DeliverabilityRatioResult>("deliverabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-deliverabilityfigures", () =>
      trap<DeliverabilityRatioSpec, DeliverabilityRatioResult>("deliverabilityRatio", { name: "other", op: "configure", deliverabilityfigures: [] })));
    lines.push(`clean ${describe(deliverabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(deliverabilityRatio({ name: "main", op: "configure", deliverabilityfigures: [820, 1000, 460] })));
    const g = gate({ question: "finish deliverability-ratio?" });
    const status = deliverabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
