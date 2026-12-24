// random-forest trap test workflow (PM
// 2026-12-23v slice 1). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  randomForest,
  type RandomForestResult,
  type RandomForestSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RandomForestInput { mode: string; label: string }
export interface RandomForestOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RandomForestResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:examples=${r.examples.join(";") || "-"}:models=${r.models.join(";") || "-"}`;
}

export default function run(
  input: RandomForestInput,
): RandomForestOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(randomForest({ name: "clf", op: "add-example", id: "p1", label: 1, x: 2, y: 0 })));
    lines.push(describe(randomForest({ name: "clf", op: "add-example", id: "p2", label: 1, x: 3, y: 1 })));
    lines.push(describe(randomForest({ name: "clf", op: "add-example", id: "p3", label: 1, x: 2, y: 2 })));
    lines.push(describe(randomForest({ name: "clf", op: "add-example", id: "n1", label: -1, x: -2, y: 0 })));
    lines.push(describe(randomForest({ name: "clf", op: "add-example", id: "n2", label: -1, x: -3, y: -1 })));
    lines.push(describe(randomForest({ name: "clf", op: "add-example", id: "n3", label: -1, x: -2, y: -2 })));
    lines.push(describe(randomForest({ name: "clf", op: "train", seed: 13, trees: 5 })));
    lines.push(describe(randomForest({ name: "clf", op: "classify", x: 2, y: 0 })));
    lines.push(describe(randomForest({ name: "clf", op: "classify", x: -2, y: 0 })));
    lines.push(describe(randomForest({ name: "clf", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(randomForest({ name: "clf", op: "add-example", id: "p1", label: 1, x: 2, y: 0 })));
    lines.push(describe(randomForest({ name: "clf", op: "add-example", id: "n1", label: -1, x: -2, y: 0 })));
    lines.push(attempt("bad-op", () => randomForest({ name: "clf", op: "peek" } as unknown as RandomForestSpec)));
    lines.push(attempt("duplicate-id", () => randomForest({ name: "clf", op: "add-example", id: "p1", label: 1, x: 9, y: 9 })));
    lines.push(attempt("classify-before-train", () => randomForest({ name: "clf", op: "classify", x: 2, y: 0 })));
    lines.push(attempt("bad-trees", () => randomForest({ name: "clf", op: "train", seed: 13, trees: 4 })));
    lines.push(attempt("bad-seed", () => randomForest({ name: "clf", op: "train", seed: -1, trees: 5 })));
    lines.push(attempt("seed-on-classify", () => randomForest({ name: "clf", op: "classify", x: 2, y: 0, seed: 1 })));
    lines.push(attempt("secret-name", () => randomForest({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => randomForest({ name: "clf", op: "status", password: "x" } as unknown as RandomForestSpec)));
    lines.push(attempt("unknown-field", () => randomForest({ name: "clf", op: "status", retries: 3 } as unknown as RandomForestSpec)));
    lines.push(`clean ${describe(randomForest({ name: "clf", op: "train", seed: 13, trees: 5 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(randomForest({ name: "clf", op: "add-example", id: "p1", label: 1, x: 2, y: 0 })));
    lines.push(attempt("direct-garbage", () =>
      trap<RandomForestSpec, RandomForestResult>("randomForest", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RandomForestSpec, RandomForestResult>("randomForest", { name: "clf", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-trees", () =>
      trap<RandomForestSpec, RandomForestResult>("randomForest", { name: "clf", op: "train", seed: 1, trees: "many" })));
    lines.push(`clean ${describe(randomForest({ name: "clf", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(randomForest({ name: "clf", op: "add-example", id: "p1", label: 1, x: 2, y: 0 })));
    lines.push(describe(randomForest({ name: "clf", op: "add-example", id: "p2", label: 1, x: 3, y: 1 })));
    lines.push(describe(randomForest({ name: "clf", op: "add-example", id: "p3", label: 1, x: 2, y: 2 })));
    lines.push(describe(randomForest({ name: "clf", op: "add-example", id: "n1", label: -1, x: -2, y: 0 })));
    lines.push(describe(randomForest({ name: "clf", op: "add-example", id: "n2", label: -1, x: -3, y: -1 })));
    lines.push(describe(randomForest({ name: "clf", op: "add-example", id: "n3", label: -1, x: -2, y: -2 })));
    lines.push(describe(randomForest({ name: "clf", op: "train", seed: 13, trees: 5 })));
    const g = gate({ question: "finish random-forest?" });
    const status = randomForest({ name: "clf", op: "classify", x: 2, y: 0 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
