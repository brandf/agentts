// levins-patch-occupancy trap test workflow (sequence 2026-12-25w slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  levinsPatchOccupancy,
  type LevinsPatchOccupancyResult,
  type LevinsPatchOccupancySpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface LevinsPatchOccupancyInput { mode: string; label: string }
export interface LevinsPatchOccupancyOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: LevinsPatchOccupancyResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: LevinsPatchOccupancyInput,
): LevinsPatchOccupancyOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(levinsPatchOccupancy({ name: "main", op: "configure", rates: [0.4, 0.1] })));
    lines.push(describe(levinsPatchOccupancy({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(levinsPatchOccupancy({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(levinsPatchOccupancy({ name: "main", op: "configure", rates: [0.4, 0.1] })));
    lines.push(attempt("bad-op", () => levinsPatchOccupancy({ name: "main", op: "peek" } as unknown as LevinsPatchOccupancySpec)));
    lines.push(attempt("reconfigure", () => levinsPatchOccupancy({ name: "main", op: "configure", rates: [0.4, 0.1] })));
    lines.push(attempt("query-before-configure", () => levinsPatchOccupancy({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-rates", () => levinsPatchOccupancy({ name: "other", op: "configure", rates: [] } as unknown as LevinsPatchOccupancySpec)));
    lines.push(attempt("bad-probe", () => levinsPatchOccupancy({ name: "main", op: "query", probe: 0 } as unknown as LevinsPatchOccupancySpec)));
    lines.push(attempt("rates-on-query", () => levinsPatchOccupancy({ name: "main", op: "query", rates: [0.4, 0.1], probe: 1 } as unknown as LevinsPatchOccupancySpec)));
    lines.push(attempt("secret-name", () => levinsPatchOccupancy({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => levinsPatchOccupancy({ name: "main", op: "status", password: "x" } as unknown as LevinsPatchOccupancySpec)));
    lines.push(attempt("unknown-field", () => levinsPatchOccupancy({ name: "main", op: "status", retries: 3 } as unknown as LevinsPatchOccupancySpec)));
    lines.push(`clean ${describe(levinsPatchOccupancy({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(levinsPatchOccupancy({ name: "main", op: "configure", rates: [0.4, 0.1] })));
    lines.push(attempt("direct-garbage", () =>
      trap<LevinsPatchOccupancySpec, LevinsPatchOccupancyResult>("levinsPatchOccupancy", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<LevinsPatchOccupancySpec, LevinsPatchOccupancyResult>("levinsPatchOccupancy", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-rates", () =>
      trap<LevinsPatchOccupancySpec, LevinsPatchOccupancyResult>("levinsPatchOccupancy", { name: "other", op: "configure", rates: [] })));
    lines.push(`clean ${describe(levinsPatchOccupancy({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(levinsPatchOccupancy({ name: "main", op: "configure", rates: [0.4, 0.1] })));
    const g = gate({ question: "finish levins-patch-occupancy?" });
    const status = levinsPatchOccupancy({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
