// prospect-ratio trap test workflow (sequence 2026-12-29c slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  prospectRatio,
  type ProspectRatioResult,
  type ProspectRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ProspectRatioInput { mode: string; label: string }
export interface ProspectRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ProspectRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ProspectRatioInput,
): ProspectRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(prospectRatio({ name: "main", op: "configure", prospectfigures: [0.14, 0.07] })));
    lines.push(describe(prospectRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(prospectRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(prospectRatio({ name: "main", op: "configure", prospectfigures: [0.14, 0.07] })));
    lines.push(attempt("bad-op", () => prospectRatio({ name: "main", op: "peek" } as unknown as ProspectRatioSpec)));
    lines.push(attempt("reconfigure", () => prospectRatio({ name: "main", op: "configure", prospectfigures: [0.14, 0.07] })));
    lines.push(attempt("query-before-configure", () => prospectRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-prospectfigures", () => prospectRatio({ name: "other", op: "configure", prospectfigures: [] } as unknown as ProspectRatioSpec)));
    lines.push(attempt("bad-probe", () => prospectRatio({ name: "main", op: "query", probe: 0 } as unknown as ProspectRatioSpec)));
    lines.push(attempt("prospectfigures-on-query", () => prospectRatio({ name: "main", op: "query", prospectfigures: [0.14, 0.07], probe: 1 } as unknown as ProspectRatioSpec)));
    lines.push(attempt("secret-name", () => prospectRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => prospectRatio({ name: "main", op: "status", password: "x" } as unknown as ProspectRatioSpec)));
    lines.push(attempt("unknown-field", () => prospectRatio({ name: "main", op: "status", retries: 3 } as unknown as ProspectRatioSpec)));
    lines.push(`clean ${describe(prospectRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(prospectRatio({ name: "main", op: "configure", prospectfigures: [0.14, 0.07] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ProspectRatioSpec, ProspectRatioResult>("prospectRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ProspectRatioSpec, ProspectRatioResult>("prospectRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-prospectfigures", () =>
      trap<ProspectRatioSpec, ProspectRatioResult>("prospectRatio", { name: "other", op: "configure", prospectfigures: [] })));
    lines.push(`clean ${describe(prospectRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(prospectRatio({ name: "main", op: "configure", prospectfigures: [0.14, 0.07] })));
    const g = gate({ question: "finish prospect-ratio?" });
    const status = prospectRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
