// max-subarray trap test workflow (PM
// 2026-12-23x slice 4). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  maxSubarray,
  type MaxSubarrayResult,
  type MaxSubarraySpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface MaxSubarrayInput { mode: string; label: string }
export interface MaxSubarrayOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: MaxSubarrayResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: MaxSubarrayInput,
): MaxSubarrayOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(maxSubarray({ name: "main", op: "configure", series: [-2, 1, -3, 4, -1, 2, 1, -5, 4] })));
    lines.push(describe(maxSubarray({ name: "main", op: "compute" })));
    lines.push(describe(maxSubarray({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(maxSubarray({ name: "main", op: "configure", series: [-2, 1, -3, 4, -1, 2, 1, -5, 4] })));
    lines.push(attempt("bad-op", () => maxSubarray({ name: "main", op: "peek" } as unknown as MaxSubarraySpec)));
    lines.push(attempt("reconfigure", () => maxSubarray({ name: "main", op: "configure", series: [1] })));
    lines.push(attempt("compute-before-configure", () => maxSubarray({ name: "fresh", op: "compute" })));
    lines.push(attempt("empty-series", () => maxSubarray({ name: "other", op: "configure", series: [] })));
    lines.push(attempt("bad-series", () => maxSubarray({ name: "other", op: "configure", series: ["x"] } as unknown as MaxSubarraySpec)));
    lines.push(attempt("series-on-compute", () => maxSubarray({ name: "main", op: "compute", series: [1] })));
    lines.push(attempt("secret-name", () => maxSubarray({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => maxSubarray({ name: "main", op: "status", password: "x" } as unknown as MaxSubarraySpec)));
    lines.push(attempt("unknown-field", () => maxSubarray({ name: "main", op: "status", retries: 3 } as unknown as MaxSubarraySpec)));

    lines.push(`clean ${describe(maxSubarray({ name: "main", op: "compute" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(maxSubarray({ name: "main", op: "configure", series: [-2, 1, 4] })));
    lines.push(attempt("direct-garbage", () =>
      trap<MaxSubarraySpec, MaxSubarrayResult>("maxSubarray", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<MaxSubarraySpec, MaxSubarrayResult>("maxSubarray", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-empty-series", () =>
      trap<MaxSubarraySpec, MaxSubarrayResult>("maxSubarray", { name: "other", op: "configure", series: [] })));
    lines.push(`clean ${describe(maxSubarray({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(maxSubarray({ name: "main", op: "configure", series: [-2, 1, -3, 4, -1, 2, 1, -5, 4] })));
    const g = gate({ question: "finish max-subarray?" });
    const status = maxSubarray({ name: "main", op: "compute" });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
