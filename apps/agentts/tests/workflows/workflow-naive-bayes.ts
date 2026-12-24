// naive-bayes trap test workflow (PM
// 2026-12-23p slice 6). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  naiveBayes,
  type NaiveBayesResult,
  type NaiveBayesSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface NaiveBayesInput { mode: string; label: string }
export interface NaiveBayesOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: NaiveBayesResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:examples=${r.examples.join(";") || "-"}:scores=${r.scores.join(";") || "-"}`;
}

export default function run(
  input: NaiveBayesInput,
): NaiveBayesOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(naiveBayes({ name: "intent", op: "train", label: "spam", features: ["offer", "free"] })));
    lines.push(describe(naiveBayes({ name: "intent", op: "train", label: "spam", features: ["free", "prize"] })));
    lines.push(describe(naiveBayes({ name: "intent", op: "train", label: "ham", features: ["meeting", "report"] })));
    lines.push(describe(naiveBayes({ name: "intent", op: "train", label: "ham", features: ["report", "agenda"] })));
    lines.push(describe(naiveBayes({ name: "intent", op: "classify", features: ["free", "offer"] })));
    lines.push(describe(naiveBayes({ name: "intent", op: "status", label: "spam" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(naiveBayes({ name: "intent", op: "train", label: "spam", features: ["free", "offer"] })));
    lines.push(attempt("bad-op", () => naiveBayes({ name: "intent", op: "peek" } as unknown as NaiveBayesSpec)));
    lines.push(attempt("duplicate-example", () => naiveBayes({ name: "intent", op: "train", label: "spam", features: ["offer", "free"] })));
    lines.push(attempt("classify-untrained", () => naiveBayes({ name: "untrained", op: "classify", features: ["free"] })));
    lines.push(attempt("unknown-label", () => naiveBayes({ name: "intent", op: "status", label: "ghost" })));
    lines.push(attempt("empty-features", () => naiveBayes({ name: "intent", op: "classify", features: [] })));
    lines.push(attempt("label-on-classify", () => naiveBayes({ name: "intent", op: "classify", label: "spam", features: ["free"] })));
    lines.push(attempt("secret-name", () => naiveBayes({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => naiveBayes({ name: "intent", op: "status", password: "x" } as unknown as NaiveBayesSpec)));
    lines.push(attempt("unknown-field", () => naiveBayes({ name: "intent", op: "status", retries: 3 } as unknown as NaiveBayesSpec)));
    lines.push(`clean ${describe(naiveBayes({ name: "intent", op: "classify", features: ["free"] }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(naiveBayes({ name: "intent", op: "train", label: "spam", features: ["free"] })));
    lines.push(attempt("direct-garbage", () =>
      trap<NaiveBayesSpec, NaiveBayesResult>("naiveBayes", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<NaiveBayesSpec, NaiveBayesResult>("naiveBayes", { name: "intent", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-features-garbage", () =>
      trap<NaiveBayesSpec, NaiveBayesResult>("naiveBayes", { name: "intent", op: "classify", features: "free" })));
    lines.push(`clean ${describe(naiveBayes({ name: "intent", op: "status", label: "spam" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(naiveBayes({ name: "intent", op: "train", label: "spam", features: ["free", "offer"] })));
    const g = gate({ question: "finish naive-bayes?" });
    lines.push(describe(naiveBayes({ name: "intent", op: "train", label: "ham", features: ["meeting", "report"] })));
    const status = naiveBayes({ name: "intent", op: "classify", features: ["free", "offer"] });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
