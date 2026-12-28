// toastability-ratio trap test workflow (sequence 2026-12-25dc slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  toastabilityRatio,
  type ToastabilityRatioResult,
  type ToastabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ToastabilityRatioInput { mode: string; label: string }
export interface ToastabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ToastabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ToastabilityRatioInput,
): ToastabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(toastabilityRatio({ name: "main", op: "configure", toastabilityfigures: [910, 1000, 560] })));
    lines.push(describe(toastabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(toastabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(toastabilityRatio({ name: "main", op: "configure", toastabilityfigures: [910, 1000, 560] })));
    lines.push(attempt("bad-op", () => toastabilityRatio({ name: "main", op: "peek" } as unknown as ToastabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => toastabilityRatio({ name: "main", op: "configure", toastabilityfigures: [910, 1000, 560] })));
    lines.push(attempt("query-before-configure", () => toastabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-toastabilityfigures", () => toastabilityRatio({ name: "other", op: "configure", toastabilityfigures: [] } as unknown as ToastabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => toastabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ToastabilityRatioSpec)));
    lines.push(attempt("toastabilityfigures-on-query", () => toastabilityRatio({ name: "main", op: "query", toastabilityfigures: [910, 1000, 560], probe: 1 } as unknown as ToastabilityRatioSpec)));
    lines.push(attempt("secret-name", () => toastabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => toastabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ToastabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => toastabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ToastabilityRatioSpec)));
    lines.push(`clean ${describe(toastabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(toastabilityRatio({ name: "main", op: "configure", toastabilityfigures: [910, 1000, 560] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ToastabilityRatioSpec, ToastabilityRatioResult>("toastabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ToastabilityRatioSpec, ToastabilityRatioResult>("toastabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-toastabilityfigures", () =>
      trap<ToastabilityRatioSpec, ToastabilityRatioResult>("toastabilityRatio", { name: "other", op: "configure", toastabilityfigures: [] })));
    lines.push(`clean ${describe(toastabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(toastabilityRatio({ name: "main", op: "configure", toastabilityfigures: [910, 1000, 560] })));
    const g = gate({ question: "finish toastability-ratio?" });
    const status = toastabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
