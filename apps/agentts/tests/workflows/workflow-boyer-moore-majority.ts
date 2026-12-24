// boyer-moore-majority trap test workflow (PM
// 2026-12-23x slice 3). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  boyerMooreMajority,
  type BoyerMooreMajorityResult,
  type BoyerMooreMajoritySpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BoyerMooreMajorityInput { mode: string; label: string }
export interface BoyerMooreMajorityOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BoyerMooreMajorityResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: BoyerMooreMajorityInput,
): BoyerMooreMajorityOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(boyerMooreMajority({ name: "main", op: "configure", votes: ["a", "b", "a", "c", "a", "b", "a"] })));
    lines.push(describe(boyerMooreMajority({ name: "main", op: "compute" })));
    lines.push(describe(boyerMooreMajority({ name: "main", op: "status" })));
    lines.push(describe(boyerMooreMajority({ name: "none", op: "configure", votes: ["a", "b", "c"] })));
    lines.push(describe(boyerMooreMajority({ name: "none", op: "compute" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(boyerMooreMajority({ name: "main", op: "configure", votes: ["a", "b", "a", "c", "a", "b", "a"] })));
    lines.push(attempt("bad-op", () => boyerMooreMajority({ name: "main", op: "peek" } as unknown as BoyerMooreMajoritySpec)));
    lines.push(attempt("reconfigure", () => boyerMooreMajority({ name: "main", op: "configure", votes: ["x"] })));
    lines.push(attempt("compute-before-configure", () => boyerMooreMajority({ name: "fresh", op: "compute" })));
    lines.push(attempt("empty-votes", () => boyerMooreMajority({ name: "other", op: "configure", votes: [] })));
    lines.push(attempt("bad-votes", () => boyerMooreMajority({ name: "other", op: "configure", votes: [123] } as unknown as BoyerMooreMajoritySpec)));
    lines.push(attempt("votes-on-compute", () => boyerMooreMajority({ name: "main", op: "compute", votes: ["a"] })));
    lines.push(attempt("secret-name", () => boyerMooreMajority({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => boyerMooreMajority({ name: "main", op: "status", password: "x" } as unknown as BoyerMooreMajoritySpec)));
    lines.push(attempt("unknown-field", () => boyerMooreMajority({ name: "main", op: "status", retries: 3 } as unknown as BoyerMooreMajoritySpec)));

    lines.push(`clean ${describe(boyerMooreMajority({ name: "main", op: "compute" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(boyerMooreMajority({ name: "main", op: "configure", votes: ["a", "b", "a"] })));
    lines.push(attempt("direct-garbage", () =>
      trap<BoyerMooreMajoritySpec, BoyerMooreMajorityResult>("boyerMooreMajority", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BoyerMooreMajoritySpec, BoyerMooreMajorityResult>("boyerMooreMajority", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-empty-votes", () =>
      trap<BoyerMooreMajoritySpec, BoyerMooreMajorityResult>("boyerMooreMajority", { name: "other", op: "configure", votes: [] })));
    lines.push(`clean ${describe(boyerMooreMajority({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(boyerMooreMajority({ name: "main", op: "configure", votes: ["a", "b", "a", "c", "a", "b", "a"] })));
    const g = gate({ question: "finish boyer-moore-majority?" });
    const status = boyerMooreMajority({ name: "main", op: "compute" });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
