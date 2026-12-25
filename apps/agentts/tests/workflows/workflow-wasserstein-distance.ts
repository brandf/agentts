// wasserstein-distance trap test workflow (PM 2026-12-25k slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  wassersteinDistance,
  type WassersteinDistanceResult,
  type WassersteinDistanceSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface WassersteinDistanceInput { mode: string; label: string }
export interface WassersteinDistanceOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: WassersteinDistanceResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: WassersteinDistanceInput,
): WassersteinDistanceOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(wassersteinDistance({ name: "main", op: "configure", firstsample: [1, 2, 4, 8], secondsample: [2, 3, 6, 10] })));
    lines.push(describe(wassersteinDistance({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(wassersteinDistance({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(wassersteinDistance({ name: "main", op: "configure", firstsample: [1, 2, 4, 8], secondsample: [2, 3, 6, 10] })));
    lines.push(attempt("bad-op", () => wassersteinDistance({ name: "main", op: "peek" } as unknown as WassersteinDistanceSpec)));
    lines.push(attempt("reconfigure", () => wassersteinDistance({ name: "main", op: "configure", firstsample: [1, 2, 4, 8], secondsample: [2, 3, 6, 10] })));
    lines.push(attempt("query-before-configure", () => wassersteinDistance({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-firstsample", () => wassersteinDistance({ name: "other", op: "configure", firstsample: [1], secondsample: [2, 3, 6, 10] } as unknown as WassersteinDistanceSpec)));
    lines.push(attempt("bad-secondsample", () => wassersteinDistance({ name: "other", op: "configure", firstsample: [1, 2, 4, 8], secondsample: [2] } as unknown as WassersteinDistanceSpec)));
    lines.push(attempt("bad-probe", () => wassersteinDistance({ name: "main", op: "query", probe: 0 } as unknown as WassersteinDistanceSpec)));
    lines.push(attempt("firstsample-on-query", () => wassersteinDistance({ name: "main", op: "query", firstsample: [1, 2, 4, 8], probe: 1 } as unknown as WassersteinDistanceSpec)));
    lines.push(attempt("secret-name", () => wassersteinDistance({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => wassersteinDistance({ name: "main", op: "status", password: "x" } as unknown as WassersteinDistanceSpec)));
    lines.push(attempt("unknown-field", () => wassersteinDistance({ name: "main", op: "status", retries: 3 } as unknown as WassersteinDistanceSpec)));
    lines.push(`clean ${describe(wassersteinDistance({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(wassersteinDistance({ name: "main", op: "configure", firstsample: [1, 2, 4, 8], secondsample: [2, 3, 6, 10] })));
    lines.push(attempt("direct-garbage", () =>
      trap<WassersteinDistanceSpec, WassersteinDistanceResult>("wassersteinDistance", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<WassersteinDistanceSpec, WassersteinDistanceResult>("wassersteinDistance", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-secondsample", () =>
      trap<WassersteinDistanceSpec, WassersteinDistanceResult>("wassersteinDistance", { name: "other", op: "configure", firstsample: [1, 2, 4, 8], secondsample: [2] })));
    lines.push(`clean ${describe(wassersteinDistance({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(wassersteinDistance({ name: "main", op: "configure", firstsample: [1, 2, 4, 8], secondsample: [2, 3, 6, 10] })));
    const g = gate({ question: "finish wasserstein-distance?" });
    const status = wassersteinDistance({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
