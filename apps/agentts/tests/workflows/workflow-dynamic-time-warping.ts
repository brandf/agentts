// dynamic-time-warping trap test workflow (PM
// 2026-12-23u slice 4). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  dynamicTimeWarping,
  type DynamicTimeWarpingResult,
  type DynamicTimeWarpingSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DynamicTimeWarpingInput { mode: string; label: string }
export interface DynamicTimeWarpingOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DynamicTimeWarpingResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:distances=${r.distances.join(";") || "-"}`;
}

export default function run(
  input: DynamicTimeWarpingInput,
): DynamicTimeWarpingOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(dynamicTimeWarping({ name: "series", op: "configure", a: [0, 1, 2], b: [0, 2, 2] })));
    lines.push(describe(dynamicTimeWarping({ name: "series", op: "distance" })));
    lines.push(describe(dynamicTimeWarping({ name: "series", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(dynamicTimeWarping({ name: "series", op: "configure", a: [0, 1, 2], b: [0, 2, 2] })));
    lines.push(attempt("bad-op", () => dynamicTimeWarping({ name: "series", op: "peek" } as unknown as DynamicTimeWarpingSpec)));
    lines.push(attempt("reconfigure", () => dynamicTimeWarping({ name: "series", op: "configure", a: [1], b: [1] })));
    lines.push(attempt("distance-before-configure", () => dynamicTimeWarping({ name: "fresh", op: "distance" })));
    lines.push(attempt("empty-series", () => dynamicTimeWarping({ name: "other", op: "configure", a: [], b: [1] })));
    lines.push(attempt("bad-series", () => dynamicTimeWarping({ name: "other", op: "configure", a: "x", b: [1] } as unknown as DynamicTimeWarpingSpec)));
    lines.push(attempt("a-on-distance", () => dynamicTimeWarping({ name: "series", op: "distance", a: [1] })));
    lines.push(attempt("secret-name", () => dynamicTimeWarping({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => dynamicTimeWarping({ name: "series", op: "status", password: "x" } as unknown as DynamicTimeWarpingSpec)));
    lines.push(attempt("unknown-field", () => dynamicTimeWarping({ name: "series", op: "status", retries: 3 } as unknown as DynamicTimeWarpingSpec)));
    lines.push(`clean ${describe(dynamicTimeWarping({ name: "series", op: "distance" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(dynamicTimeWarping({ name: "series", op: "configure", a: [0, 1, 2], b: [0, 2, 2] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DynamicTimeWarpingSpec, DynamicTimeWarpingResult>("dynamicTimeWarping", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DynamicTimeWarpingSpec, DynamicTimeWarpingResult>("dynamicTimeWarping", { name: "series", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-empty-series", () =>
      trap<DynamicTimeWarpingSpec, DynamicTimeWarpingResult>("dynamicTimeWarping", { name: "other", op: "configure", a: [], b: [1] })));
    lines.push(`clean ${describe(dynamicTimeWarping({ name: "series", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(dynamicTimeWarping({ name: "series", op: "configure", a: [0, 1, 2], b: [0, 2, 2] })));
    const g = gate({ question: "finish dynamic-time-warping?" });
    const status = dynamicTimeWarping({ name: "series", op: "distance" });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
