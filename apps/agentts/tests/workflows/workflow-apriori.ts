// apriori trap test workflow (PM
// 2026-12-24i slice 6). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  apriori,
  type AprioriResult,
  type AprioriSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface AprioriInput { mode: string; label: string }
export interface AprioriOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: AprioriResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: AprioriInput,
): AprioriOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(apriori({ name: "main", op: "configure", transactions: [["bread", "milk"], ["bread", "diaper", "beer", "eggs"], ["milk", "diaper", "beer", "cola"], ["bread", "milk", "diaper", "beer"], ["bread", "milk", "diaper", "cola"]], minSupport: 2, minConfidence: 0.6 })));
    lines.push(describe(apriori({ name: "main", op: "query", probe: 2 })));
    lines.push(describe(apriori({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(apriori({ name: "main", op: "configure", transactions: [["bread", "milk"], ["bread", "diaper", "beer", "eggs"], ["milk", "diaper", "beer", "cola"], ["bread", "milk", "diaper", "beer"], ["bread", "milk", "diaper", "cola"]], minSupport: 2, minConfidence: 0.6 })));
    lines.push(attempt("bad-op", () => apriori({ name: "main", op: "peek" } as unknown as AprioriSpec)));
    lines.push(attempt("reconfigure", () => apriori({ name: "main", op: "configure", transactions: [["bread", "milk"], ["bread", "diaper", "beer", "eggs"], ["milk", "diaper", "beer", "cola"], ["bread", "milk", "diaper", "beer"], ["bread", "milk", "diaper", "cola"]], minSupport: 2, minConfidence: 0.6 })));
    lines.push(attempt("query-before-configure", () => apriori({ name: "fresh", op: "query", probe: 2 })));
    lines.push(attempt("duplicate-transactions", () => apriori({ name: "other", op: "configure", transactions: [["bread", "milk"], ["milk", "bread"]], minSupport: 1, minConfidence: 0.5 })));
    lines.push(attempt("bad-transactions", () => apriori({ name: "other", op: "configure", transactions: [["bread", "bread"], ["milk"]], minSupport: 1, minConfidence: 0.5 })));
    lines.push(attempt("bad-min-support", () => apriori({ name: "other", op: "configure", transactions: [["bread"], ["milk"]], minSupport: 0, minConfidence: 0.5 })));
    lines.push(attempt("bad-min-confidence", () => apriori({ name: "other", op: "configure", transactions: [["bread"], ["milk"]], minSupport: 1, minConfidence: 1.5 })));
    lines.push(attempt("bad-probe", () => apriori({ name: "main", op: "query", probe: 0 })));
    lines.push(attempt("transactions-on-query", () => apriori({ name: "main", op: "query", transactions: [["bread"]], probe: 1 })));
    lines.push(attempt("secret-name", () => apriori({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => apriori({ name: "main", op: "status", password: "x" } as unknown as AprioriSpec)));
    lines.push(attempt("unknown-field", () => apriori({ name: "main", op: "status", retries: 3 } as unknown as AprioriSpec)));
    lines.push(`clean ${describe(apriori({ name: "main", op: "query", probe: 2 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(apriori({ name: "main", op: "configure", transactions: [["bread", "milk"], ["bread", "diaper", "beer", "eggs"], ["milk", "diaper", "beer", "cola"], ["bread", "milk", "diaper", "beer"], ["bread", "milk", "diaper", "cola"]], minSupport: 2, minConfidence: 0.6 })));
    lines.push(attempt("direct-garbage", () =>
      trap<AprioriSpec, AprioriResult>("apriori", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<AprioriSpec, AprioriResult>("apriori", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-min-support", () =>
      trap<AprioriSpec, AprioriResult>("apriori", { name: "other", op: "configure", transactions: [["bread"], ["milk"]], minSupport: 0, minConfidence: 0.5 })));
    lines.push(`clean ${describe(apriori({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(apriori({ name: "main", op: "configure", transactions: [["bread", "milk"], ["bread", "diaper", "beer", "eggs"], ["milk", "diaper", "beer", "cola"], ["bread", "milk", "diaper", "beer"], ["bread", "milk", "diaper", "cola"]], minSupport: 2, minConfidence: 0.6 })));
    const g = gate({ question: "finish apriori?" });
    const status = apriori({ name: "main", op: "query", probe: 2 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
