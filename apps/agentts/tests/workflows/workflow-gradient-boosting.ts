// gradient-boosting trap test workflow (PM
// 2026-12-24k slice 2). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  gradientBoosting,
  type GradientBoostingResult,
  type GradientBoostingSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface GradientBoostingInput { mode: string; label: string }
export interface GradientBoostingOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: GradientBoostingResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: GradientBoostingInput,
): GradientBoostingOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(gradientBoosting({ name: "main", op: "configure", samples: [[0], [1], [2], [3]], targets: [0, 1, 1, 2], rounds: 3, learningRate: 0.5 })));
    lines.push(describe(gradientBoosting({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(gradientBoosting({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(gradientBoosting({ name: "main", op: "configure", samples: [[0], [1], [2], [3]], targets: [0, 1, 1, 2], rounds: 3, learningRate: 0.5 })));
    lines.push(attempt("bad-op", () => gradientBoosting({ name: "main", op: "peek" } as unknown as GradientBoostingSpec)));
    lines.push(attempt("reconfigure", () => gradientBoosting({ name: "main", op: "configure", samples: [[0], [1], [2], [3]], targets: [0, 1, 1, 2], rounds: 3, learningRate: 0.5 })));
    lines.push(attempt("query-before-configure", () => gradientBoosting({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-samples", () => gradientBoosting({ name: "other", op: "configure", samples: [[0], [1, 2]], targets: [0, 1], rounds: 3, learningRate: 0.5 } as unknown as GradientBoostingSpec)));
    lines.push(attempt("bad-targets", () => gradientBoosting({ name: "other", op: "configure", samples: [[0], [1]], targets: [0], rounds: 3, learningRate: 0.5 } as unknown as GradientBoostingSpec)));
    lines.push(attempt("bad-rounds", () => gradientBoosting({ name: "other", op: "configure", samples: [[0], [1]], targets: [0, 1], rounds: 0, learningRate: 0.5 } as unknown as GradientBoostingSpec)));
    lines.push(attempt("bad-learning-rate", () => gradientBoosting({ name: "other", op: "configure", samples: [[0], [1]], targets: [0, 1], rounds: 3, learningRate: 0 } as unknown as GradientBoostingSpec)));
    lines.push(attempt("bad-probe", () => gradientBoosting({ name: "main", op: "query", probe: 0 } as unknown as GradientBoostingSpec)));
    lines.push(attempt("samples-on-query", () => gradientBoosting({ name: "main", op: "query", samples: [[0], [1]], probe: 1 } as unknown as GradientBoostingSpec)));
    lines.push(attempt("secret-name", () => gradientBoosting({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => gradientBoosting({ name: "main", op: "status", password: "x" } as unknown as GradientBoostingSpec)));
    lines.push(attempt("unknown-field", () => gradientBoosting({ name: "main", op: "status", retries: 3 } as unknown as GradientBoostingSpec)));
    lines.push(`clean ${describe(gradientBoosting({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(gradientBoosting({ name: "main", op: "configure", samples: [[0], [1], [2], [3]], targets: [0, 1, 1, 2], rounds: 3, learningRate: 0.5 })));
    lines.push(attempt("direct-garbage", () =>
      trap<GradientBoostingSpec, GradientBoostingResult>("gradientBoosting", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<GradientBoostingSpec, GradientBoostingResult>("gradientBoosting", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-rounds", () =>
      trap<GradientBoostingSpec, GradientBoostingResult>("gradientBoosting", { name: "other", op: "configure", samples: [[0], [1]], targets: [0, 1], rounds: 0, learningRate: 0.5 })));
    lines.push(`clean ${describe(gradientBoosting({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(gradientBoosting({ name: "main", op: "configure", samples: [[0], [1], [2], [3]], targets: [0, 1, 1, 2], rounds: 3, learningRate: 0.5 })));
    const g = gate({ question: "finish gradient-boosting?" });
    const status = gradientBoosting({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
