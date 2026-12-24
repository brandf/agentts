// z-algorithm trap test workflow (PM
// 2026-12-23z slice 5). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  zAlgorithm,
  type ZAlgorithmResult,
  type ZAlgorithmSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ZAlgorithmInput { mode: string; label: string }
export interface ZAlgorithmOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ZAlgorithmResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ZAlgorithmInput,
): ZAlgorithmOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(zAlgorithm({ name: "main", op: "configure", text: "aabaab" })));
    lines.push(describe(zAlgorithm({ name: "main", op: "compute" })));
    lines.push(describe(zAlgorithm({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(zAlgorithm({ name: "main", op: "configure", text: "aabaab" })));
    lines.push(attempt("bad-op", () => zAlgorithm({ name: "main", op: "peek" } as unknown as ZAlgorithmSpec)));
    lines.push(attempt("reconfigure", () => zAlgorithm({ name: "main", op: "configure", text: "abc" })));
    lines.push(attempt("compute-before-configure", () => zAlgorithm({ name: "fresh", op: "compute" })));
    lines.push(attempt("empty-text", () => zAlgorithm({ name: "other", op: "configure", text: "" })));
    lines.push(attempt("bad-text", () => zAlgorithm({ name: "other", op: "configure", text: "a b" })));
    lines.push(attempt("text-on-compute", () => zAlgorithm({ name: "main", op: "compute", text: "abc" })));
    lines.push(attempt("secret-name", () => zAlgorithm({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => zAlgorithm({ name: "main", op: "status", password: "x" } as unknown as ZAlgorithmSpec)));
    lines.push(attempt("unknown-field", () => zAlgorithm({ name: "main", op: "status", retries: 3 } as unknown as ZAlgorithmSpec)));
    lines.push(`clean ${describe(zAlgorithm({ name: "main", op: "compute" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(zAlgorithm({ name: "main", op: "configure", text: "aabaab" })));
    lines.push(attempt("direct-garbage", () =>
      trap<ZAlgorithmSpec, ZAlgorithmResult>("zAlgorithm", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ZAlgorithmSpec, ZAlgorithmResult>("zAlgorithm", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-empty-text", () =>
      trap<ZAlgorithmSpec, ZAlgorithmResult>("zAlgorithm", { name: "other", op: "configure", text: "" })));
    lines.push(`clean ${describe(zAlgorithm({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(zAlgorithm({ name: "main", op: "configure", text: "aabaab" })));
    const g = gate({ question: "finish z-algorithm?" });
    const status = zAlgorithm({ name: "main", op: "compute" });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
