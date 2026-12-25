// grubbs-test trap test workflow (PM 2026-12-25f slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  grubbsTest,
  type GrubbsTestResult,
  type GrubbsTestSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface GrubbsTestInput { mode: string; label: string }
export interface GrubbsTestOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: GrubbsTestResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: GrubbsTestInput,
): GrubbsTestOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(grubbsTest({ name: "main", op: "configure", values: [2, 3, 3, 4, 4, 5, 12] })));
    lines.push(describe(grubbsTest({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(grubbsTest({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(grubbsTest({ name: "main", op: "configure", values: [2, 3, 3, 4, 4, 5, 12] })));
    lines.push(attempt("bad-op", () => grubbsTest({ name: "main", op: "peek" } as unknown as GrubbsTestSpec)));
    lines.push(attempt("reconfigure", () => grubbsTest({ name: "main", op: "configure", values: [2, 3, 3, 4, 4, 5, 12] })));
    lines.push(attempt("query-before-configure", () => grubbsTest({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-values", () => grubbsTest({ name: "other", op: "configure", values: [2, 3] } as unknown as GrubbsTestSpec)));
    lines.push(attempt("bad-probe", () => grubbsTest({ name: "main", op: "query", probe: 0 } as unknown as GrubbsTestSpec)));
    lines.push(attempt("values-on-query", () => grubbsTest({ name: "main", op: "query", values: [2, 3, 3, 4, 4, 5, 12], probe: 1 } as unknown as GrubbsTestSpec)));
    lines.push(attempt("secret-name", () => grubbsTest({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => grubbsTest({ name: "main", op: "status", password: "x" } as unknown as GrubbsTestSpec)));
    lines.push(attempt("unknown-field", () => grubbsTest({ name: "main", op: "status", retries: 3 } as unknown as GrubbsTestSpec)));
    lines.push(`clean ${describe(grubbsTest({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(grubbsTest({ name: "main", op: "configure", values: [2, 3, 3, 4, 4, 5, 12] })));
    lines.push(attempt("direct-garbage", () =>
      trap<GrubbsTestSpec, GrubbsTestResult>("grubbsTest", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<GrubbsTestSpec, GrubbsTestResult>("grubbsTest", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-values", () =>
      trap<GrubbsTestSpec, GrubbsTestResult>("grubbsTest", { name: "other", op: "configure", values: [2, 3] })));
    lines.push(`clean ${describe(grubbsTest({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(grubbsTest({ name: "main", op: "configure", values: [2, 3, 3, 4, 4, 5, 12] })));
    const g = gate({ question: "finish grubbs-test?" });
    const status = grubbsTest({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
