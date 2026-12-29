// put-call-parity trap test workflow (sequence 2026-12-28 slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  putCallParity,
  type PutCallParityResult,
  type PutCallParitySpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PutCallParityInput { mode: string; label: string }
export interface PutCallParityOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PutCallParityResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: PutCallParityInput,
): PutCallParityOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(putCallParity({ name: "main", op: "configure", parityfigures: [10.45, 5.57, 100, 100, 0.05, 1] })));
    lines.push(describe(putCallParity({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(putCallParity({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(putCallParity({ name: "main", op: "configure", parityfigures: [10.45, 5.57, 100, 100, 0.05, 1] })));
    lines.push(attempt("bad-op", () => putCallParity({ name: "main", op: "peek" } as unknown as PutCallParitySpec)));
    lines.push(attempt("reconfigure", () => putCallParity({ name: "main", op: "configure", parityfigures: [10.45, 5.57, 100, 100, 0.05, 1] })));
    lines.push(attempt("query-before-configure", () => putCallParity({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-parityfigures", () => putCallParity({ name: "other", op: "configure", parityfigures: [] } as unknown as PutCallParitySpec)));
    lines.push(attempt("bad-probe", () => putCallParity({ name: "main", op: "query", probe: 0 } as unknown as PutCallParitySpec)));
    lines.push(attempt("parityfigures-on-query", () => putCallParity({ name: "main", op: "query", parityfigures: [10.45, 5.57, 100, 100, 0.05, 1], probe: 1 } as unknown as PutCallParitySpec)));
    lines.push(attempt("secret-name", () => putCallParity({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => putCallParity({ name: "main", op: "status", password: "x" } as unknown as PutCallParitySpec)));
    lines.push(attempt("unknown-field", () => putCallParity({ name: "main", op: "status", retries: 3 } as unknown as PutCallParitySpec)));
    lines.push(`clean ${describe(putCallParity({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(putCallParity({ name: "main", op: "configure", parityfigures: [10.45, 5.57, 100, 100, 0.05, 1] })));
    lines.push(attempt("direct-garbage", () =>
      trap<PutCallParitySpec, PutCallParityResult>("putCallParity", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PutCallParitySpec, PutCallParityResult>("putCallParity", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-parityfigures", () =>
      trap<PutCallParitySpec, PutCallParityResult>("putCallParity", { name: "other", op: "configure", parityfigures: [] })));
    lines.push(`clean ${describe(putCallParity({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(putCallParity({ name: "main", op: "configure", parityfigures: [10.45, 5.57, 100, 100, 0.05, 1] })));
    const g = gate({ question: "finish put-call-parity?" });
    const status = putCallParity({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
