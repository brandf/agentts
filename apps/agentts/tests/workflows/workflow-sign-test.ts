// sign-test trap test workflow (PM 2026-12-24u slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  signTest,
  type SignTestResult,
  type SignTestSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SignTestInput { mode: string; label: string }
export interface SignTestOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SignTestResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SignTestInput,
): SignTestOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(signTest({ name: "main", op: "configure", differences: [1, 2, -1, 3, 4, 5, 6, 7, -2, 8, 0], alpha: 0.05 })));
    lines.push(describe(signTest({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(signTest({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(signTest({ name: "main", op: "configure", differences: [1, 2, -1, 3, 4, 5, 6, 7, -2, 8, 0], alpha: 0.05 })));
    lines.push(attempt("bad-op", () => signTest({ name: "main", op: "peek" } as unknown as SignTestSpec)));
    lines.push(attempt("reconfigure", () => signTest({ name: "main", op: "configure", differences: [1, 2, -1, 3, 4, 5, 6, 7, -2, 8, 0], alpha: 0.05 })));
    lines.push(attempt("query-before-configure", () => signTest({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-differences", () => signTest({ name: "other", op: "configure", differences: [1], alpha: 0.05 } as unknown as SignTestSpec)));
    lines.push(attempt("bad-alpha", () => signTest({ name: "other", op: "configure", differences: [1, 2, -1, 3, 4, 5, 6, 7, -2, 8, 0], alpha: 0 } as unknown as SignTestSpec)));
    lines.push(attempt("bad-probe", () => signTest({ name: "main", op: "query", probe: 0 } as unknown as SignTestSpec)));
    lines.push(attempt("differences-on-query", () => signTest({ name: "main", op: "query", differences: [1, 2, -1, 3, 4, 5, 6, 7, -2, 8, 0], probe: 1 } as unknown as SignTestSpec)));
    lines.push(attempt("secret-name", () => signTest({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => signTest({ name: "main", op: "status", password: "x" } as unknown as SignTestSpec)));
    lines.push(attempt("unknown-field", () => signTest({ name: "main", op: "status", retries: 3 } as unknown as SignTestSpec)));
    lines.push(`clean ${describe(signTest({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(signTest({ name: "main", op: "configure", differences: [1, 2, -1, 3, 4, 5, 6, 7, -2, 8, 0], alpha: 0.05 })));
    lines.push(attempt("direct-garbage", () =>
      trap<SignTestSpec, SignTestResult>("signTest", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SignTestSpec, SignTestResult>("signTest", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-alpha", () =>
      trap<SignTestSpec, SignTestResult>("signTest", { name: "other", op: "configure", differences: [1, 2, -1, 3, 4, 5, 6, 7, -2, 8, 0], alpha: 0 })));
    lines.push(`clean ${describe(signTest({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(signTest({ name: "main", op: "configure", differences: [1, 2, -1, 3, 4, 5, 6, 7, -2, 8, 0], alpha: 0.05 })));
    const g = gate({ question: "finish sign-test?" });
    const status = signTest({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
