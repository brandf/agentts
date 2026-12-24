// articulation-points trap test workflow (PM
// 2026-12-23w slice 6). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  articulationPoints,
  type ArticulationPointsResult,
  type ArticulationPointsSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ArticulationPointsInput { mode: string; label: string }
export interface ArticulationPointsOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ArticulationPointsResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:edges=${r.edges.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ArticulationPointsInput,
): ArticulationPointsOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(articulationPoints({ name: "main", op: "add-edge", from: "a", to: "b" })));
    lines.push(describe(articulationPoints({ name: "main", op: "add-edge", from: "b", to: "c" })));
    lines.push(describe(articulationPoints({ name: "main", op: "add-edge", from: "c", to: "d" })));
    lines.push(describe(articulationPoints({ name: "main", op: "add-edge", from: "c", to: "e" })));
    lines.push(describe(articulationPoints({ name: "main", op: "compute" })));
    lines.push(describe(articulationPoints({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(articulationPoints({ name: "main", op: "add-edge", from: "a", to: "b" })));
    lines.push(describe(articulationPoints({ name: "main", op: "add-edge", from: "b", to: "c" })));
    lines.push(describe(articulationPoints({ name: "main", op: "add-edge", from: "c", to: "d" })));
    lines.push(describe(articulationPoints({ name: "main", op: "add-edge", from: "c", to: "e" })));
    lines.push(attempt("bad-op", () => articulationPoints({ name: "main", op: "peek" } as unknown as ArticulationPointsSpec)));
    lines.push(attempt("self-edge", () => articulationPoints({ name: "main", op: "add-edge", from: "a", to: "a" })));
    lines.push(attempt("duplicate-edge", () => articulationPoints({ name: "main", op: "add-edge", from: "b", to: "a" })));
    lines.push(attempt("compute-over-empty", () => articulationPoints({ name: "fresh", op: "compute" })));
    lines.push(attempt("bad-from", () => articulationPoints({ name: "main", op: "add-edge", from: "", to: "z" })));
    lines.push(attempt("to-on-compute", () => articulationPoints({ name: "main", op: "compute", to: "z" })));
    lines.push(attempt("secret-name", () => articulationPoints({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => articulationPoints({ name: "main", op: "status", password: "x" } as unknown as ArticulationPointsSpec)));
    lines.push(attempt("unknown-field", () => articulationPoints({ name: "main", op: "status", retries: 3 } as unknown as ArticulationPointsSpec)));

    lines.push(`clean ${describe(articulationPoints({ name: "main", op: "compute" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(articulationPoints({ name: "main", op: "add-edge", from: "a", to: "b" })));
    lines.push(attempt("direct-garbage", () =>
      trap<ArticulationPointsSpec, ArticulationPointsResult>("articulationPoints", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ArticulationPointsSpec, ArticulationPointsResult>("articulationPoints", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-from", () =>
      trap<ArticulationPointsSpec, ArticulationPointsResult>("articulationPoints", { name: "other", op: "add-edge", from: 7, to: "z" })));
    lines.push(`clean ${describe(articulationPoints({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(articulationPoints({ name: "main", op: "add-edge", from: "a", to: "b" })));
    lines.push(describe(articulationPoints({ name: "main", op: "add-edge", from: "b", to: "c" })));
    lines.push(describe(articulationPoints({ name: "main", op: "add-edge", from: "c", to: "d" })));
    lines.push(describe(articulationPoints({ name: "main", op: "add-edge", from: "c", to: "e" })));
    const g = gate({ question: "finish articulation-points?" });
    const status = articulationPoints({ name: "main", op: "compute" });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
