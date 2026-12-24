// run-length-encoding trap test workflow (PM
// 2026-12-24e slice 1). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  runLengthEncoding,
  type RunLengthEncodingResult,
  type RunLengthEncodingSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RunLengthEncodingInput { mode: string; label: string }
export interface RunLengthEncodingOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RunLengthEncodingResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RunLengthEncodingInput,
): RunLengthEncodingOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(runLengthEncoding({ name: "main", op: "configure", text: "aaabbbbcddddd" })));
    lines.push(describe(runLengthEncoding({ name: "main", op: "query", index: 1 })));
    lines.push(describe(runLengthEncoding({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(runLengthEncoding({ name: "main", op: "configure", text: "aaabbbbcddddd" })));
    lines.push(attempt("bad-op", () => runLengthEncoding({ name: "main", op: "peek" } as unknown as RunLengthEncodingSpec)));
    lines.push(attempt("reconfigure", () => runLengthEncoding({ name: "main", op: "configure", text: "aaabbbbcddddd" })));
    lines.push(attempt("query-before-configure", () => runLengthEncoding({ name: "fresh", op: "query", index: 1 })));
    lines.push(attempt("bad-text", () => runLengthEncoding({ name: "other", op: "configure", text: "ABC123" })));
    lines.push(attempt("bad-index", () => runLengthEncoding({ name: "main", op: "query", index: 99 })));
    lines.push(attempt("text-on-query", () => runLengthEncoding({ name: "main", op: "query", text: "aaa", index: 1 })));
    lines.push(attempt("secret-name", () => runLengthEncoding({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => runLengthEncoding({ name: "main", op: "status", password: "x" } as unknown as RunLengthEncodingSpec)));
    lines.push(attempt("unknown-field", () => runLengthEncoding({ name: "main", op: "status", retries: 3 } as unknown as RunLengthEncodingSpec)));
    lines.push(`clean ${describe(runLengthEncoding({ name: "main", op: "query", index: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(runLengthEncoding({ name: "main", op: "configure", text: "aaabbbbcddddd" })));
    lines.push(attempt("direct-garbage", () =>
      trap<RunLengthEncodingSpec, RunLengthEncodingResult>("runLengthEncoding", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RunLengthEncodingSpec, RunLengthEncodingResult>("runLengthEncoding", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-index", () =>
      trap<RunLengthEncodingSpec, RunLengthEncodingResult>("runLengthEncoding", { name: "main", op: "query", index: 99 })));
    lines.push(`clean ${describe(runLengthEncoding({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(runLengthEncoding({ name: "main", op: "configure", text: "aaabbbbcddddd" })));
    const g = gate({ question: "finish run-length-encoding?" });
    const status = runLengthEncoding({ name: "main", op: "query", index: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
