// close-ratio trap test workflow (sequence 2026-12-25au slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  closeRatio,
  type CloseRatioResult,
  type CloseRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CloseRatioInput { mode: string; label: string }
export interface CloseRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CloseRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CloseRatioInput,
): CloseRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(closeRatio({ name: "main", op: "configure", closefigures: [280, 1000, 210] })));
    lines.push(describe(closeRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(closeRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(closeRatio({ name: "main", op: "configure", closefigures: [280, 1000, 210] })));
    lines.push(attempt("bad-op", () => closeRatio({ name: "main", op: "peek" } as unknown as CloseRatioSpec)));
    lines.push(attempt("reconfigure", () => closeRatio({ name: "main", op: "configure", closefigures: [280, 1000, 210] })));
    lines.push(attempt("query-before-configure", () => closeRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-closefigures", () => closeRatio({ name: "other", op: "configure", closefigures: [] } as unknown as CloseRatioSpec)));
    lines.push(attempt("bad-probe", () => closeRatio({ name: "main", op: "query", probe: 0 } as unknown as CloseRatioSpec)));
    lines.push(attempt("closefigures-on-query", () => closeRatio({ name: "main", op: "query", closefigures: [280, 1000, 210], probe: 1 } as unknown as CloseRatioSpec)));
    lines.push(attempt("secret-name", () => closeRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => closeRatio({ name: "main", op: "status", password: "x" } as unknown as CloseRatioSpec)));
    lines.push(attempt("unknown-field", () => closeRatio({ name: "main", op: "status", retries: 3 } as unknown as CloseRatioSpec)));
    lines.push(`clean ${describe(closeRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(closeRatio({ name: "main", op: "configure", closefigures: [280, 1000, 210] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CloseRatioSpec, CloseRatioResult>("closeRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CloseRatioSpec, CloseRatioResult>("closeRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-closefigures", () =>
      trap<CloseRatioSpec, CloseRatioResult>("closeRatio", { name: "other", op: "configure", closefigures: [] })));
    lines.push(`clean ${describe(closeRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(closeRatio({ name: "main", op: "configure", closefigures: [280, 1000, 210] })));
    const g = gate({ question: "finish close-ratio?" });
    const status = closeRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
