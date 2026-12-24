// hidden-markov trap test workflow (PM
// 2026-12-23v slice 4). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  hiddenMarkov,
  type HiddenMarkovResult,
  type HiddenMarkovSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface HiddenMarkovInput { mode: string; label: string }
export interface HiddenMarkovOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: HiddenMarkovResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:decodes=${r.decodes.join(";") || "-"}`;
}

export default function run(
  input: HiddenMarkovInput,
): HiddenMarkovOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(hiddenMarkov({ name: "weather", op: "configure", states: ["sunny", "rainy"], symbols: ["walk", "shop", "clean"], start: [0.6, 0.4], trans: [0.7, 0.3, 0.4, 0.6], emit: [0.6, 0.3, 0.1, 0.1, 0.4, 0.5] })));
    lines.push(describe(hiddenMarkov({ name: "weather", op: "decode", sequence: ["walk", "shop", "clean"] })));
    lines.push(describe(hiddenMarkov({ name: "weather", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(hiddenMarkov({ name: "weather", op: "configure", states: ["sunny", "rainy"], symbols: ["walk", "shop", "clean"], start: [0.6, 0.4], trans: [0.7, 0.3, 0.4, 0.6], emit: [0.6, 0.3, 0.1, 0.1, 0.4, 0.5] })));
    lines.push(attempt("bad-op", () => hiddenMarkov({ name: "weather", op: "peek" } as unknown as HiddenMarkovSpec)));
    lines.push(attempt("reconfigure", () => hiddenMarkov({ name: "weather", op: "configure", states: ["sunny", "rainy"], symbols: ["walk"], start: [0.5, 0.5], trans: [0.5, 0.5, 0.5, 0.5], emit: [1, 1] })));
    lines.push(attempt("decode-before-configure", () => hiddenMarkov({ name: "fresh", op: "decode", sequence: ["walk"] })));
    lines.push(attempt("unknown-observation", () => hiddenMarkov({ name: "weather", op: "decode", sequence: ["walk", "swim"] })));
    lines.push(attempt("bad-matrix", () => hiddenMarkov({ name: "other", op: "configure", states: ["sunny", "rainy"], symbols: ["walk"], start: [0.5, 0.5], trans: [0.9, 0.9, 0.5, 0.5], emit: [1, 1] })));
    lines.push(attempt("states-on-decode", () => hiddenMarkov({ name: "weather", op: "decode", sequence: ["walk"], states: ["sunny", "rainy"] })));
    lines.push(attempt("secret-name", () => hiddenMarkov({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => hiddenMarkov({ name: "weather", op: "status", password: "x" } as unknown as HiddenMarkovSpec)));
    lines.push(attempt("unknown-field", () => hiddenMarkov({ name: "weather", op: "status", retries: 3 } as unknown as HiddenMarkovSpec)));
    lines.push(`clean ${describe(hiddenMarkov({ name: "weather", op: "decode", sequence: ["walk", "shop", "clean"] }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(hiddenMarkov({ name: "weather", op: "configure", states: ["sunny", "rainy"], symbols: ["walk", "shop", "clean"], start: [0.6, 0.4], trans: [0.7, 0.3, 0.4, 0.6], emit: [0.6, 0.3, 0.1, 0.1, 0.4, 0.5] })));
    lines.push(attempt("direct-garbage", () =>
      trap<HiddenMarkovSpec, HiddenMarkovResult>("hiddenMarkov", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<HiddenMarkovSpec, HiddenMarkovResult>("hiddenMarkov", { name: "weather", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-sequence", () =>
      trap<HiddenMarkovSpec, HiddenMarkovResult>("hiddenMarkov", { name: "weather", op: "decode", sequence: "walk" })));
    lines.push(`clean ${describe(hiddenMarkov({ name: "weather", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(hiddenMarkov({ name: "weather", op: "configure", states: ["sunny", "rainy"], symbols: ["walk", "shop", "clean"], start: [0.6, 0.4], trans: [0.7, 0.3, 0.4, 0.6], emit: [0.6, 0.3, 0.1, 0.1, 0.4, 0.5] })));
    const g = gate({ question: "finish hidden-markov?" });
    const status = hiddenMarkov({ name: "weather", op: "decode", sequence: ["walk", "shop", "clean"] });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
