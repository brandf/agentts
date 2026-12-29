// graham-number trap test workflow (sequence 2026-12-29 slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  grahamNumber,
  type GrahamNumberResult,
  type GrahamNumberSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface GrahamNumberInput { mode: string; label: string }
export interface GrahamNumberOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: GrahamNumberResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: GrahamNumberInput,
): GrahamNumberOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(grahamNumber({ name: "main", op: "configure", grahamfigures: [4, 20] })));
    lines.push(describe(grahamNumber({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(grahamNumber({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(grahamNumber({ name: "main", op: "configure", grahamfigures: [4, 20] })));
    lines.push(attempt("bad-op", () => grahamNumber({ name: "main", op: "peek" } as unknown as GrahamNumberSpec)));
    lines.push(attempt("reconfigure", () => grahamNumber({ name: "main", op: "configure", grahamfigures: [4, 20] })));
    lines.push(attempt("query-before-configure", () => grahamNumber({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-grahamfigures", () => grahamNumber({ name: "other", op: "configure", grahamfigures: [] } as unknown as GrahamNumberSpec)));
    lines.push(attempt("bad-probe", () => grahamNumber({ name: "main", op: "query", probe: 0 } as unknown as GrahamNumberSpec)));
    lines.push(attempt("grahamfigures-on-query", () => grahamNumber({ name: "main", op: "query", grahamfigures: [4, 20], probe: 1 } as unknown as GrahamNumberSpec)));
    lines.push(attempt("secret-name", () => grahamNumber({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => grahamNumber({ name: "main", op: "status", password: "x" } as unknown as GrahamNumberSpec)));
    lines.push(attempt("unknown-field", () => grahamNumber({ name: "main", op: "status", retries: 3 } as unknown as GrahamNumberSpec)));
    lines.push(`clean ${describe(grahamNumber({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(grahamNumber({ name: "main", op: "configure", grahamfigures: [4, 20] })));
    lines.push(attempt("direct-garbage", () =>
      trap<GrahamNumberSpec, GrahamNumberResult>("grahamNumber", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<GrahamNumberSpec, GrahamNumberResult>("grahamNumber", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-grahamfigures", () =>
      trap<GrahamNumberSpec, GrahamNumberResult>("grahamNumber", { name: "other", op: "configure", grahamfigures: [] })));
    lines.push(`clean ${describe(grahamNumber({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(grahamNumber({ name: "main", op: "configure", grahamfigures: [4, 20] })));
    const g = gate({ question: "finish graham-number?" });
    const status = grahamNumber({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
