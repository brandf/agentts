// decision-tree trap test workflow (PM
// 2026-12-23s slice 4). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  decisionTree,
  type DecisionTreeResult,
  type DecisionTreeSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DecisionTreeInput { mode: string; label: string }
export interface DecisionTreeOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DecisionTreeResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:examples=${r.examples.join(";") || "-"}:trees=${r.trees.join(";") || "-"}`;
}

export default function run(
  input: DecisionTreeInput,
): DecisionTreeOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(decisionTree({ name: "router", op: "add-example", features: ["color=red", "size=big"], label: "yes" })));
    lines.push(describe(decisionTree({ name: "router", op: "add-example", features: ["color=red", "size=small"], label: "yes" })));
    lines.push(describe(decisionTree({ name: "router", op: "add-example", features: ["color=blue", "size=big"], label: "no" })));
    lines.push(describe(decisionTree({ name: "router", op: "add-example", features: ["color=blue", "size=small"], label: "no" })));
    lines.push(describe(decisionTree({ name: "router", op: "train" })));
    lines.push(describe(decisionTree({ name: "router", op: "classify", features: ["color=red", "size=big"] })));
    lines.push(describe(decisionTree({ name: "router", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(decisionTree({ name: "router", op: "add-example", features: ["color=red"], label: "yes" })));
    lines.push(describe(decisionTree({ name: "router", op: "add-example", features: ["color=blue"], label: "no" })));
    lines.push(describe(decisionTree({ name: "router", op: "train" })));
    lines.push(describe(decisionTree({ name: "bad", op: "add-example", features: ["color=red"], label: "yes" })));
    lines.push(describe(decisionTree({ name: "bad", op: "add-example", features: ["color=red"], label: "no" })));
    lines.push(attempt("bad-op", () => decisionTree({ name: "router", op: "peek" } as unknown as DecisionTreeSpec)));
    lines.push(attempt("inconsistent-labels", () => decisionTree({ name: "bad", op: "train" })));
    lines.push(attempt("classify-before-train", () => decisionTree({ name: "fresh", op: "classify", features: ["color=red"] })));
    lines.push(attempt("unknown-value", () => decisionTree({ name: "router", op: "classify", features: ["color=green"] })));
    lines.push(attempt("label-on-classify", () => decisionTree({ name: "router", op: "classify", features: ["color=red"], label: "yes" })));
    lines.push(attempt("bad-feature", () => decisionTree({ name: "router", op: "add-example", features: ["red"], label: "yes" })));
    lines.push(attempt("secret-name", () => decisionTree({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => decisionTree({ name: "router", op: "status", password: "x" } as unknown as DecisionTreeSpec)));
    lines.push(attempt("unknown-field", () => decisionTree({ name: "router", op: "status", retries: 3 } as unknown as DecisionTreeSpec)));
    lines.push(`clean ${describe(decisionTree({ name: "router", op: "classify", features: ["color=red"] }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(decisionTree({ name: "router", op: "add-example", features: ["color=red"], label: "yes" })));
    lines.push(attempt("direct-garbage", () =>
      trap<DecisionTreeSpec, DecisionTreeResult>("decisionTree", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DecisionTreeSpec, DecisionTreeResult>("decisionTree", { name: "router", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-features-garbage", () =>
      trap<DecisionTreeSpec, DecisionTreeResult>("decisionTree", { name: "router", op: "add-example", features: "color=red", label: "yes" })));
    lines.push(`clean ${describe(decisionTree({ name: "router", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(decisionTree({ name: "router", op: "add-example", features: ["color=red"], label: "yes" })));
    lines.push(describe(decisionTree({ name: "router", op: "add-example", features: ["color=blue"], label: "no" })));
    const g = gate({ question: "finish decision-tree?" });
    const status = decisionTree({ name: "router", op: "train" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
