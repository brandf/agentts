// elias-fano-encoding trap test workflow (PM
// 2026-12-24f slice 5). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  eliasFanoEncoding,
  type EliasFanoEncodingResult,
  type EliasFanoEncodingSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface EliasFanoEncodingInput { mode: string; label: string }
export interface EliasFanoEncodingOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: EliasFanoEncodingResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: EliasFanoEncodingInput,
): EliasFanoEncodingOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(eliasFanoEncoding({ name: "main", op: "configure", values: [3, 7, 11, 18, 25, 31, 42, 50] })));
    lines.push(describe(eliasFanoEncoding({ name: "main", op: "query", index: 5 })));
    lines.push(describe(eliasFanoEncoding({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(eliasFanoEncoding({ name: "main", op: "configure", values: [3, 7, 11, 18, 25, 31, 42, 50] })));
    lines.push(attempt("bad-op", () => eliasFanoEncoding({ name: "main", op: "peek" } as unknown as EliasFanoEncodingSpec)));
    lines.push(attempt("reconfigure", () => eliasFanoEncoding({ name: "main", op: "configure", values: [3, 7, 11, 18, 25, 31, 42, 50] })));
    lines.push(attempt("query-before-configure", () => eliasFanoEncoding({ name: "fresh", op: "query", index: 5 })));
    lines.push(attempt("bad-values", () => eliasFanoEncoding({ name: "other", op: "configure", values: [7, 3, 11] })));
    lines.push(attempt("bad-index", () => eliasFanoEncoding({ name: "main", op: "query", index: 99 })));
    lines.push(attempt("values-on-query", () => eliasFanoEncoding({ name: "main", op: "query", values: [3, 7], index: 5 })));
    lines.push(attempt("secret-name", () => eliasFanoEncoding({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => eliasFanoEncoding({ name: "main", op: "status", password: "x" } as unknown as EliasFanoEncodingSpec)));
    lines.push(attempt("unknown-field", () => eliasFanoEncoding({ name: "main", op: "status", retries: 3 } as unknown as EliasFanoEncodingSpec)));
    lines.push(`clean ${describe(eliasFanoEncoding({ name: "main", op: "query", index: 5 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(eliasFanoEncoding({ name: "main", op: "configure", values: [3, 7, 11, 18, 25, 31, 42, 50] })));
    lines.push(attempt("direct-garbage", () =>
      trap<EliasFanoEncodingSpec, EliasFanoEncodingResult>("eliasFanoEncoding", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<EliasFanoEncodingSpec, EliasFanoEncodingResult>("eliasFanoEncoding", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-index", () =>
      trap<EliasFanoEncodingSpec, EliasFanoEncodingResult>("eliasFanoEncoding", { name: "main", op: "query", index: 99 })));
    lines.push(`clean ${describe(eliasFanoEncoding({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(eliasFanoEncoding({ name: "main", op: "configure", values: [3, 7, 11, 18, 25, 31, 42, 50] })));
    const g = gate({ question: "finish elias-fano-encoding?" });
    const status = eliasFanoEncoding({ name: "main", op: "query", index: 5 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
