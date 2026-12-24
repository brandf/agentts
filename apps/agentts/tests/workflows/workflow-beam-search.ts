// Beam-search trap test workflow (PM
// 2026-12-23m slice 2). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  beamSearch,
  type BeamSearchResult,
  type BeamSearchSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BeamSearchInput { mode: string; label: string }
export interface BeamSearchOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BeamSearchResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}`;
}

export default function run(
  input: BeamSearchInput,
): BeamSearchOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(beamSearch({ name: "beam", op: "expand", state: "a", score: 10 })));
    lines.push(describe(beamSearch({ name: "beam", op: "expand", state: "b", score: 30 })));
    lines.push(describe(beamSearch({ name: "beam", op: "expand", state: "c", score: 20 })));
    lines.push(describe(beamSearch({ name: "beam", op: "expand", state: "d", score: 30 })));
    lines.push(describe(beamSearch({ name: "beam", op: "prune", width: 2 })));
    lines.push(describe(beamSearch({ name: "beam", op: "expand", state: "e", score: 40 })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(beamSearch({ name: "beam", op: "expand", state: "a", score: 10 })));
    lines.push(attempt("bad-op", () => beamSearch({ name: "beam", op: "peek" } as unknown as BeamSearchSpec)));
    lines.push(attempt("bad-state", () => beamSearch({ name: "beam", op: "expand", state: "apiKey", score: 1 })));
    lines.push(attempt("bad-score", () => beamSearch({ name: "beam", op: "expand", state: "b", score: 1.5 })));
    lines.push(attempt("bad-width", () => beamSearch({ name: "beam", op: "prune", width: 0 })));
    lines.push(attempt("score-on-prune", () => beamSearch({ name: "beam", op: "prune", width: 1, score: 1 })));
    lines.push(attempt("width-on-expand", () => beamSearch({ name: "beam", op: "expand", state: "b", score: 1, width: 1 })));
    lines.push(attempt("secret-name", () => beamSearch({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => beamSearch({ name: "beam", op: "status", password: "x" } as unknown as BeamSearchSpec)));
    lines.push(attempt("unknown-field", () => beamSearch({ name: "beam", op: "status", retries: 3 } as unknown as BeamSearchSpec)));
    lines.push(`clean ${describe(beamSearch({ name: "beam", op: "prune", width: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(beamSearch({ name: "beam", op: "expand", state: "a", score: 10 })));
    lines.push(attempt("direct-garbage", () =>
      trap<BeamSearchSpec, BeamSearchResult>("beamSearch", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BeamSearchSpec, BeamSearchResult>("beamSearch", { name: "beam", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-score-garbage", () =>
      trap<BeamSearchSpec, BeamSearchResult>("beamSearch", { name: "beam", op: "expand", state: "b", score: "high" })));
    lines.push(`clean ${describe(beamSearch({ name: "beam", op: "expand", state: "b", score: 20 }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(beamSearch({ name: "beam", op: "expand", state: "a", score: 10 })));
    const g = gate({ question: "finish beam-search?" });
    lines.push(describe(beamSearch({ name: "beam", op: "expand", state: "b", score: 20 })));
    const status = beamSearch({ name: "beam", op: "status" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
