// needleman-wunsch trap test workflow (PM
// 2026-12-24i slice 4). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  needlemanWunsch,
  type NeedlemanWunschResult,
  type NeedlemanWunschSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface NeedlemanWunschInput { mode: string; label: string }
export interface NeedlemanWunschOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: NeedlemanWunschResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: NeedlemanWunschInput,
): NeedlemanWunschOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(needlemanWunsch({ name: "main", op: "configure", seqA: "acgtacgt", seqB: "acgttacgt", scores: [2, -1, -2] })));
    lines.push(describe(needlemanWunsch({ name: "main", op: "query", probe: 10 })));
    lines.push(describe(needlemanWunsch({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(needlemanWunsch({ name: "main", op: "configure", seqA: "acgtacgt", seqB: "acgttacgt", scores: [2, -1, -2] })));
    lines.push(attempt("bad-op", () => needlemanWunsch({ name: "main", op: "peek" } as unknown as NeedlemanWunschSpec)));
    lines.push(attempt("reconfigure", () => needlemanWunsch({ name: "main", op: "configure", seqA: "acgtacgt", seqB: "acgttacgt", scores: [2, -1, -2] })));
    lines.push(attempt("query-before-configure", () => needlemanWunsch({ name: "fresh", op: "query", probe: 10 })));
    lines.push(attempt("bad-seq-a", () => needlemanWunsch({ name: "other", op: "configure", seqA: "ACGT!", seqB: "acgt", scores: [2, -1, -2] })));
    lines.push(attempt("bad-seq-b", () => needlemanWunsch({ name: "other", op: "configure", seqA: "acgt", seqB: "", scores: [2, -1, -2] })));
    lines.push(attempt("bad-scores", () => needlemanWunsch({ name: "other", op: "configure", seqA: "acgt", seqB: "acgt", scores: [2, 1, -2] })));
    lines.push(attempt("bad-probe", () => needlemanWunsch({ name: "main", op: "query", probe: -1 })));
    lines.push(attempt("seq-a-on-query", () => needlemanWunsch({ name: "main", op: "query", seqA: "acgt", probe: 10 })));
    lines.push(attempt("secret-name", () => needlemanWunsch({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => needlemanWunsch({ name: "main", op: "status", password: "x" } as unknown as NeedlemanWunschSpec)));
    lines.push(attempt("unknown-field", () => needlemanWunsch({ name: "main", op: "status", retries: 3 } as unknown as NeedlemanWunschSpec)));
    lines.push(`clean ${describe(needlemanWunsch({ name: "main", op: "query", probe: 10 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(needlemanWunsch({ name: "main", op: "configure", seqA: "acgtacgt", seqB: "acgttacgt", scores: [2, -1, -2] })));
    lines.push(attempt("direct-garbage", () =>
      trap<NeedlemanWunschSpec, NeedlemanWunschResult>("needlemanWunsch", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<NeedlemanWunschSpec, NeedlemanWunschResult>("needlemanWunsch", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-scores", () =>
      trap<NeedlemanWunschSpec, NeedlemanWunschResult>("needlemanWunsch", { name: "other", op: "configure", seqA: "acgt", seqB: "acgt", scores: [2, 1, -2] })));
    lines.push(`clean ${describe(needlemanWunsch({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(needlemanWunsch({ name: "main", op: "configure", seqA: "acgtacgt", seqB: "acgttacgt", scores: [2, -1, -2] })));
    const g = gate({ question: "finish needleman-wunsch?" });
    const status = needlemanWunsch({ name: "main", op: "query", probe: 10 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
