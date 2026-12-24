// viterbi trap test workflow (PM
// 2026-12-23o slice 5). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  viterbi,
  type ViterbiResult,
  type ViterbiSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ViterbiInput { mode: string; label: string }
export interface ViterbiOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ViterbiResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:path=${r.path.join(",") || "-"}`;
}
const MODEL = {
  states: ["rain", "sun"],
  symbols: ["walk", "shop", "clean"],
  startScores: [-1200, -800],
  transitionScores: [[-700, -900], [-1100, -600]],
  emissionScores: [[-1800, -800, -500], [-400, -1200, -1600]],
};

export default function run(
  input: ViterbiInput,
): ViterbiOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(viterbi({ name: "shared", op: "decode", ...MODEL, observations: ["walk", "shop", "clean"] })));
    lines.push(describe(viterbi({ name: "shared", op: "decode", ...MODEL, observations: ["clean", "clean"] })));
    lines.push(describe(viterbi({ name: "shared", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(viterbi({ name: "shared", op: "decode", ...MODEL, observations: ["walk"] })));
    lines.push(attempt("bad-op", () => viterbi({ name: "shared", op: "peek" } as unknown as ViterbiSpec)));
    lines.push(attempt("unknown-observation", () => viterbi({ name: "shared", op: "decode", ...MODEL, observations: ["swim"] })));
    lines.push(attempt("ragged-transition", () => viterbi({ name: "shared", op: "decode", ...MODEL, observations: ["walk"], transitionScores: [[-700], [-1100, -600]] })));
    lines.push(attempt("ragged-emission", () => viterbi({ name: "shared", op: "decode", ...MODEL, observations: ["walk"], emissionScores: [[-1800, -800], [-400, -1200, -1600]] })));
    lines.push(attempt("duplicate-states", () => viterbi({ name: "shared", op: "decode", ...MODEL, observations: ["walk"], states: ["rain", "rain"] })));
    lines.push(attempt("start-length", () => viterbi({ name: "shared", op: "decode", ...MODEL, observations: ["walk"], startScores: [-1200] })));
    lines.push(attempt("fractional-score", () => viterbi({ name: "shared", op: "decode", ...MODEL, observations: ["walk"], startScores: [-1200.5, -800] })));
    lines.push(attempt("states-on-status", () => viterbi({ name: "shared", op: "status", states: ["rain", "sun"] })));
    lines.push(attempt("secret-name", () => viterbi({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => viterbi({ name: "shared", op: "status", password: "x" } as unknown as ViterbiSpec)));
    lines.push(attempt("unknown-field", () => viterbi({ name: "shared", op: "status", retries: 3 } as unknown as ViterbiSpec)));
    lines.push(`clean ${describe(viterbi({ name: "shared", op: "status" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(viterbi({ name: "shared", op: "decode", ...MODEL, observations: ["walk"] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ViterbiSpec, ViterbiResult>("viterbi", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ViterbiSpec, ViterbiResult>("viterbi", { name: "shared", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-observations-garbage", () =>
      trap<ViterbiSpec, ViterbiResult>("viterbi", { name: "shared", op: "decode", ...MODEL, observations: "walk" })));
    lines.push(`clean ${describe(viterbi({ name: "shared", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(viterbi({ name: "shared", op: "decode", ...MODEL, observations: ["walk", "shop", "clean"] })));
    const g = gate({ question: "finish viterbi?" });
    lines.push(describe(viterbi({ name: "shared", op: "decode", ...MODEL, observations: ["clean"] })));
    const status = viterbi({ name: "shared", op: "status" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
