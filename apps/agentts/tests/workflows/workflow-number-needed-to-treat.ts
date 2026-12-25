// number-needed-to-treat trap test workflow (PM 2026-12-25d slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  numberNeededToTreat,
  type NumberNeededToTreatResult,
  type NumberNeededToTreatSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface NumberNeededToTreatInput { mode: string; label: string }
export interface NumberNeededToTreatOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: NumberNeededToTreatResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: NumberNeededToTreatInput,
): NumberNeededToTreatOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(numberNeededToTreat({ name: "main", op: "configure", controlevents: 40, controltotal: 200, treatmentevents: 25, treatmenttotal: 200 })));
    lines.push(describe(numberNeededToTreat({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(numberNeededToTreat({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(numberNeededToTreat({ name: "main", op: "configure", controlevents: 40, controltotal: 200, treatmentevents: 25, treatmenttotal: 200 })));
    lines.push(attempt("bad-op", () => numberNeededToTreat({ name: "main", op: "peek" } as unknown as NumberNeededToTreatSpec)));
    lines.push(attempt("reconfigure", () => numberNeededToTreat({ name: "main", op: "configure", controlevents: 40, controltotal: 200, treatmentevents: 25, treatmenttotal: 200 })));
    lines.push(attempt("query-before-configure", () => numberNeededToTreat({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-controlevents", () => numberNeededToTreat({ name: "other", op: "configure", controlevents: -1, controltotal: 200, treatmentevents: 25, treatmenttotal: 200 } as unknown as NumberNeededToTreatSpec)));
    lines.push(attempt("bad-controltotal", () => numberNeededToTreat({ name: "other", op: "configure", controlevents: 40, controltotal: 0, treatmentevents: 25, treatmenttotal: 200 } as unknown as NumberNeededToTreatSpec)));
    lines.push(attempt("bad-treatmentevents", () => numberNeededToTreat({ name: "other", op: "configure", controlevents: 40, controltotal: 200, treatmentevents: -1, treatmenttotal: 200 } as unknown as NumberNeededToTreatSpec)));
    lines.push(attempt("bad-treatmenttotal", () => numberNeededToTreat({ name: "other", op: "configure", controlevents: 40, controltotal: 200, treatmentevents: 25, treatmenttotal: 0 } as unknown as NumberNeededToTreatSpec)));
    lines.push(attempt("bad-probe", () => numberNeededToTreat({ name: "main", op: "query", probe: 0 } as unknown as NumberNeededToTreatSpec)));
    lines.push(attempt("controlevents-on-query", () => numberNeededToTreat({ name: "main", op: "query", controlevents: 40, probe: 1 } as unknown as NumberNeededToTreatSpec)));
    lines.push(attempt("secret-name", () => numberNeededToTreat({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => numberNeededToTreat({ name: "main", op: "status", password: "x" } as unknown as NumberNeededToTreatSpec)));
    lines.push(attempt("unknown-field", () => numberNeededToTreat({ name: "main", op: "status", retries: 3 } as unknown as NumberNeededToTreatSpec)));
    lines.push(`clean ${describe(numberNeededToTreat({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(numberNeededToTreat({ name: "main", op: "configure", controlevents: 40, controltotal: 200, treatmentevents: 25, treatmenttotal: 200 })));
    lines.push(attempt("direct-garbage", () =>
      trap<NumberNeededToTreatSpec, NumberNeededToTreatResult>("numberNeededToTreat", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<NumberNeededToTreatSpec, NumberNeededToTreatResult>("numberNeededToTreat", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-treatmenttotal", () =>
      trap<NumberNeededToTreatSpec, NumberNeededToTreatResult>("numberNeededToTreat", { name: "other", op: "configure", controlevents: 40, controltotal: 200, treatmentevents: 25, treatmenttotal: 0 })));
    lines.push(`clean ${describe(numberNeededToTreat({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(numberNeededToTreat({ name: "main", op: "configure", controlevents: 40, controltotal: 200, treatmentevents: 25, treatmenttotal: 200 })));
    const g = gate({ question: "finish number-needed-to-treat?" });
    const status = numberNeededToTreat({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
