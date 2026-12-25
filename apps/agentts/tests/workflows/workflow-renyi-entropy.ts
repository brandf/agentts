// renyi-entropy trap test workflow (PM 2026-12-25p slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  renyiEntropy,
  type RenyiEntropyResult,
  type RenyiEntropySpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RenyiEntropyInput { mode: string; label: string }
export interface RenyiEntropyOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RenyiEntropyResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RenyiEntropyInput,
): RenyiEntropyOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(renyiEntropy({ name: "main", op: "configure", distribution: [0.5, 0.3, 0.2], renyiorder: 2 })));
    lines.push(describe(renyiEntropy({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(renyiEntropy({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(renyiEntropy({ name: "main", op: "configure", distribution: [0.5, 0.3, 0.2], renyiorder: 2 })));
    lines.push(attempt("bad-op", () => renyiEntropy({ name: "main", op: "peek" } as unknown as RenyiEntropySpec)));
    lines.push(attempt("reconfigure", () => renyiEntropy({ name: "main", op: "configure", distribution: [0.5, 0.3, 0.2], renyiorder: 2 })));
    lines.push(attempt("query-before-configure", () => renyiEntropy({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-distribution", () => renyiEntropy({ name: "other", op: "configure", distribution: [1], renyiorder: 2 } as unknown as RenyiEntropySpec)));
    lines.push(attempt("bad-renyiorder", () => renyiEntropy({ name: "other", op: "configure", distribution: [0.5, 0.3, 0.2], renyiorder: 5 } as unknown as RenyiEntropySpec)));
    lines.push(attempt("bad-probe", () => renyiEntropy({ name: "main", op: "query", probe: 0 } as unknown as RenyiEntropySpec)));
    lines.push(attempt("distribution-on-query", () => renyiEntropy({ name: "main", op: "query", distribution: [0.5, 0.3, 0.2], probe: 1 } as unknown as RenyiEntropySpec)));
    lines.push(attempt("secret-name", () => renyiEntropy({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => renyiEntropy({ name: "main", op: "status", password: "x" } as unknown as RenyiEntropySpec)));
    lines.push(attempt("unknown-field", () => renyiEntropy({ name: "main", op: "status", retries: 3 } as unknown as RenyiEntropySpec)));
    lines.push(`clean ${describe(renyiEntropy({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(renyiEntropy({ name: "main", op: "configure", distribution: [0.5, 0.3, 0.2], renyiorder: 2 })));
    lines.push(attempt("direct-garbage", () =>
      trap<RenyiEntropySpec, RenyiEntropyResult>("renyiEntropy", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RenyiEntropySpec, RenyiEntropyResult>("renyiEntropy", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-renyiorder", () =>
      trap<RenyiEntropySpec, RenyiEntropyResult>("renyiEntropy", { name: "other", op: "configure", distribution: [0.5, 0.3, 0.2], renyiorder: 5 })));
    lines.push(`clean ${describe(renyiEntropy({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(renyiEntropy({ name: "main", op: "configure", distribution: [0.5, 0.3, 0.2], renyiorder: 2 })));
    const g = gate({ question: "finish renyi-entropy?" });
    const status = renyiEntropy({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
