// piotroski-f-score trap test workflow (sequence 2026-12-29 slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  piotroskiFScore,
  type PiotroskiFScoreResult,
  type PiotroskiFScoreSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PiotroskiFScoreInput { mode: string; label: string }
export interface PiotroskiFScoreOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PiotroskiFScoreResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: PiotroskiFScoreInput,
): PiotroskiFScoreOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(piotroskiFScore({ name: "main", op: "configure", piotroskifigures: [1, 1, 0, 1, 1, 1, 0, 1, 1] })));
    lines.push(describe(piotroskiFScore({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(piotroskiFScore({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(piotroskiFScore({ name: "main", op: "configure", piotroskifigures: [1, 1, 0, 1, 1, 1, 0, 1, 1] })));
    lines.push(attempt("bad-op", () => piotroskiFScore({ name: "main", op: "peek" } as unknown as PiotroskiFScoreSpec)));
    lines.push(attempt("reconfigure", () => piotroskiFScore({ name: "main", op: "configure", piotroskifigures: [1, 1, 0, 1, 1, 1, 0, 1, 1] })));
    lines.push(attempt("query-before-configure", () => piotroskiFScore({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-piotroskifigures", () => piotroskiFScore({ name: "other", op: "configure", piotroskifigures: [] } as unknown as PiotroskiFScoreSpec)));
    lines.push(attempt("bad-probe", () => piotroskiFScore({ name: "main", op: "query", probe: 0 } as unknown as PiotroskiFScoreSpec)));
    lines.push(attempt("piotroskifigures-on-query", () => piotroskiFScore({ name: "main", op: "query", piotroskifigures: [1, 1, 0, 1, 1, 1, 0, 1, 1], probe: 1 } as unknown as PiotroskiFScoreSpec)));
    lines.push(attempt("secret-name", () => piotroskiFScore({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => piotroskiFScore({ name: "main", op: "status", password: "x" } as unknown as PiotroskiFScoreSpec)));
    lines.push(attempt("unknown-field", () => piotroskiFScore({ name: "main", op: "status", retries: 3 } as unknown as PiotroskiFScoreSpec)));
    lines.push(`clean ${describe(piotroskiFScore({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(piotroskiFScore({ name: "main", op: "configure", piotroskifigures: [1, 1, 0, 1, 1, 1, 0, 1, 1] })));
    lines.push(attempt("direct-garbage", () =>
      trap<PiotroskiFScoreSpec, PiotroskiFScoreResult>("piotroskiFScore", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PiotroskiFScoreSpec, PiotroskiFScoreResult>("piotroskiFScore", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-piotroskifigures", () =>
      trap<PiotroskiFScoreSpec, PiotroskiFScoreResult>("piotroskiFScore", { name: "other", op: "configure", piotroskifigures: [] })));
    lines.push(`clean ${describe(piotroskiFScore({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(piotroskiFScore({ name: "main", op: "configure", piotroskifigures: [1, 1, 0, 1, 1, 1, 0, 1, 1] })));
    const g = gate({ question: "finish piotroski-f-score?" });
    const status = piotroskiFScore({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
