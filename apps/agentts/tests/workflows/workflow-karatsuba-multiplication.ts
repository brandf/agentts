// karatsuba-multiplication trap test workflow (PM
// 2026-12-24j slice 4). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  karatsubaMultiplication,
  type KaratsubaMultiplicationResult,
  type KaratsubaMultiplicationSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface KaratsubaMultiplicationInput { mode: string; label: string }
export interface KaratsubaMultiplicationOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: KaratsubaMultiplicationResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: KaratsubaMultiplicationInput,
): KaratsubaMultiplicationOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(karatsubaMultiplication({ name: "main", op: "configure", left: "123456789123456789", right: "987654321987654321" })));
    lines.push(describe(karatsubaMultiplication({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(karatsubaMultiplication({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(karatsubaMultiplication({ name: "main", op: "configure", left: "123456789123456789", right: "987654321987654321" })));
    lines.push(attempt("bad-op", () => karatsubaMultiplication({ name: "main", op: "peek" } as unknown as KaratsubaMultiplicationSpec)));
    lines.push(attempt("reconfigure", () => karatsubaMultiplication({ name: "main", op: "configure", left: "123456789123456789", right: "987654321987654321" })));
    lines.push(attempt("query-before-configure", () => karatsubaMultiplication({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-left", () => karatsubaMultiplication({ name: "other", op: "configure", left: "12a3", right: "99" } as unknown as KaratsubaMultiplicationSpec)));
    lines.push(attempt("bad-right", () => karatsubaMultiplication({ name: "other", op: "configure", left: "123", right: "" } as unknown as KaratsubaMultiplicationSpec)));
    lines.push(attempt("leading-zero", () => karatsubaMultiplication({ name: "other", op: "configure", left: "0123", right: "99" } as unknown as KaratsubaMultiplicationSpec)));
    lines.push(attempt("bad-probe", () => karatsubaMultiplication({ name: "main", op: "query", probe: 0 } as unknown as KaratsubaMultiplicationSpec)));
    lines.push(attempt("left-on-query", () => karatsubaMultiplication({ name: "main", op: "query", left: "123", probe: 1 } as unknown as KaratsubaMultiplicationSpec)));
    lines.push(attempt("secret-name", () => karatsubaMultiplication({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => karatsubaMultiplication({ name: "main", op: "status", password: "x" } as unknown as KaratsubaMultiplicationSpec)));
    lines.push(attempt("unknown-field", () => karatsubaMultiplication({ name: "main", op: "status", retries: 3 } as unknown as KaratsubaMultiplicationSpec)));
    lines.push(`clean ${describe(karatsubaMultiplication({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(karatsubaMultiplication({ name: "main", op: "configure", left: "123456789123456789", right: "987654321987654321" })));
    lines.push(attempt("direct-garbage", () =>
      trap<KaratsubaMultiplicationSpec, KaratsubaMultiplicationResult>("karatsubaMultiplication", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<KaratsubaMultiplicationSpec, KaratsubaMultiplicationResult>("karatsubaMultiplication", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-leading-zero", () =>
      trap<KaratsubaMultiplicationSpec, KaratsubaMultiplicationResult>("karatsubaMultiplication", { name: "other", op: "configure", left: "0123", right: "99" })));
    lines.push(`clean ${describe(karatsubaMultiplication({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(karatsubaMultiplication({ name: "main", op: "configure", left: "123456789123456789", right: "987654321987654321" })));
    const g = gate({ question: "finish karatsuba-multiplication?" });
    const status = karatsubaMultiplication({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
