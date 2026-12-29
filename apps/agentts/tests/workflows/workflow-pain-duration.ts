// pain-duration trap test workflow (sequence 2026-12-29g slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  painDuration,
  type PainDurationResult,
  type PainDurationSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PainDurationInput { mode: string; label: string }
export interface PainDurationOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PainDurationResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: PainDurationInput,
): PainDurationOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(painDuration({ name: "main", op: "configure", painfigures: [120, 4] })));
    lines.push(describe(painDuration({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(painDuration({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(painDuration({ name: "main", op: "configure", painfigures: [120, 4] })));
    lines.push(attempt("bad-op", () => painDuration({ name: "main", op: "peek" } as unknown as PainDurationSpec)));
    lines.push(attempt("reconfigure", () => painDuration({ name: "main", op: "configure", painfigures: [120, 4] })));
    lines.push(attempt("query-before-configure", () => painDuration({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-painfigures", () => painDuration({ name: "other", op: "configure", painfigures: [] } as unknown as PainDurationSpec)));
    lines.push(attempt("bad-probe", () => painDuration({ name: "main", op: "query", probe: 0 } as unknown as PainDurationSpec)));
    lines.push(attempt("painfigures-on-query", () => painDuration({ name: "main", op: "query", painfigures: [120, 4], probe: 1 } as unknown as PainDurationSpec)));
    lines.push(attempt("secret-name", () => painDuration({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => painDuration({ name: "main", op: "status", password: "x" } as unknown as PainDurationSpec)));
    lines.push(attempt("unknown-field", () => painDuration({ name: "main", op: "status", retries: 3 } as unknown as PainDurationSpec)));
    lines.push(`clean ${describe(painDuration({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(painDuration({ name: "main", op: "configure", painfigures: [120, 4] })));
    lines.push(attempt("direct-garbage", () =>
      trap<PainDurationSpec, PainDurationResult>("painDuration", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PainDurationSpec, PainDurationResult>("painDuration", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-painfigures", () =>
      trap<PainDurationSpec, PainDurationResult>("painDuration", { name: "other", op: "configure", painfigures: [] })));
    lines.push(`clean ${describe(painDuration({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(painDuration({ name: "main", op: "configure", painfigures: [120, 4] })));
    const g = gate({ question: "finish pain-duration?" });
    const status = painDuration({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
