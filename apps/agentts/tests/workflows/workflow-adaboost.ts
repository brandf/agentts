// adaboost trap test workflow (PM
// 2026-12-23v slice 3). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  adaboost,
  type AdaboostResult,
  type AdaboostSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface AdaboostInput { mode: string; label: string }
export interface AdaboostOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: AdaboostResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:examples=${r.examples.join(";") || "-"}:models=${r.models.join(";") || "-"}`;
}

export default function run(
  input: AdaboostInput,
): AdaboostOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(adaboost({ name: "clf", op: "add-example", id: "p1", label: 1, x: 0, y: 0 })));
    lines.push(describe(adaboost({ name: "clf", op: "add-example", id: "p2", label: 1, x: 1, y: 2 })));
    lines.push(describe(adaboost({ name: "clf", op: "add-example", id: "p3", label: 1, x: 2, y: 1 })));
    lines.push(describe(adaboost({ name: "clf", op: "add-example", id: "n1", label: -1, x: 0, y: 2 })));
    lines.push(describe(adaboost({ name: "clf", op: "add-example", id: "n2", label: -1, x: 2, y: 0 })));
    lines.push(describe(adaboost({ name: "clf", op: "add-example", id: "n3", label: -1, x: 3, y: 3 })));
    lines.push(describe(adaboost({ name: "clf", op: "train", rounds: 3 })));
    lines.push(describe(adaboost({ name: "clf", op: "classify", x: 0, y: 0 })));
    lines.push(describe(adaboost({ name: "clf", op: "classify", x: 3, y: 3 })));
    lines.push(describe(adaboost({ name: "clf", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(adaboost({ name: "clf", op: "add-example", id: "p1", label: 1, x: 0, y: 0 })));
    lines.push(describe(adaboost({ name: "clf", op: "add-example", id: "p2", label: 1, x: 2, y: 2 })));
    lines.push(describe(adaboost({ name: "clf", op: "add-example", id: "n1", label: -1, x: 0, y: 2 })));
    lines.push(describe(adaboost({ name: "clf", op: "add-example", id: "n2", label: -1, x: 2, y: 0 })));
    lines.push(describe(adaboost({ name: "sep", op: "add-example", id: "p1", label: 1, x: 2, y: 0 })));
    lines.push(describe(adaboost({ name: "sep", op: "add-example", id: "n1", label: -1, x: -2, y: 0 })));
    lines.push(attempt("bad-op", () => adaboost({ name: "clf", op: "peek" } as unknown as AdaboostSpec)));
    lines.push(attempt("duplicate-id", () => adaboost({ name: "clf", op: "add-example", id: "p1", label: 1, x: 9, y: 9 })));
    lines.push(attempt("classify-before-train", () => adaboost({ name: "clf", op: "classify", x: 0, y: 0 })));
    lines.push(attempt("perfect-stump", () => adaboost({ name: "sep", op: "train", rounds: 1 })));
    lines.push(attempt("random-stump", () => adaboost({ name: "clf", op: "train", rounds: 1 })));
    lines.push(attempt("bad-rounds", () => adaboost({ name: "clf", op: "train", rounds: 0 })));
    lines.push(attempt("rounds-on-classify", () => adaboost({ name: "clf", op: "classify", x: 0, y: 0, rounds: 3 })));
    lines.push(attempt("secret-name", () => adaboost({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => adaboost({ name: "clf", op: "status", password: "x" } as unknown as AdaboostSpec)));
    lines.push(attempt("unknown-field", () => adaboost({ name: "clf", op: "status", retries: 3 } as unknown as AdaboostSpec)));
    lines.push(`clean ${describe(adaboost({ name: "clf", op: "status" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(adaboost({ name: "clf", op: "add-example", id: "p1", label: 1, x: 0, y: 0 })));
    lines.push(attempt("direct-garbage", () =>
      trap<AdaboostSpec, AdaboostResult>("adaboost", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<AdaboostSpec, AdaboostResult>("adaboost", { name: "clf", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-rounds", () =>
      trap<AdaboostSpec, AdaboostResult>("adaboost", { name: "clf", op: "train", rounds: "many" })));
    lines.push(`clean ${describe(adaboost({ name: "clf", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(adaboost({ name: "clf", op: "add-example", id: "p1", label: 1, x: 0, y: 0 })));
    lines.push(describe(adaboost({ name: "clf", op: "add-example", id: "p2", label: 1, x: 1, y: 2 })));
    lines.push(describe(adaboost({ name: "clf", op: "add-example", id: "p3", label: 1, x: 2, y: 1 })));
    lines.push(describe(adaboost({ name: "clf", op: "add-example", id: "n1", label: -1, x: 0, y: 2 })));
    lines.push(describe(adaboost({ name: "clf", op: "add-example", id: "n2", label: -1, x: 2, y: 0 })));
    lines.push(describe(adaboost({ name: "clf", op: "add-example", id: "n3", label: -1, x: 3, y: 3 })));
    lines.push(describe(adaboost({ name: "clf", op: "train", rounds: 3 })));
    const g = gate({ question: "finish adaboost?" });
    const status = adaboost({ name: "clf", op: "classify", x: 0, y: 0 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
