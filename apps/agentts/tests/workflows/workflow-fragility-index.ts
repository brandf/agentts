// fragility-index trap test workflow (PM 2026-12-25h slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  fragilityIndex,
  type FragilityIndexResult,
  type FragilityIndexSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface FragilityIndexInput { mode: string; label: string }
export interface FragilityIndexOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: FragilityIndexResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: FragilityIndexInput,
): FragilityIndexOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(fragilityIndex({ name: "main", op: "configure", treatmentevents: 5, treatmentnonevents: 45, controlevents: 15, controlnonevents: 35 })));
    lines.push(describe(fragilityIndex({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(fragilityIndex({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(fragilityIndex({ name: "main", op: "configure", treatmentevents: 5, treatmentnonevents: 45, controlevents: 15, controlnonevents: 35 })));
    lines.push(attempt("bad-op", () => fragilityIndex({ name: "main", op: "peek" } as unknown as FragilityIndexSpec)));
    lines.push(attempt("reconfigure", () => fragilityIndex({ name: "main", op: "configure", treatmentevents: 5, treatmentnonevents: 45, controlevents: 15, controlnonevents: 35 })));
    lines.push(attempt("query-before-configure", () => fragilityIndex({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-treatmentevents", () => fragilityIndex({ name: "other", op: "configure", treatmentevents: -1, treatmentnonevents: 45, controlevents: 15, controlnonevents: 35 } as unknown as FragilityIndexSpec)));
    lines.push(attempt("bad-treatmentnonevents", () => fragilityIndex({ name: "other", op: "configure", treatmentevents: 5, treatmentnonevents: 0, controlevents: 15, controlnonevents: 35 } as unknown as FragilityIndexSpec)));
    lines.push(attempt("bad-controlevents", () => fragilityIndex({ name: "other", op: "configure", treatmentevents: 5, treatmentnonevents: 45, controlevents: -1, controlnonevents: 35 } as unknown as FragilityIndexSpec)));
    lines.push(attempt("bad-controlnonevents", () => fragilityIndex({ name: "other", op: "configure", treatmentevents: 5, treatmentnonevents: 45, controlevents: 15, controlnonevents: 0 } as unknown as FragilityIndexSpec)));
    lines.push(attempt("bad-probe", () => fragilityIndex({ name: "main", op: "query", probe: 0 } as unknown as FragilityIndexSpec)));
    lines.push(attempt("treatmentevents-on-query", () => fragilityIndex({ name: "main", op: "query", treatmentevents: 5, probe: 1 } as unknown as FragilityIndexSpec)));
    lines.push(attempt("secret-name", () => fragilityIndex({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => fragilityIndex({ name: "main", op: "status", password: "x" } as unknown as FragilityIndexSpec)));
    lines.push(attempt("unknown-field", () => fragilityIndex({ name: "main", op: "status", retries: 3 } as unknown as FragilityIndexSpec)));
    lines.push(`clean ${describe(fragilityIndex({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(fragilityIndex({ name: "main", op: "configure", treatmentevents: 5, treatmentnonevents: 45, controlevents: 15, controlnonevents: 35 })));
    lines.push(attempt("direct-garbage", () =>
      trap<FragilityIndexSpec, FragilityIndexResult>("fragilityIndex", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<FragilityIndexSpec, FragilityIndexResult>("fragilityIndex", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-controlnonevents", () =>
      trap<FragilityIndexSpec, FragilityIndexResult>("fragilityIndex", { name: "other", op: "configure", treatmentevents: 5, treatmentnonevents: 45, controlevents: 15, controlnonevents: 0 })));
    lines.push(`clean ${describe(fragilityIndex({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(fragilityIndex({ name: "main", op: "configure", treatmentevents: 5, treatmentnonevents: 45, controlevents: 15, controlnonevents: 35 })));
    const g = gate({ question: "finish fragility-index?" });
    const status = fragilityIndex({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
