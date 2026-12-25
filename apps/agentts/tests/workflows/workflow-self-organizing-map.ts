// self-organizing-map trap test workflow (PM
// 2026-12-24r slice 3). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  selfOrganizingMap,
  type SelfOrganizingMapResult,
  type SelfOrganizingMapSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SelfOrganizingMapInput { mode: string; label: string }
export interface SelfOrganizingMapOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SelfOrganizingMapResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SelfOrganizingMapInput,
): SelfOrganizingMapOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(selfOrganizingMap({ name: "main", op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], gridWidth: 2, gridHeight: 2, iterations: 200, seed: 42 })));
    lines.push(describe(selfOrganizingMap({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(selfOrganizingMap({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(selfOrganizingMap({ name: "main", op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], gridWidth: 2, gridHeight: 2, iterations: 200, seed: 42 })));
    lines.push(attempt("bad-op", () => selfOrganizingMap({ name: "main", op: "peek" } as unknown as SelfOrganizingMapSpec)));
    lines.push(attempt("reconfigure", () => selfOrganizingMap({ name: "main", op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], gridWidth: 2, gridHeight: 2, iterations: 200, seed: 42 })));
    lines.push(attempt("query-before-configure", () => selfOrganizingMap({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-points", () => selfOrganizingMap({ name: "other", op: "configure", points: [[0, 0], [1]], gridWidth: 2, gridHeight: 2, iterations: 200, seed: 42 } as unknown as SelfOrganizingMapSpec)));
    lines.push(attempt("bad-gridWidth", () => selfOrganizingMap({ name: "other", op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], gridWidth: 0, gridHeight: 2, iterations: 200, seed: 42 } as unknown as SelfOrganizingMapSpec)));
    lines.push(attempt("bad-gridHeight", () => selfOrganizingMap({ name: "other", op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], gridWidth: 2, gridHeight: 0, iterations: 200, seed: 42 } as unknown as SelfOrganizingMapSpec)));
    lines.push(attempt("bad-iterations", () => selfOrganizingMap({ name: "other", op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], gridWidth: 2, gridHeight: 2, iterations: 0, seed: 42 } as unknown as SelfOrganizingMapSpec)));
    lines.push(attempt("bad-seed", () => selfOrganizingMap({ name: "other", op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], gridWidth: 2, gridHeight: 2, iterations: 200, seed: -1 } as unknown as SelfOrganizingMapSpec)));
    lines.push(attempt("bad-probe", () => selfOrganizingMap({ name: "main", op: "query", probe: 0 } as unknown as SelfOrganizingMapSpec)));
    lines.push(attempt("points-on-query", () => selfOrganizingMap({ name: "main", op: "query", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], probe: 1 } as unknown as SelfOrganizingMapSpec)));
    lines.push(attempt("secret-name", () => selfOrganizingMap({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => selfOrganizingMap({ name: "main", op: "status", password: "x" } as unknown as SelfOrganizingMapSpec)));
    lines.push(attempt("unknown-field", () => selfOrganizingMap({ name: "main", op: "status", retries: 3 } as unknown as SelfOrganizingMapSpec)));
    lines.push(`clean ${describe(selfOrganizingMap({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(selfOrganizingMap({ name: "main", op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], gridWidth: 2, gridHeight: 2, iterations: 200, seed: 42 })));
    lines.push(attempt("direct-garbage", () =>
      trap<SelfOrganizingMapSpec, SelfOrganizingMapResult>("selfOrganizingMap", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SelfOrganizingMapSpec, SelfOrganizingMapResult>("selfOrganizingMap", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-seed", () =>
      trap<SelfOrganizingMapSpec, SelfOrganizingMapResult>("selfOrganizingMap", { name: "other", op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], gridWidth: 2, gridHeight: 2, iterations: 200, seed: -1 })));
    lines.push(`clean ${describe(selfOrganizingMap({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(selfOrganizingMap({ name: "main", op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], gridWidth: 2, gridHeight: 2, iterations: 200, seed: 42 })));
    const g = gate({ question: "finish self-organizing-map?" });
    const status = selfOrganizingMap({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
