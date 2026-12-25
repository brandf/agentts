// kosambi-mapping trap test workflow (sequence 2026-12-25w slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  kosambiMapping,
  type KosambiMappingResult,
  type KosambiMappingSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface KosambiMappingInput { mode: string; label: string }
export interface KosambiMappingOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: KosambiMappingResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: KosambiMappingInput,
): KosambiMappingOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(kosambiMapping({ name: "main", op: "configure", gametes: [10, 90] })));
    lines.push(describe(kosambiMapping({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(kosambiMapping({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(kosambiMapping({ name: "main", op: "configure", gametes: [10, 90] })));
    lines.push(attempt("bad-op", () => kosambiMapping({ name: "main", op: "peek" } as unknown as KosambiMappingSpec)));
    lines.push(attempt("reconfigure", () => kosambiMapping({ name: "main", op: "configure", gametes: [10, 90] })));
    lines.push(attempt("query-before-configure", () => kosambiMapping({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-gametes", () => kosambiMapping({ name: "other", op: "configure", gametes: [] } as unknown as KosambiMappingSpec)));
    lines.push(attempt("bad-probe", () => kosambiMapping({ name: "main", op: "query", probe: 0 } as unknown as KosambiMappingSpec)));
    lines.push(attempt("gametes-on-query", () => kosambiMapping({ name: "main", op: "query", gametes: [10, 90], probe: 1 } as unknown as KosambiMappingSpec)));
    lines.push(attempt("secret-name", () => kosambiMapping({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => kosambiMapping({ name: "main", op: "status", password: "x" } as unknown as KosambiMappingSpec)));
    lines.push(attempt("unknown-field", () => kosambiMapping({ name: "main", op: "status", retries: 3 } as unknown as KosambiMappingSpec)));
    lines.push(`clean ${describe(kosambiMapping({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(kosambiMapping({ name: "main", op: "configure", gametes: [10, 90] })));
    lines.push(attempt("direct-garbage", () =>
      trap<KosambiMappingSpec, KosambiMappingResult>("kosambiMapping", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<KosambiMappingSpec, KosambiMappingResult>("kosambiMapping", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-gametes", () =>
      trap<KosambiMappingSpec, KosambiMappingResult>("kosambiMapping", { name: "other", op: "configure", gametes: [] })));
    lines.push(`clean ${describe(kosambiMapping({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(kosambiMapping({ name: "main", op: "configure", gametes: [10, 90] })));
    const g = gate({ question: "finish kosambi-mapping?" });
    const status = kosambiMapping({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
